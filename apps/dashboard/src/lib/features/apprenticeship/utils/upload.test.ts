import { describe, expect, it } from 'vitest';
import { resolveUploadType, uploadFailureText } from './upload';

describe('resolveUploadType', () => {
  it('derives docx from extension when browser reports nothing or generic', () => {
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    expect(resolveUploadType('Work.DOCX', '')).toBe(docx);
    expect(resolveUploadType('work.docx', 'application/octet-stream')).toBe(docx);
  });
  it('keeps image/video types and falls back to octet-stream', () => {
    expect(resolveUploadType('a.png', 'image/png')).toBe('image/png');
    expect(resolveUploadType('a.mp4', 'video/mp4')).toBe('video/mp4');
    expect(resolveUploadType('a.xyz', '')).toBe('application/octet-stream');
  });
});

describe('uploadFailureText', () => {
  it('explains by status/code', () => {
    expect(uploadFailureText({ response: { status: 413 } }, 'a.pdf')).toContain('too large');
    expect(uploadFailureText({ response: { status: 403 } })).toContain('expired');
    expect(uploadFailureText({ code: 'ERR_NETWORK' })).toContain('connection');
    expect(uploadFailureText(new Error('x'), 'a.pdf')).toBe('Uploading a.pdf failed. Please try again.');
  });
});
