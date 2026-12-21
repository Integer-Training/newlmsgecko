import axios from 'axios';
import type { ApprReviewStatus } from '@cio/utils/constants/apprenticeship';
import { classroomio } from '$lib/utils/services/api';
import { call } from './call';
import type { ProgressSummary } from './enrolments.svelte';
import { resolveUploadType, uploadFailureText } from '../utils/upload';
import { snackbar } from '$features/ui/snackbar/store';

// Gecko Apprenticeships — client for progress reviews. Shapes mirror apps/api/src/services/apprenticeship/reviews.ts.

export interface ReviewTarget {
  text: string;
  due?: string | null;
}

export interface ReviewSnapshot extends Partial<ProgressSummary> {
  units?: { total: number; complete: number };
  capturedAt?: string;
}

export interface ReviewFile {
  key: string;
  name: string;
  size?: number;
  type?: string;
  uploadedBy?: string;
  uploadedAt?: string;
}

export interface ReviewItem {
  id: string;
  enrolmentId: string;
  scheduledDate: string;
  heldDate: string | null;
  status: ApprReviewStatus;
  statusLabel: string;
  overdue: boolean;
  locked: boolean;
  snapshot: ReviewSnapshot | null;
  progressSummary: string | null;
  targets: ReviewTarget[];
  tutorComment: string | null;
  learnerComment: string | null;
  employerComment: string | null;
  tutorSignedName: string | null;
  tutorSignedAt: string | null;
  learnerSignedName: string | null;
  learnerSignedAt: string | null;
  employerSignedName: string | null;
  employerSignedAt: string | null;
  nextReviewDate: string | null;
  /** Review documents (the written-up / signed review record). */
  files: ReviewFile[];
  updatedAt: string;
  signatures: { tutor: boolean; learner: boolean; employer: boolean };
  /** Only on the response to the signature that completed the review. */
  scheduledNext?: boolean;
}

export interface ReviewList {
  items: ReviewItem[];
  counts: { total: number; overdue: number };
}

export interface ReviewUpdateBody {
  scheduledDate?: string;
  heldDate?: string | null;
  progressSummary?: string | null;
  targets?: { text: string; due?: string | null }[];
  tutorComment?: string | null;
  employerComment?: string | null;
  learnerComment?: string | null;
  status?: 'SCHEDULED' | 'DRAFT' | 'AWAITING_SIGNATURES';
  expectedUpdatedAt?: string;
}

class ReviewsApi {
  forEnrolment(enrolmentId: string) {
    return call<ReviewList>(() =>
      classroomio.apprenticeship.reviews.enrolments[':id'].reviews.$get({ param: { id: enrolmentId } })
    );
  }

  schedule(enrolmentId: string, scheduledDate: string) {
    return call<ReviewItem>(() =>
      classroomio.apprenticeship.reviews.enrolments[':id'].reviews.$post({
        param: { id: enrolmentId },
        json: { scheduledDate }
      })
    );
  }

  update(id: string, body: ReviewUpdateBody) {
    return call<ReviewItem>(() => classroomio.apprenticeship.reviews[':id'].$patch({ param: { id }, json: body }));
  }

  sign(id: string, role: 'TUTOR' | 'LEARNER' | 'EMPLOYER', name: string) {
    return call<ReviewItem>(() =>
      classroomio.apprenticeship.reviews[':id'].sign.$post({ param: { id }, json: { role, name } })
    );
  }

  /** Presign -> PUT each file (staff). Returns the uploaded file metadata, ready for setFiles. */
  async uploadFiles(id: string, files: File[], onFileDone?: (index: number) => void) {
    const presign = await call<{ reviewId: string; files: { name: string; key: string; uploadUrl: string }[] }>(() =>
      classroomio.apprenticeship.reviews[':id'].presign.$post({
        param: { id },
        json: { files: files.map((f) => ({ name: f.name, size: f.size, type: resolveUploadType(f.name, f.type) })) }
      })
    );
    if (!presign.ok) return presign;
    const uploaded: ReviewFile[] = [];
    try {
      for (let i = 0; i < files.length; i++) {
        const type = resolveUploadType(files[i].name, files[i].type);
        await axios.put(presign.data.files[i].uploadUrl, files[i], { headers: { 'Content-Type': type } });
        uploaded.push({ key: presign.data.files[i].key, name: files[i].name, size: files[i].size, type });
        onFileDone?.(i);
      }
      return { ok: true as const, data: uploaded };
    } catch (error) {
      return { ok: false as const, error: uploadFailureText(error, files[uploaded.length]?.name) };
    }
  }

  /** Replace the review's document list. Works on any non-cancelled review, signed or not. */
  setFiles(id: string, files: ReviewFile[], expectedUpdatedAt?: string) {
    return call<ReviewItem>(() =>
      classroomio.apprenticeship.reviews[':id'].files.$put({
        param: { id },
        json: {
          files: files.map((f) => ({ key: f.key, name: f.name, size: f.size, type: f.type })),
          ...(expectedUpdatedAt ? { expectedUpdatedAt } : {})
        }
      })
    );
  }

  /** Open one document via a short-lived signed URL (tab opened inside the click so popup blockers allow it). */
  async openFile(id: string, key: string): Promise<void> {
    const tab = window.open('', '_blank');
    const res = await call<Record<string, string>>(() =>
      classroomio.apprenticeship.reviews[':id'].download.$post({ param: { id }, json: { keys: [key] } })
    );
    const url = res.ok ? res.data[key] : undefined;
    if (!url) {
      tab?.close();
      snackbar.error(res.ok ? 'Could not open the file.' : res.error);
      return;
    }
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  cancel(id: string) {
    return call<ReviewItem>(() => classroomio.apprenticeship.reviews[':id'].cancel.$post({ param: { id } }));
  }
}

export const reviewsApi = new ReviewsApi();
