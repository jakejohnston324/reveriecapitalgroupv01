import type { EmailCategory, MailboxConnection } from '@prisma/client';
import { db } from '../db';
import { env } from '../env';
import { CATEGORIES, CATEGORY_KEYS, type LabelMap } from '../categories';
import type { NormalizedMessage } from '../types';
import type { CalendarEvent, MailClient } from './mailClient';
import { getAccessToken } from './tokens';
import { extractMeetingUrl, stripHtml, textToHtml } from './utils';

const GRAPH = 'https://graph.microsoft.com/v1.0';

// Graph mail subscriptions max out around 3 days; renew well before expiry.
const SUBSCRIPTION_MINUTES = 3_600; // 2.5 days

const MESSAGE_SELECT =
  '$select=id,conversationId,subject,from,replyTo,toRecipients,ccRecipients,receivedDateTime,body,categories,internetMessageHeaders';

const CAPTURED_HEADERS = new Set([
  'message-id', 'list-unsubscribe', 'list-id', 'precedence', 'auto-submitted', 'x-autoreply',
]);

interface GraphRecipient {
  emailAddress?: { address?: string; name?: string };
}

interface GraphMessage {
  id: string;
  conversationId?: string;
  subject?: string;
  from?: GraphRecipient;
  replyTo?: GraphRecipient[];
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  receivedDateTime?: string;
  body?: { contentType?: string; content?: string };
  categories?: string[];
  internetMessageHeaders?: { name: string; value: string }[];
}

export class GraphClient implements MailClient {
  constructor(readonly conn: MailboxConnection) {}

