import type { EmailCategory, Relationship } from '@prisma/client';

// ---- Job payloads ----

export interface MailboxSyncJob {
  connectionId: string;
  // initial backfill after connect: classify the most recent inbox messages
  backfill?: boolean;
}

export interface ClassifyEmailJob {
  connectionId: string;
  providerMessageId: string;
}

export interface DraftReplyJob {
  connectionId: string;
  providerMessageId: string;
  providerThreadId: string;
}

export interface StyleIngestJob {
  connectionId: string;
}

export interface CalendarSyncJob {
  connectionId?: string; // absent => scan all active connections
}

export interface MeetingSummarizeJob {
  recallBotId: string;
}

export interface FeedbackPollJob {
  connectionId?: string; // absent => scan all active connections
}

export interface BootstrapConnectionJob {
  connectionId: string;
}

// ---- Normalized email shape shared by both providers ----
// Held in memory during processing only; never persisted.

export interface Address {
  email: string;
  name?: string;
}

export interface NormalizedMessage {
  id: string;
  threadId: string;
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  receivedAt: Date;
  bodyText: string;
  /** lowercase header name -> value; only routing/automation headers are captured */
  headers: Record<string, string>;
  /** provider-native labels/categories currently on the message */
  rawLabels: string[];
}

export interface ClassificationResult {
  category: EmailCategory;
  confidence: number;
  needsReply: boolean;
  relationship: Relationship;
  toneHint?: string;
  source: 'heuristic' | 'llm';
  modelUsed?: string;
}

export interface MeetingSummaryContent {
  overview: string;
  decisions: string[];
  action_items: { owner: string; task: string; due?: string }[];
  follow_ups: string[];
}

export interface UserSettings {
  autoJoinMeetings: boolean;
  summaryRecipients: 'attendees' | 'self';
  draftReplies: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  autoJoinMeetings: true,
  summaryRecipients: 'attendees',
  draftReplies: true,
};

export function parseSettings(raw: unknown): UserSettings {
  const obj = (raw ?? {}) as Partial<UserSettings>;
  return {
    autoJoinMeetings: obj.autoJoinMeetings ?? DEFAULT_SETTINGS.autoJoinMeetings,
    summaryRecipients: obj.summaryRecipients === 'self' ? 'self' : 'attendees',
    draftReplies: obj.draftReplies ?? DEFAULT_SETTINGS.draftReplies,
  };
}
