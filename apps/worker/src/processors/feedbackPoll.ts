import type { Job } from 'bullmq';
import {
  createMailClient,
  db,
  domainOf,
  QUEUE,
  type FeedbackPollJob,
  type LabelMap,
} from '@inboxpilot/core';
import { audit } from '../audit';

const LOOKBACK_DAYS = 3;
const MAX_EVENTS_PER_RUN = 50;

/**
 * Detect when the user re-labeled a message we classified: that correction is
 * recorded and fed back into future classifications for that sender/domain.
 */
export async function processFeedbackPoll(job: Job<FeedbackPollJob>): Promise<void> {
  const connections = await db.mailboxConnection.findMany({
    where: job.data.connectionId
      ? { id: job.data.connectionId, status: 'active' }
      : { status: 'active' },
  });

  for (const conn of connections) {
    const labelMap = conn.labelMap as LabelMap;
    if (!labelMap || Object.keys(labelMap).length === 0) continue;

    const events = await db.emailEvent.findMany({
      where: {
        connectionId: conn.id,
        userCorrectedCategory: null,
        classifiedAt: { gte: new Date(Date.now() - LOOKBACK_DAYS * 86_400_000) },
      },
      orderBy: { classifiedAt: 'desc' },
      take: MAX_EVENTS_PER_RUN,
    });
    if (!events.length) continue;

    const client = createMailClient(conn);
    let corrections = 0;
    for (const event of events) {
      try {
        const current = await client.currentCategory(event.providerMessageId, labelMap);
        if (!current || current === event.category) continue;

        await db.emailEvent.update({
          where: { id: event.id },
          data: { userCorrectedCategory: current },
        });
        await db.classificationFeedback.create({
          data: {
            connectionId: conn.id,
            senderEmail: event.senderEmail,
            senderDomain: domainOf(event.senderEmail),
            predicted: event.category,
            corrected: current,
          },
        });
        // Corrections also teach the automation flag in both directions
        if (current === 'marketing' || current === 'low_priority') {
          await db.senderProfile.updateMany({
            where: { connectionId: conn.id, senderEmail: event.senderEmail },
            data: { isAutomated: true },
          });
        } else if (current === 'to_respond' || current === 'action_needed') {
          await db.senderProfile.updateMany({
            where: { connectionId: conn.id, senderEmail: event.senderEmail },
            data: { isAutomated: false, relationship: 'unknown' },
          });
        }
        corrections += 1;
      } catch {
        // message may have been deleted; skip
      }
    }
    if (corrections > 0) {
      await audit(QUEUE.feedbackPoll, job.name, conn.id, 'ok', `${corrections} correction(s) learned`);
    }
  }
}
