import type { Job } from 'bullmq';
import {
  createMailClient,
  db,
  draftReply,
  QUEUE,
  type DraftReplyJob,
} from '@inboxpilot/core';
import { audit } from '../audit';

export async function processDraftReply(job: Job<DraftReplyJob>): Promise<void> {
  const { connectionId, providerMessageId, providerThreadId } = job.data;
  const conn = await db.mailboxConnection.findUnique({
    where: { id: connectionId },
    include: { user: true, styleProfile: true },
  });
  if (!conn || conn.status !== 'active') return;

  const event = await db.emailEvent.findUnique({
    where: { connectionId_providerMessageId: { connectionId, providerMessageId } },
  });
  if (event?.draftCreated) return;

  if (!conn.styleProfile) {
    // retried with backoff until style ingest (kicked off at connect) finishes
    throw new Error('style profile not ready yet');
  }

  const client = createMailClient(conn);
  const thread = await client.getThreadMessages(providerThreadId, 6);
  const latest =
    thread.find((m) => m.id === providerMessageId) ??
    (await client.getMessage(providerMessageId));
  if (!latest) {
    await audit(QUEUE.draftReply, job.name, providerMessageId, 'skipped', 'message gone');
    return;
  }

  const sender = await db.senderProfile.findUnique({
    where: { connectionId_senderEmail: { connectionId, senderEmail: latest.from.email } },
  });

  const body = await draftReply({
    thread: thread.length ? thread : [latest],
    latest,
    style: conn.styleProfile,
    relationship: sender?.relationship ?? 'unknown',
    toneHint: sender?.toneHint ?? null,
    userEmail: conn.providerAccountEmail,
    userName: conn.user.name,
  });
  if (!body) {
    await audit(QUEUE.draftReply, job.name, providerMessageId, 'skipped', 'empty draft');
    return;
  }

  const draftId = await client.createDraftReply(latest, body);

  if (event) {
    await db.emailEvent.update({
      where: { id: event.id },
      data: { draftCreated: true, providerDraftId: draftId },
    });
  }
  await audit(QUEUE.draftReply, job.name, providerMessageId, 'ok', `draft ${draftId}`);
}
