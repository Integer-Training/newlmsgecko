import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Owner rule: nothing changes or deletes existing data automatically. Destructive jobs are gated by env flags that
// default to OFF in code; this guards the defaults so a refactor cannot silently flip one on.

const root = path.resolve(__dirname, '../../../../..');
const maintenance = fs
  .readFileSync(path.join(root, 'apps/jobs/src/workers/maintenance.ts'), 'utf8')
  .replace(/\r\n/g, '\n');

describe('destructive maintenance flags default OFF', () => {
  it.each([
    'RETENTION_PURGES_ENABLED',
    'COMPLIANCE_EXPIRY_SCAN_ENABLED',
    'COMPLIANCE_REMINDER_SCAN_ENABLED',
    'APPR_UPLOAD_CLEANUP_ENABLED'
  ])('%s is read with a false default', (flag) => {
    expect(maintenance).toContain(`isFlagEnabled(process.env.${flag}, false)`);
    expect(maintenance).not.toContain(`isFlagEnabled(process.env.${flag}, true)`);
  });

  it('keeps all three apprenticeship schedulers registered regardless of the clean-up flag', () => {
    for (const id of [
      'appr-upload-cleanup-scheduler',
      'appr-task-overdue-scan-scheduler',
      'appr-review-due-scan-scheduler'
    ]) {
      expect(maintenance).toContain(id);
    }
  });

  it('passes the clean-up flag through compose without turning it on', () => {
    const compose = fs.readFileSync(path.join(root, 'docker-compose.deploy.yaml'), 'utf8');
    expect(compose).toContain('APPR_UPLOAD_CLEANUP_ENABLED: ${APPR_UPLOAD_CLEANUP_ENABLED:-}');
  });
});
