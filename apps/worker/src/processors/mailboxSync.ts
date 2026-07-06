import type { Job } from 'bullmq';
import {
  createMailClient,
  db,
  enqueue,
  QUEUE,
  type ClassifyEmailJob,
  type MailboxSyncJob,
} from '@inboxpilot/core';
import { audit, jobIdSafe } from '../audit';

export async function processMailboxSync(job: Job<MailboxSyncJob>): Promise<void> {
  const conn = await db.mailboxConnection.findUnique({ where: { id: job.data.connectionId } });
  if (!conn || conn.status !== 'active') {
    await audit(QUEUE.mailboxSync, job.name, job.data.connectionId, 'skipped', 'connection inactive');
    return;
  }
  const client = createMailClient(conn);
  const ids = job.data.backfill
    ? await client.listRecentInboxIds(25)
    : await client.syncNewMessageIds();

  for (const providerMessageId of ids) {
    const payload: ClassifyEmailJob = { connectionId: conn.id, providerMessageId };
    await enqueue(QUEUE.classifyEmail, 'classify', payload, {
      // idempotent per message: at-least-once webhooks can't double-classify
      jobId: `classify-${jobIdSafe(conn.id)}-${jobIdSafe(providerMessageId)}`,
    });
  }
  await audit(QUEUE.mailboxSync, job.name, conn.id, 'ok', `${ids.length} new message(s)`);
}
