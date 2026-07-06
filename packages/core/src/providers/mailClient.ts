import type { EmailCategory, MailboxConnection } from '@prisma/client';
import type { LabelMap } from '../categories';
import type { Address, NormalizedMessage } from '../types';
import { GmailClient } from './gmail';
import { GraphClient } from './graph';

export interface CalendarEvent {
  id: string;
  title: string;
  startsAt: Date;
  endsAt?: Date;
  attendees: Address[];
  meetingUrl?: string;
  platform?: 'meet' | 'teams';
}

/**
 * Provider-agnostic mailbox operations. Implementations fetch content from
 * the provider on demand and never persist bodies anywhere.
 */
export interface MailClient {
  readonly conn: MailboxConnection;

  /** Message ids that arrived since the stored sync cursor; advances the cursor. */
  syncNewMessageIds(): Promise<string[]>;
  /** Most recent inbox message ids (used for the initial backfill after connect). */
  listRecentInboxIds(max: number): Promise<string[]>;
  getMessage(id: string): Promise<NormalizedMessage | null>;
  getThreadMessages(threadId: string, max: number): Promise<NormalizedMessage[]>;
  listSentMessages(max: number): Promise<NormalizedMessage[]>;

  /** Create our labels/categories in the provider if missing; returns the map. */
  ensureLabels(): Promise<LabelMap>;
  applyCategory(messageId: string, category: EmailCategory, labelMap: LabelMap): Promise<void>;
  /** Which of our categories is currently on the message (feedback learning). */
  currentCategory(messageId: string, labelMap: LabelMap): Promise<EmailCategory | null>;

  /** Save a reply draft on the original thread; returns the provider draft id. */
  createDraftReply(original: NormalizedMessage, bodyText: string): Promise<string>;
  /** Send an email from the user's own mailbox (meeting summaries). */
  sendEmail(to: string[], subject: string, html: string): Promise<void>;

  /** Create or renew the push channel (Gmail watch / Graph subscription). */
  setupWatch(): Promise<void>;
  /** Best-effort removal of push channels on disconnect. */
  teardown(): Promise<void>;

  listUpcomingEvents(hoursAhead: number): Promise<CalendarEvent[]>;
}

export function createMailClient(conn: MailboxConnection): MailClient {
  return conn.provider === 'google' ? new GmailClient(conn) : new GraphClient(conn);
}
