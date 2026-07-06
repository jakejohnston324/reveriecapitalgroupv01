import { Queue, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import { env } from './env';

export const QUEUE = {
  mailboxSync: 'mailbox-sync',
  classifyEmail: 'classify-email',
  draftReply: 'draft-reply',
  styleIngest: 'style-ingest',
  feedbackPoll: 'feedback-poll',
  calendarSync: 'calendar-sync',
  meetingSummarize: 'meeting-summarize',
  maintenance: 'maintenance',
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

let redis: IORedis | null = null;

export function redisConnection(): IORedis {
  if (!redis) {
    redis = new IORedis(env('REDIS_URL'), { maxRetriesPerRequest: null });
  }
  return redis;
}

const queues = new Map<QueueName, Queue>();

export function getQueue(name: QueueName): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, {
      connection: redisConnection(),
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 24 * 3600, count: 5_000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
    queues.set(name, q);
  }
  return q;
}

export async function enqueue(
  queue: QueueName,
  jobName: string,
  data: unknown,
  opts?: JobsOptions,
): Promise<void> {
  await getQueue(queue).add(jobName, data, opts);
}