  private async fetchRaw(url: string, init?: RequestInit): Promise<Response> {
    const token = await getAccessToken(this.conn);
    const target = url.startsWith('http') ? url : `${GRAPH}${url}`;
    return fetch(target, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  }

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchRaw(url, init);
    if (res.status === 404) throw new GraphNotFoundError(url);
    if (!res.ok) throw new Error(`Graph API ${res.status} for ${url.split('?')[0]}: ${await res.text()}`);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  // ---- Sync (delta queries) ----

  async syncNewMessageIds(): Promise<string[]> {
    let url = this.conn.syncCursor ?? `/me/mailFolders/inbox/messages/delta?$select=id&$top=50`;
    const baseline = !this.conn.syncCursor;
    const ids: string[] = [];
    let deltaLink: string | undefined;
    try {
      while (url) {
        const page = await this.fetchJson<{
          value: ({ id: string } & { '@removed'?: unknown })[];
          '@odata.nextLink'?: string;
          '@odata.deltaLink'?: string;
        }>(url);
        if (!baseline) {
          for (const item of page.value) {
            if (!item['@removed']) ids.push(item.id);
          }
        }
        deltaLink = page['@odata.deltaLink'];
        url = page['@odata.nextLink'] ?? '';
      }
    } catch (err) {
      if (err instanceof GraphNotFoundError || String(err).includes('SyncStateNotFound')) {
        // stale delta token: reset and re-baseline on the next run
        await this.saveCursor(null);
        return [];
      }
      throw err;
    }
    if (deltaLink) await this.saveCursor(deltaLink);
    return ids;
  }

  private async saveCursor(cursor: string | null): Promise<void> {
    this.conn.syncCursor = cursor;
    await db.mailboxConnection.update({
      where: { id: this.conn.id },
      data: { syncCursor: cursor },
    });
  }

  async listRecentInboxIds(max: number): Promise<string[]> {
    const page = await this.fetchJson<{ value: { id: string }[] }>(
      `/me/mailFolders/inbox/messages?$top=${max}&$select=id&$orderby=receivedDateTime desc`,
    );
    return page.value.map((m) => m.id);
  }

  // ---- Messages ----

  async getMessage(id: string): Promise<NormalizedMessage | null> {
    try {
      const raw = await this.fetchJson<GraphMessage>(`/me/messages/${id}?${MESSAGE_SELECT}`);
      return parseGraphMessage(raw);
    } catch (err) {
      if (err instanceof GraphNotFoundError) return null;
      throw err;
    }
  }

  async getThreadMessages(threadId: string, max: number): Promise<NormalizedMessage[]> {
    // No $orderby together with the conversationId filter (Graph rejects the
    // combination on mail folders); sort client-side instead.
    const filter = encodeURIComponent(`conversationId eq '${threadId.replace(/'/g, "''")}'`);
    const page = await this.fetchJson<{ value: GraphMessage[] }>(
      `/me/messages?$filter=${filter}&$top=${Math.max(max, 10)}&${MESSAGE_SELECT}`,
    );
    const parsed = page.value.map(parseGraphMessage);
    parsed.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
    return parsed.slice(-max);
  }

  async listSentMessages(max: number): Promise<NormalizedMessage[]> {
    const messages: NormalizedMessage[] = [];
    let url = `/me/mailFolders/sentitems/messages?$top=100&$orderby=sentDateTime desc&${MESSAGE_SELECT}`;
    while (url && messages.length < max) {
      const page = await this.fetchJson<{ value: GraphMessage[]; '@odata.nextLink'?: string }>(url);
      for (const raw of page.value) {
        messages.push(parseGraphMessage(raw));
        if (messages.length >= max) break;
      }
      url = page['@odata.nextLink'] ?? '';
    }
    return messages;
  }

  // ---- Categories (Outlook's label equivalent) ----

  async ensureLabels(): Promise<LabelMap> {
    const existing = await this.fetchJson<{ value: { displayName: string }[] }>(
      '/me/outlook/masterCategories?$top=100',
    );
    const names = new Set(existing.value.map((c) => c.displayName));
    const map: LabelMap = {};
    for (const key of CATEGORY_KEYS) {
      const def = CATEGORIES[key];
      if (!names.has(def.label)) {
        await this.fetchJson('/me/outlook/masterCategories', {
          method: 'POST',
          body: JSON.stringify({ displayName: def.label, color: def.outlookColor }),
        });
      }
      map[key] = def.label;
    }
    await db.mailboxConnection.update({
      where: { id: this.conn.id },
      data: { labelMap: map },
    });
    this.conn.labelMap = map;
    return map;
  }

  async applyCategory(messageId: string, category: EmailCategory, labelMap: LabelMap): Promise<void> {
    const ourLabels = new Set(Object.values(labelMap));
    const current = await this.fetchJson<{ categories?: string[] }>(
      `/me/messages/${messageId}?$select=categories`,
    );
    const kept = (current.categories ?? []).filter((c) => !ourLabels.has(c));
    const target = labelMap[category];
    await this.fetchJson(`/me/messages/${messageId}`, {
      method: 'PATCH',
      body: JSON.stringify({ categories: target ? [...kept, target] : kept }),
    });
  }

  async currentCategory(messageId: string, labelMap: LabelMap): Promise<EmailCategory | null> {
    try {
      const msg = await this.fetchJson<{ categories?: string[] }>(
        `/me/messages/${messageId}?$select=categories`,
      );
      const current = new Set(msg.categories ?? []);
      for (const key of CATEGORY_KEYS) {
        const label = labelMap[key];
        if (label && current.has(label)) return key;
      }
      return null;
    } catch (err) {
      if (err instanceof GraphNotFoundError) return null;
      throw err;
    }
  }

  // ---- Drafts & send ----

  async createDraftReply(original: NormalizedMessage, bodyText: string): Promise<string> {
    // createReply builds a draft on the thread with quoted history included
    const draft = await this.fetchJson<{ id: string; body?: { content?: string } }>(
      `/me/messages/${original.id}/createReply`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    const quoted = draft.body?.content ?? '';
    await this.fetchJson(`/me/messages/${draft.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        body: {
          contentType: 'html',
          content: `<div>${textToHtml(bodyText)}</div><br>${quoted}`,
        },
      }),
    });
    return draft.id;
  }

  async sendEmail(to: string[], subject: string, html: string): Promise<void> {
    await this.fetchJson('/me/sendMail', {
      method: 'POST',
      body: JSON.stringify({
        message: {
          subject,
          body: { contentType: 'html', content: html },
          toRecipients: to.map((address) => ({ emailAddress: { address } })),
        },
        saveToSentItems: true,
      }),
    });
  }

  // ---- Change notifications ----

  async setupWatch(): Promise<void> {
    const expiration = new Date(Date.now() + SUBSCRIPTION_MINUTES * 60_000).toISOString();
    if (this.conn.watchRef) {
      try {
        await this.fetchJson(`/subscriptions/${this.conn.watchRef}`, {
          method: 'PATCH',
          body: JSON.stringify({ expirationDateTime: expiration }),
        });
        await db.mailboxConnection.update({
          where: { id: this.conn.id },
          data: { watchExpiresAt: new Date(expiration) },
        });
        return;
      } catch {
        // fall through and create a fresh subscription
      }
    }
    const sub = await this.fetchJson<{ id: string; expirationDateTime: string }>('/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        changeType: 'created',
        notificationUrl: `${env('APP_URL')}/api/webhooks/graph`,
        resource: "/me/mailFolders('inbox')/messages",
        expirationDateTime: expiration,
        clientState: env('GRAPH_CLIENT_STATE'),
      }),
    });
    await db.mailboxConnection.update({
      where: { id: this.conn.id },
      data: { watchRef: sub.id, watchExpiresAt: new Date(sub.expirationDateTime) },
    });
    this.conn.watchRef = sub.id;
  }

  async teardown(): Promise<void> {
    if (!this.conn.watchRef) return;
    try {
      await this.fetchJson(`/subscriptions/${this.conn.watchRef}`, { method: 'DELETE' });
    } catch {
      // best effort
    }
  }

  // ---- Calendar ----

  async listUpcomingEvents(hoursAhead: number): Promise<CalendarEvent[]> {
    const now = new Date();
    const end = new Date(now.getTime() + hoursAhead * 3_600_000);
    const page = await this.fetchJson<{
      value: {
        id: string;
        subject?: string;
        start?: { dateTime?: string };
        end?: { dateTime?: string };
        attendees?: { emailAddress?: { address?: string; name?: string }; type?: string }[];
        onlineMeeting?: { joinUrl?: string };
        location?: { displayName?: string };
        body?: { content?: string };
      }[];
    }>(
      `/me/calendarView?startDateTime=${now.toISOString()}&endDateTime=${end.toISOString()}` +
        `&$top=50&$select=id,subject,start,end,attendees,onlineMeeting,location,body`,
      { headers: { Prefer: 'outlook.timezone="UTC"' } },
    );

    const events: CalendarEvent[] = [];
    for (const item of page.value) {
      const startRaw = item.start?.dateTime;
      if (!startRaw) continue;
      const meeting = extractMeetingUrl(
        item.onlineMeeting?.joinUrl,
        item.location?.displayName,
        item.body?.content,
      );
      events.push({
        id: item.id,
        title: item.subject ?? '(untitled meeting)',
        startsAt: parseGraphUtc(startRaw),
        endsAt: item.end?.dateTime ? parseGraphUtc(item.end.dateTime) : undefined,
        attendees: (item.attendees ?? [])
          .filter((a) => a.type !== 'resource' && a.emailAddress?.address)
          .map((a) => ({
            email: a.emailAddress!.address!.toLowerCase(),
            name: a.emailAddress!.name,
          })),
        meetingUrl: meeting?.url,
        platform: meeting?.platform,
      });
    }
    return events;
  }
}

class GraphNotFoundError extends Error {
  constructor(url: string) {
    super(`Graph not found: ${url.split('?')[0]}`);
  }
}

function parseGraphUtc(dateTime: string): Date {
  // Graph returns naive datetimes in the requested timezone (UTC via Prefer header)
  return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(dateTime) ? dateTime : `${dateTime}Z`);
}

function toAddress(recipient: GraphRecipient | undefined): { email: string; name?: string } {
  return {
    email: recipient?.emailAddress?.address?.toLowerCase() ?? '',
    name: recipient?.emailAddress?.name,
  };
}

function parseGraphMessage(raw: GraphMessage): NormalizedMessage {
  const headers: Record<string, string> = {};
  for (const h of raw.internetMessageHeaders ?? []) {
    const name = h.name.toLowerCase();
    if (CAPTURED_HEADERS.has(name)) headers[name] = h.value;
  }
  if (raw.replyTo?.length) {
    headers['reply-to'] = raw.replyTo[0]?.emailAddress?.address ?? '';
  }
  const content = raw.body?.content ?? '';
  return {
    id: raw.id,
    threadId: raw.conversationId ?? raw.id,
    from: toAddress(raw.from),
    to: (raw.toRecipients ?? []).map(toAddress),
    cc: (raw.ccRecipients ?? []).map(toAddress),
    subject: raw.subject ?? '',
    receivedAt: raw.receivedDateTime ? new Date(raw.receivedDateTime) : new Date(),
    bodyText: raw.body?.contentType === 'html' ? stripHtml(content) : content.trim(),
    headers,
    rawLabels: raw.categories ?? [],
  };
}
