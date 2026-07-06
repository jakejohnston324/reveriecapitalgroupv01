import type { EmailCategory, MailboxConnection } from '@prisma/client';
import { db } from '../db';
import { env, envOptional } from '../env';
import { CATEGORIES, CATEGORY_KEYS, type LabelMap } from '../categories';
import type { NormalizedMessage } from '../types';
import type { CalendarEvent, MailClient } from './mailClient';
import { getAccessToken } from './tokens';
import { extractMeetingUrl, parseAddress, parseAddressList, stripHtml } from './utils';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CALENDAR = 'https://www.googleapis.com/calendar/v3';

const CAPTURED_HEADERS = new Set([
  'from', 'to', 'cc', 'subject', 'date', 'message-id', 'reply-to',
  'list-unsubscribe', 'list-id', 'precedence', 'auto-submitted', 'x-autoreply',
]);

interface GmailMessagePayload {
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: GmailMessagePayload[];
}

interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailMessagePayload;
}

export class GmailClient implements MailClient {
  constructor(readonly conn: MailboxConnection) {}

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const token = await getAccessToken(this.conn);
    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (res.status === 404) throw new NotFoundError(url);
    if (!res.ok) throw new Error(`Gmail API ${res.status} for ${url.split('?')[0]}: ${await res.text()}`);
    return (await res.json()) as T;
  }

  // ---- Sync ----

  async syncNewMessageIds(): Promise<string[]> {
    if (!this.conn.syncCursor) {
      await this.resetCursor();
      return [];
    }
    const ids = new Set<string>();
    let pageToken: string | undefined;
    let latestHistoryId = this.conn.syncCursor;
    try {
      do {
        const params = new URLSearchParams({
          startHistoryId: this.conn.syncCursor,
          historyTypes: 'messageAdded',
          labelId: 'INBOX',
        });
        if (pageToken) params.set('pageToken', pageToken);
        const page = await this.fetchJson<{
          history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[];
          historyId?: string;
          nextPageToken?: string;
        }>(`${GMAIL}/history?${params}`);
        for (const entry of page.history ?? []) {
          for (const added of entry.messagesAdded ?? []) {
            if (added.message.labelIds?.includes('INBOX')) ids.add(added.message.id);
          }
        }
        if (page.historyId) latestHistoryId = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
    } catch (err) {
      // startHistoryId too old (Gmail keeps ~1 week of history): re-baseline
      if (err instanceof NotFoundError) {
        await this.resetCursor();
        return [];
      }
      throw err;
    }
    await this.saveCursor(latestHistoryId);
    return [...ids];
  }

  private async resetCursor(): Promise<void> {
    const profile = await this.fetchJson<{ historyId: string }>(`${GMAIL}/profile`);
    await this.saveCursor(profile.historyId);
  }

  private async saveCursor(cursor: string): Promise<void> {
    this.conn.syncCursor = cursor;
    await db.mailboxConnection.update({
      where: { id: this.conn.id },
      data: { syncCursor: cursor },
    });
  }

  async listRecentInboxIds(max: number): Promise<string[]> {
    const page = await this.fetchJson<{ messages?: { id: string }[] }>(
      `${GMAIL}/messages?labelIds=INBOX&maxResults=${max}`,
    );
    return (page.messages ?? []).map((m) => m.id);
  }

  // ---- Messages ----

  async getMessage(id: string): Promise<NormalizedMessage | null> {
    try {
      const raw = await this.fetchJson<GmailMessage>(`${GMAIL}/messages/${id}?format=full`);
      return parseGmailMessage(raw);
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
  }

  async getThreadMessages(threadId: string, max: number): Promise<NormalizedMessage[]> {
    try {
      const thread = await this.fetchJson<{ messages?: GmailMessage[] }>(
        `${GMAIL}/threads/${threadId}?format=full`,
      );
      const parsed = (thread.messages ?? []).map(parseGmailMessage);
      parsed.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
      return parsed.slice(-max);
    } catch (err) {
      if (err instanceof NotFoundError) return [];
      throw err;
    }
  }

  async listSentMessages(max: number): Promise<NormalizedMessage[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    while (ids.length < max) {
      const params = new URLSearchParams({
        labelIds: 'SENT',
        maxResults: String(Math.min(100, max - ids.length)),
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.fetchJson<{ messages?: { id: string }[]; nextPageToken?: string }>(
        `${GMAIL}/messages?${params}`,
      );
      ids.push(...(page.messages ?? []).map((m) => m.id));
      pageToken = page.nextPageToken;
      if (!pageToken || !(page.messages ?? []).length) break;
    }
    const messages: NormalizedMessage[] = [];
    const batchSize = 8;
    for (let i = 0; i < ids.length; i += batchSize) {
      const batch = await Promise.all(ids.slice(i, i + batchSize).map((id) => this.getMessage(id)));
      for (const msg of batch) if (msg) messages.push(msg);
    }
    return messages;
  }

  // ---- Labels ----

  async ensureLabels(): Promise<LabelMap> {
    const existing = await this.fetchJson<{ labels: { id: string; name: string }[] }>(
      `${GMAIL}/labels`,
    );
    const byName = new Map(existing.labels.map((l) => [l.name, l.id]));
    const map: LabelMap = {};
    for (const key of CATEGORY_KEYS) {
      const name = CATEGORIES[key].label;
      let id = byName.get(name);
      if (!id) {
        const created = await this.fetchJson<{ id: string }>(`${GMAIL}/labels`, {
          method: 'POST',
          body: JSON.stringify({
            name,
            labelListVisibility: 'labelShow',
            messageListVisibility: 'show',
          }),
        });
        id = created.id;
      }
      map[key] = id;
    }
    await db.mailboxConnection.update({
      where: { id: this.conn.id },
      data: { labelMap: map },
    });
    this.conn.labelMap = map;
    return map;
  }

  async applyCategory(messageId: string, category: EmailCategory, labelMap: LabelMap): Promise<void> {
    const addLabelIds = [labelMap[category]].filter(Boolean);
    const removeLabelIds = CATEGORY_KEYS.filter((k) => k !== category)
      .map((k) => labelMap[k])
      .filter(Boolean);
    await this.fetchJson(`${GMAIL}/messages/${messageId}/modify`, {
      method: 'POST',
      body: JSON.stringify({ addLabelIds, removeLabelIds }),
    });
  }

  async currentCategory(messageId: string, labelMap: LabelMap): Promise<EmailCategory | null> {
    try {
      const msg = await this.fetchJson<{ labelIds?: string[] }>(
        `${GMAIL}/messages/${messageId}?format=minimal`,
      );
      const labels = new Set(msg.labelIds ?? []);
      for (const key of CATEGORY_KEYS) {
        const id = labelMap[key];
        if (id && labels.has(id)) return key;
      }
      return null;
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
  }

  // ---- Drafts & send ----

  async createDraftReply(original: NormalizedMessage, bodyText: string): Promise<string> {
    const replyTo = original.headers['reply-to']
      ? parseAddress(original.headers['reply-to'])
      : original.from;
    const subject = /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;
    const headers: Record<string, string> = {
      To: replyTo.email,
      Subject: encodeHeader(subject),
    };
    const messageId = original.headers['message-id'];
    if (messageId) {
      headers['In-Reply-To'] = messageId;
      headers['References'] = messageId;
    }
    const raw = buildMime(headers, 'text/plain', bodyText);
    const draft = await this.fetchJson<{ id: string }>(`${GMAIL}/drafts`, {
      method: 'POST',
      body: JSON.stringify({ message: { raw, threadId: original.threadId } }),
    });
    return draft.id;
  }

  async sendEmail(to: string[], subject: string, html: string): Promise<void> {
    const raw = buildMime({ To: to.join(', '), Subject: encodeHeader(subject) }, 'text/html', html);
    await this.fetchJson(`${GMAIL}/messages/send`, {
      method: 'POST',
      body: JSON.stringify({ raw }),
    });
  }

  // ---- Watch ----

  async setupWatch(): Promise<void> {
    const topic = envOptional('GOOGLE_PUBSUB_TOPIC');
    if (!topic) {
      // No Pub/Sub configured: the worker's poll-sync fallback covers this mailbox
      await db.mailboxConnection.update({
        where: { id: this.conn.id },
        data: { watchRef: null, watchExpiresAt: null },
      });
      return;
    }
    const res = await this.fetchJson<{ historyId: string; expiration: string }>(`${GMAIL}/watch`, {
      method: 'POST',
      body: JSON.stringify({
        topicName: topic,
        labelIds: ['INBOX'],
        labelFilterBehavior: 'INCLUDE',
      }),
    });
    if (!this.conn.syncCursor) await this.saveCursor(res.historyId);
    await db.mailboxConnection.update({
      where: { id: this.conn.id },
      data: { watchRef: 'gmail-watch', watchExpiresAt: new Date(Number(res.expiration)) },
    });
  }

  async teardown(): Promise<void> {
    try {
      const token = await getAccessToken(this.conn);
      await fetch(`${GMAIL}/stop`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // best effort
    }
  }

  // ---- Calendar ----

  async listUpcomingEvents(hoursAhead: number): Promise<CalendarEvent[]> {
    const now = new Date();
    const params = new URLSearchParams({
      timeMin: now.toISOString(),
      timeMax: new Date(now.getTime() + hoursAhead * 3_600_000).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '50',
    });
    const page = await this.fetchJson<{
      items?: {
        id: string;
        summary?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
        attendees?: { email: string; displayName?: string; resource?: boolean }[];
        hangoutLink?: string;
        location?: string;
        description?: string;
        conferenceData?: { entryPoints?: { uri?: string }[] };
      }[];
    }>(`${CALENDAR}/calendars/primary/events?${params}`);

    const events: CalendarEvent[] = [];
    for (const item of page.items ?? []) {
      const startRaw = item.start?.dateTime;
      if (!startRaw) continue; // skip all-day events
      const conferenceUris = (item.conferenceData?.entryPoints ?? [])
        .map((e) => e.uri)
        .join(' ');
      const meeting = extractMeetingUrl(
        item.hangoutLink,
        conferenceUris,
        item.location,
        item.description,
      );
      events.push({
        id: item.id,
        title: item.summary ?? '(untitled meeting)',
        startsAt: new Date(startRaw),
        endsAt: item.end?.dateTime ? new Date(item.end.dateTime) : undefined,
        attendees: (item.attendees ?? [])
          .filter((a) => !a.resource)
          .map((a) => ({ email: a.email.toLowerCase(), name: a.displayName })),
        meetingUrl: meeting?.url,
        platform: meeting?.platform,
      });
    }
    return events;
  }
}

class NotFoundError extends Error {
  constructor(url: string) {
    super(`Not found: ${url.split('?')[0]}`);
  }
}

// ---- parsing helpers ----

function decodeBody(data: string | undefined): string {
  if (!data) return '';
  return Buffer.from(data, 'base64url').toString('utf8');
}

function findBody(payload: GmailMessagePayload | undefined): { text: string; isHtml: boolean } {
  if (!payload) return { text: '', isHtml: false };
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return { text: decodeBody(payload.body.data), isHtml: false };
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return { text: decodeBody(payload.body.data), isHtml: true };
  }
  let html: string | null = null;
  for (const part of payload.parts ?? []) {
    const found = findBody(part);
    if (found.text && !found.isHtml) return found;
    if (found.text && html === null) html = found.text;
  }
  return html !== null ? { text: html, isHtml: true } : { text: '', isHtml: false };
}

function parseGmailMessage(raw: GmailMessage): NormalizedMessage {
  const headers: Record<string, string> = {};
  for (const h of raw.payload?.headers ?? []) {
    const name = h.name.toLowerCase();
    if (CAPTURED_HEADERS.has(name)) headers[name] = h.value;
  }
  const body = findBody(raw.payload);
  return {
    id: raw.id,
    threadId: raw.threadId,
    from: parseAddress(headers['from'] ?? ''),
    to: parseAddressList(headers['to']),
    cc: parseAddressList(headers['cc']),
    subject: headers['subject'] ?? '',
    receivedAt: raw.internalDate ? new Date(Number(raw.internalDate)) : new Date(),
    bodyText: body.isHtml ? stripHtml(body.text) : body.text.trim(),
    headers,
    rawLabels: raw.labelIds ?? [],
  };
}

// ---- MIME helpers ----

function encodeHeader(value: string): string {
  // RFC 2047 encoded-word for non-ASCII header values
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function buildMime(
  headers: Record<string, string>,
  contentType: 'text/plain' | 'text/html',
  body: string,
): string {
  const encodedBody = Buffer.from(body, 'utf8')
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');
  const lines = [
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0',
    `Content-Type: ${contentType}; charset="UTF-8"`,
    'Content-Transfer-Encoding: base64',
    '',
    encodedBody,
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}
