import type { SenderProfile } from '@prisma/client';
import type { ClassificationResult, NormalizedMessage } from '../types';

const NO_REPLY_RE = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|noreply)[@.+-]/i;
const BULK_SENDER_RE = /(newsletter|updates|digest|marketing|promo|hello|news)@/i;

export function detectAutomationSignals(msg: NormalizedMessage): string[] {
  const signals: string[] = [];
  if (NO_REPLY_RE.test(msg.from.email)) signals.push('no-reply-address');
  if (msg.headers['list-unsubscribe']) signals.push('list-unsubscribe');
  if (msg.headers['list-id']) signals.push('list-id');
  if (/bulk|list|junk/i.test(msg.headers['precedence'] ?? '')) signals.push('bulk-precedence');
  if (msg.headers['auto-submitted'] && msg.headers['auto-submitted'] !== 'no') {
    signals.push('auto-submitted');
  }
  if (msg.headers['x-autoreply']) signals.push('auto-reply');
  return signals;
}

/**
 * Cheap header-based classification for automated mail. Returns null when the
 * message looks like it came from a human, in which case the LLM decides.
 * A sender the user has actually replied to is never demoted heuristically.
 */
export function heuristicClassification(
  msg: NormalizedMessage,
  sender: SenderProfile | null,
): ClassificationResult | null {
  if (sender && sender.emailsReplied > 0) return null;

  const signals = detectAutomationSignals(msg);
  const has = (s: string) => signals.includes(s);

  if (has('auto-submitted') || has('auto-reply')) {
    return automated('low_priority', 0.95);
  }
  if (has('list-unsubscribe') || has('list-id')) {
    // newsletters/promos with an unsubscribe header
    return automated('marketing', 0.9);
  }
  if (has('no-reply-address') || has('bulk-precedence')) {
    return automated('low_priority', 0.85);
  }
  if (BULK_SENDER_RE.test(msg.from.email) && (sender?.isAutomated ?? false)) {
    return automated('marketing', 0.8);
  }
  return null;
}

function automated(
  category: 'marketing' | 'low_priority',
  confidence: number,
): ClassificationResult {
  return {
    category,
    confidence,
    needsReply: false,
    relationship: 'automated',
    source: 'heuristic',
  };
}
