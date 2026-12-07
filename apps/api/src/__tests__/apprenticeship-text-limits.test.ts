import { describe, expect, it } from 'vitest';
import {
  ZEvidenceReview,
  ZIqaDecide,
  ZOnboardingDocReview,
  ZReviewUpdate,
  tooLongMessage
} from '@cio/utils/validation/apprenticeship';
import { APPR_FEEDBACK_MAX, APPR_IQA_FEEDBACK_MAX, APPR_NOTE_MAX } from '@cio/utils/constants/apprenticeship';

const issue = (r: { success: boolean; error?: { issues: { message: string }[] } }) => r.error?.issues[0]?.message;

describe('apprenticeship text limits (port §8.3)', () => {
  it('marking feedback accepts 20,000 and still accepts the old 5,000', () => {
    expect(APPR_FEEDBACK_MAX).toBe(20000);
    for (const len of [APPR_NOTE_MAX, 5001, 20000]) {
      expect(ZEvidenceReview.safeParse({ decision: 'REFER', note: { body: 'x'.repeat(len) } }).success).toBe(true);
    }
  });
  it('rejects over the limit with a readable message', () => {
    const r = ZEvidenceReview.safeParse({ decision: 'REFER', note: { body: 'x'.repeat(20001) } });
    expect(r.success).toBe(false);
    expect(issue(r as never)).toBe('Feedback is too long (maximum 20,000 characters)');
    expect(tooLongMessage('Note', 5000)).toBe('Note is too long (maximum 5,000 characters)');
  });
  it('IQA feedback does not shrink (was 5,000)', () => {
    expect(APPR_IQA_FEEDBACK_MAX).toBeGreaterThanOrEqual(5000);
    expect(
      ZIqaDecide.safeParse({ outcome: 'DISAGREE', expectedOutcome: 'PENDING', feedback: 'x'.repeat(5000) }).success
    ).toBe(true);
    const r = ZIqaDecide.safeParse({
      outcome: 'DISAGREE',
      expectedOutcome: 'PENDING',
      feedback: 'x'.repeat(APPR_IQA_FEEDBACK_MAX + 1)
    });
    expect(issue(r as never)).toContain('too long');
  });
  it('progress-review comments keep 10,000 with a readable message', () => {
    expect(ZReviewUpdate.safeParse({ tutorComment: 'x'.repeat(10000) }).success).toBe(true);
    expect(issue(ZReviewUpdate.safeParse({ tutorComment: 'x'.repeat(10001) }) as never)).toBe(
      'This comment is too long (maximum 10,000 characters)'
    );
  });
  it('onboarding review note uses the feedback limit', () => {
    const r = ZOnboardingDocReview.safeParse({
      decision: 'REJECT',
      expectedStatus: 'SUBMITTED',
      note: 'x'.repeat(20001)
    });
    expect(r.success).toBe(false);
  });
});
