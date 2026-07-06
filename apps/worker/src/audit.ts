import { db } from '@inboxpilot/core';

export async function audit(
  queue: string,
  jobName: string,
  entityId: string | null,
  outcome: 'ok' | 'skipped' | 'error',
  detail?: string,
): Promise<void> {
  try {
    await db.jobAudit.create({
      data: { queue, jobName, entityId, outcome, detail: detail?.slice(0, 500) },
    });
  } catch {
    // auditing must never fail a job
  }
}

export function jobIdSafe(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}
