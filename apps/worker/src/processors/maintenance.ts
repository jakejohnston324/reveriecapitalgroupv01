import type { Job } from 'bullmq';
import {
  createMailClient,
  db,
  enqueue,
  QUEUE,
  type BootstrapConnectionJob,
  type CalendarSyncJob,
  type MailboxSyncJob,
  type StyleIngestJob,
} from '@inboxpilot/core';
import { audit } from '../audit';

export async function processMaintenance(job: Job): Promise<void> {
  switch (job.name) {
    case 'bootstrap-connection':
      return bootstrapConnection(job.data as BootstrapConnectionJob);
    case 'renew-watches':
      return renewWatches();
    case 'poll-sync':
      return pollSyncFallback();
    default:
      await audit(QUEUE.maintenance, job.name, null, 'skipped', 'unknown maintenance job');
  }
}

/**
 * Everything that has to happen right after a mailbox is connected, ordered
 * so the user sees results (labels on recent mail) within the first minute.
 */
async function bootstrapConnection(data: BootstrapConnectionJob): Promise<void> {
  const conn = await db.mailboxConnection.findUnique({ where: { id: data.connectionId } });
  if (!conn || conn.status !== 'active') return;

  const client = createMailClient(conn);
  await client.ensureLabels();

  try {
    await client.setupWatch();
  } catch (err) {
    // push channel is an optimization; poll-sync fallback keeps working
    await audit(QUEUE.maintenance, 'bootstrap-connection', conn.id, 'error', `watch: ${String(err)}`);
  }

  await enqueue(QUEUE.styleIngest, 'ingest', { connectionId: conn.id } satisfies StyleIngestJob);
  await enqueue(QUEUE.mailboxSync, 'backfill', {
    connectionId: conn.id,
    backfill: true,
  } satisfies MailboxSyncJob);
  await enqueue(QUEUE.calendarSync, 'sync', { connectionId: conn.id } satisfies CalendarSyncJob);

  await audit(QUEUE.maintenance, 'bootstrap-connection', conn.id, 'ok');
}

async function renewWatches(): Promise<void> {
  const soon = new Date(Date.now() + 12 * 3_600_000);
  const connections = await db.mailboxConnection.findMany({
    where: {
      status: 'active',
      OR: [{ watchExpiresAt: { lt: soon } }, { watchExpiresAt: null }],
    },
  });
  for (const conn of connections) {
    try {
      await createMailClient(conn).setupWatch();
    } catch (err) {
      await audit(QUEUE.maintenance, 'renew-watches', conn.id, 'error', String(err));
    }
  }
}

/** Polling fallback for mailboxes without a working push channel. */
async function pollSyncFallback(): Promise<void> {
  const connections = await db.mailboxConnection.findMany({
    where: { status: 'active', watchRef: null },
    select: { id: true },
  });
  for (const conn of connections) {
    await enqueue(QUEUE.mailboxSync, 'poll', { connectionId: conn.id } satisfies MailboxSyncJob);
  }
}
