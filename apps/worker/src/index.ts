import { Worker, type Processor } from 'bullmq';
import { getQueue, QUEUE, redisConnection, type QueueName } from '@inboxpilot/core';
import { processMailboxSync } from './processors/mailboxSync';
import { processClassifyEmail } from './processors/classifyEmail';
import { processDraftReply } from './processors/draftReply';
import { processStyleIngest } from './processors/styleIngest';
import { processCalendarSync } from './processors/calendarSync';
import { processMeetingSummarize } from './processors/meetingSummarize';
import { processFeedbackPoll } from './processors/feedbackPoll';
import { processMaintenance } from './processors/maintenance';

const PROCESSORS: { queue: QueueName; processor: Processor; concurrency: number }[] = [
  { queue: QUEUE.mailboxSync, processor: processMailboxSync, concurrency: 5 },
  { queue: QUEUE.classifyEmail, processor: processClassifyEmail, concurrency: 5 },
  { queue: QUEUE.draftReply, processor: processDraftReply, concurrency: 3 },
  { queue: QUEUE.styleIngest, processor: processStyleIngest, concurrency: 2 },
  { queue: QUEUE.calendarSync, processor: processCalendarSync, concurrency: 2 },
  { queue: QUEUE.meetingSummarize, processor: processMeetingSummarize, concurrency: 2 },
  { queue: QUEUE.feedbackPoll, processor: processFeedbackPoll, concurrency: 1 },
  { queue: QUEUE.maintenance, processor: processMaintenance, concurrency: 2 },
];

async function scheduleRecurring(): Promise<void> {
  // Repeatable jobs are deduped by jobId; safe to re-add on every boot.
  await getQueue(QUEUE.maintenance).add(
    'renew-watches',
    {},
    { repeat: { every: 3_600_000 }, jobId: 'renew-watches' },
  );
  await getQueue(QUEUE.maintenance).add(
    'poll-sync',
    {},
    { repeat: { every: 5 * 60_000 }, jobId: 'poll-sync' },
  );
  await getQueue(QUEUE.calendarSync).add(
    'scan',
    {},
    { repeat: { every: 15 * 60_000 }, jobId: 'calendar-scan' },
  );
  await getQueue(QUEUE.feedbackPoll).add(
    'scan',
    {},
    { repeat: { every: 6 * 3_600_000 }, jobId: 'feedback-scan' },
  );
}

async function main(): Promise<void> {
  const connection = redisConnection();
  const workers = PROCESSORS.map(({ queue, processor, concurrency }) => {
    const worker = new Worker(queue, processor, { connection, concurrency });
    worker.on('failed', (job, err) => {
      console.error(`[${queue}] job ${job?.id} failed (attempt ${job?.attemptsMade}):`, err.message);
    });
    worker.on('error', (err) => {
      console.error(`[${queue}] worker error:`, err.message);
    });
    return worker;
  });

  await scheduleRecurring();
  console.log(`InboxPilot worker up: ${workers.length} queues`);

  const shutdown = async () => {
    console.log('Shutting down workers...');
    await Promise.allSettled(workers.map((w) => w.close()));
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Worker failed to start:', err);
  process.exit(1);
});
