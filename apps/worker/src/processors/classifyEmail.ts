import type { Job } from 'bullmq';
import {
  classifyMessage,
  createMailClient,
  db,
  detectAutomationSignals,
  domainOf,
  enqueue,
  parseSettings,
  QUEUE,
  type ClassifyEmailJob,
  type DraftReplyJob,
  type LabelMap,
} from '@inboxpilot/core';
import { audit } from '../audit';

export async function processClassifyEmail(job: Job<ClassifyEmailJob>): Promise<void> {
  const { connectionId, providerMessageId } = job.data;
  const conn = await db.mailboxConnection.findUnique({
    where: { id: connectionId },
    include: { user: true },
  });
  if (!conn || conn.status !== 'active') return;

  const existing = await db.emailEvent.findUnique({
    where: { connectionId_providerMessageId: { connectionId, providerMessageId } },
  });
  if (existing) return;

  const client = createMailClient(conn);
  const msg = await client.getMessage(providerMessageId);
  if (!msg || !msg.from.email) {
    await audit(QUEUE.classifyEmail, job.name, providerMessageId, 'skipped', 'message gone or unparsable');
    return;
  }
  // never classify the user's own outbound mail or drafts
  if (
    msg.from.email === conn.providerAccountEmail.toLowerCase() ||
    msg.rawLabels.includes('DRAFT') ||
    msg.rawLabels.includes('SENT')
  ) {
    return;
  }

  const senderEmail = msg.from.email;
  const senderDomain = domainOf(senderEmail);
  const sender = await db.senderProfile.findUnique({
    where: { connectionId_senderEmail: { connectionId, senderEmail } },
  });
  const feedback = await db.classificationFeedback.findMany({
    where: {
      connectionId,
      OR: [{ senderEmail }, { senderDomain }],
    },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });

  const result = await classifyMessage({
    msg,
    userEmail: conn.providerAccountEmail,
    sender,
    feedback,
  });

  // Label in the native inbox
  let labelMap = conn.labelMap as LabelMap;
  if (!labelMap || Object.keys(labelMap).length === 0) {
    labelMap = await client.ensureLabels();
  }
  await client.applyCategory(providerMessageId, result.category, labelMap);

  // Update sender knowledge
  const signals = detectAutomationSignals(msg);
  const isAutomated = result.relationship === 'automated' || signals.length > 0;
  await db.senderProfile.upsert({
    where: { connectionId_senderEmail: { connectionId, senderEmail } },
    create: {
      connectionId,
      senderEmail,
      senderDomain,
      relationship: result.relationship,
      isAutomated,
      automationSignals: signals,
      emailsReceived: 1,
      toneHint: result.toneHint,
      lastInteractionAt: msg.receivedAt,
    },
    update: {
      emailsReceived: { increment: 1 },
      lastInteractionAt: msg.receivedAt,
      automationSignals: signals,
      ...(isAutomated ? { isAutomated: true } : {}),
      // keep an established human relationship; only fill in unknowns
      ...(sender && sender.relationship === 'unknown' && result.relationship !== 'unknown'
        ? { relationship: result.relationship }
        : {}),
      ...(result.toneHint ? { toneHint: result.toneHint } : {}),
    },
  });

  await db.emailEvent.create({
    data: {
      connectionId,
      providerMessageId,
      providerThreadId: msg.threadId,
      senderEmail,
      receivedAt: msg.receivedAt,
      category: result.category,
      confidence: result.confidence,
      needsReply: result.needsReply,
      source: result.source,
      modelUsed: result.modelUsed,
    },
  });

  const settings = parseSettings(conn.user.settings);
  if (result.needsReply && settings.draftReplies) {
    const payload: DraftReplyJob = {
      connectionId,
      providerMessageId,
      providerThreadId: msg.threadId,
    };
    await enqueue(QUEUE.draftReply, 'draft', payload, {
      // style profile may still be building right after connect; be patient
      attempts: 8,
      backoff: { type: 'exponential', delay: 15_000 },
    });
  }

  await audit(
    QUEUE.classifyEmail,
    job.name,
    providerMessageId,
    'ok',
    `${result.category} (${result.source}, ${result.confidence.toFixed(2)})`,
  );
}
