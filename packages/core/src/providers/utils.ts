import type { Address } from '../types';

export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Remove quoted history from a reply body so only the text the user actually
 * wrote remains. Heuristic, tuned for Gmail and Outlook quoting styles.
 */
export function stripQuotedText(body: string): string {
  const lines = body.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    // Gmail: "On Mon, Jan 1, 2026 at 9:00 AM Alice <a@x.com> wrote:"
    if (/^On .{4,120} wrote:\s*$/.test(trimmed)) break;
    // Outlook quote header block
    if (/^-{3,}\s*Original Message\s*-{3,}/i.test(trimmed)) break;
    if (/^From:\s*.+$/i.test(trimmed) && kept.length > 0) break;
    if (/^_{10,}$/.test(trimmed)) break;
    if (trimmed.startsWith('>')) continue;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

export function parseAddress(raw: string): Address {
  const match = raw.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (match) {
    const name = match[1]?.trim();
    return { email: match[2]!.trim().toLowerCase(), name: name || undefined };
  }
  return { email: raw.trim().toLowerCase() };
}

export function parseAddressList(raw: string | undefined): Address[] {
  if (!raw) return [];
  // split on commas that are not inside quoted names
  return raw
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseAddress);
}

export function domainOf(email: string): string {
  return email.split('@')[1]?.toLowerCase() ?? '';
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[...truncated]`;
}

const MEET_RE = /https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}[^\s"'<>]*/i;
const TEAMS_RE = /https:\/\/teams\.microsoft\.com\/l\/meetup-join\/[^\s"'<>]+/i;

export function extractMeetingUrl(
  ...sources: (string | undefined | null)[]
): { url: string; platform: 'meet' | 'teams' } | null {
  for (const source of sources) {
    if (!source) continue;
    const meet = source.match(MEET_RE);
    if (meet) return { url: meet[0], platform: 'meet' };
    const teams = source.match(TEAMS_RE);
    if (teams) return { url: decodeURIComponentSafe(teams[0]), platform: 'teams' };
  }
  return null;
}

function decodeURIComponentSafe(value: string): string {
  return value;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\n/g, '<br>');
}
