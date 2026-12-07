import * as z from 'zod';

/** "Feedback is too long (maximum 20,000 characters)" — the readable reason a too-long text field is rejected with. */
export function tooLongMessage(label: string, max: number): string {
  return `${label} is too long (maximum ${max.toLocaleString('en-GB')} characters)`;
}

/** A trimmed string with a readable max-length message (use for every free-text apprenticeship field). */
export function boundedText(max: number, label: string) {
  return z
    .string()
    .trim()
    .max(max, { message: tooLongMessage(label, max) });
}
