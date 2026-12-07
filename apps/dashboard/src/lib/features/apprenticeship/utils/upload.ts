// Gecko Apprenticeships — shared upload helpers for evidence + onboarding documents (presign → PUT straight to storage).
import { resolveDocumentMimeType } from '@cio/utils/validation/constants';

/**
 * The Content-Type to presign and PUT with. Browsers report '' or application/octet-stream for some documents (.docx on
 * a PC without Office), which the server's allow-list rejects — so documents get the type their extension implies.
 * Images/video keep the browser-reported type (reliable); anything unknown stays octet-stream (the server then rejects
 * it with a readable message).
 */
export function resolveUploadType(name: string, reported?: string): string {
  const type = reported?.trim() ?? '';
  if (type.startsWith('image/') || type.startsWith('video/')) return type;
  return resolveDocumentMimeType(name, type) || 'application/octet-stream';
}

/** A readable reason for a failed storage PUT (axios error or anything else) — never silent, never raw markup. */
export function uploadFailureText(error: unknown, fileName?: string): string {
  const label = fileName ? `Uploading ${fileName}` : 'The upload';
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (status === 413) return `${label} failed: the file is too large. Please choose a smaller file.`;
  if (status === 403 || status === 401) return `${label} failed: the upload link expired. Please try again.`;
  if (status === 429) return `${label} failed: too many requests. Please wait a moment and try again.`;
  if (status && status >= 500) return `${label} failed: the storage service is unavailable. Please try again shortly.`;
  const code = (error as { code?: string } | null)?.code;
  if (code === 'ERR_NETWORK' || code === 'ECONNABORTED') {
    return `${label} failed: the connection dropped. Check your internet and try again.`;
  }
  return `${label} failed. Please try again.`;
}
