import type { Job } from 'bullmq';
import {
  buildStyleProfile,
  createMailClient,
  db,
  domainOf,
  QUEUE,
  type StyleIngestJob,
} from '@inboxpilot/core';
import { audit } from '../audit';

const SENT_SAMPLE_SIZE = 300;

export async function processStyleIngest(job: Job<StyleIngestJob>): Promise<void> {
  const conn = await db.mailboxConnection.findUnique({ where: { id: job.data.connectionId } });
  if (!conn || conn.status !== 'active') return;

  const client = createMailClient(conn);
  // Sent mail is pulled into memory, distilled, and discarded — never stored.
  const sent = await client.listSentMessages(SENT_SAMPLE_SIZE);

  const profile = await buildStyleProfile(sent);
  if (!profile) {
    await audit(QUEUE.styleIngest, job.name, conn.id, 'skipped', 'not enough sent mail to profile');
    return;
  }

  await db.styleProfile.upsert({
    where: { connectionId: conn.id },
    create: {
      connectionId: conn.id,
      formalityScore: profile.formalityScore,
      greetingPatterns: profile.greetingPatterns,
      signoffPatterns: profile.signoffPatterns,
      commonPhrases: profile.commonPhrases,
      punctuationHabits: profile.punctuationHabits,
      avgSentenceLen: profile.avgSentenceLen,
      avgReplyLenWords: profile.avgReplyLenWords,
      contractionRatio: profile.contractionRatio,
      stylePrompt: profile.stylePrompt,
      sampleCount: profile.sampleCount,
    },
    update: {
      formalityScore: profile.formalityScore,
      greetingPatterns: profile.greetingPatterns,
      signoffPatterns: profile.signoffPatterns,
      commonPhrases: profile.commonPhrases,
      punctuationHabits: profile.punctuationHabits,
      avgSentenceLen: profile.avgSentenceLen,
      avgReplyLenWords: profile.avgReplyLenWords,
      contractionRatio: profile.contractionRatio,
      stylePrompt: profile.stylePrompt,
      sampleCount: profile.sampleCount,
      builtAt: new Date(),
    },
  });

  // Who the user actually writes to is the strongest relationship signal we
  // have: seed reply counts so classification & tone pick it up immediately.
  const self = conn.providerAccountEmail.toLowerCase();
  const replyCounts = new Map<string, number>();
  for (const msg of sent) {
    for (const addr of [...msg.to, ...msg.cc]) {
      if (!addr.email || addr.email === self) continue;
      replyCounts.set(addr.email, (replyCounts.get(addr.email) ?? 0) + 1);
    }
  }
  for (const [senderEmail, count] of replyCounts) {
    await db.senderProfile.upsert({
      where: { connectionId_senderEmail: { connectionId: conn.id, senderEmail } },
      create: {
        connectionId: conn.id,
        senderEmail,
        senderDomain: domainOf(senderEmail),
        emailsReplied: count,
      },
      update: { emailsReplied: count },
    });
  }

  await audit(
    QUEUE.styleIngest,
    job.name,
    conn.id,
    'ok',
    `profiled ${profile.sampleCount} emails, ${replyCounts.size} correspondents`,
  );
}
