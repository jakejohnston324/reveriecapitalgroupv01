export * from './env';
export * from './crypto';
export * from './db';
export * from './queues';
export * from './categories';
export * from './types';
export * from './classification/heuristics';
export * from './classification/classifier';
export * from './style/builder';
export * from './drafting/drafter';
export * from './meetings/summarizer';
export * from './providers/utils';
export * from './providers/googleAuth';
export * from './providers/msAuth';
export * from './providers/tokens';
export * from './providers/mailClient';
export * from './providers/recall';
export { GmailClient } from './providers/gmail';
export { GraphClient } from './providers/graph';

// Re-export the Prisma types consumers need so apps never import @prisma/client directly.
export type {
  User,
  MailboxConnection,
  StyleProfile,
  SenderProfile,
  EmailEvent,
  ClassificationFeedback,
  Meeting,
  MeetingSummary,
  Provider,
  ConnectionStatus,
  EmailCategory,
  Relationship,
  MeetingStatus,
} from '@prisma/client';
