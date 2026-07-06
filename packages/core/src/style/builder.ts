import { models } from '../env';
import { structuredCall } from '../llm/claude';
import type { NormalizedMessage } from '../types';
import { stripQuotedText, truncate } from '../providers/utils';

export interface StyleStats {
  avgSentenceLen: number;
  avgReplyLenWords: number;
  contractionRatio: number;
  greetings: string[];
  signoffs: string[];
}

export interface StyleProfileDraft extends StyleStats {
  formalityScore: number;
  greetingPatterns: string[];
  signoffPatterns: string[];
  commonPhrases: string[];
  punctuationHabits: string[];
  stylePrompt: string;
  sampleCount: number;
}

const CONTRACTION_RE =
  /\b(i'm|i've|i'll|i'd|you're|you've|you'll|we're|we've|we'll|it's|that's|there's|isn't|aren't|wasn't|don't|doesn't|didn't|can't|won't|wouldn't|couldn't|shouldn't|haven't|hasn't|let's|what's|here's)\b/gi;
const GREETING_RE = /^(hi|hey|hello|dear|good (morning|afternoon|evening)|greetings|morning|afternoon)\b/i;
const SIGNOFF_RE =
  /^(best|best regards|kind regards|regards|thanks|thanks!|thank you|cheers|talk soon|sincerely|warmly|all the best|many thanks|thx|br)\b/i;

/** Extract only the text the user wrote, dropping quoted history. */
export function cleanSentBody(msg: NormalizedMessage): string {
  return stripQuotedText(msg.bodyText);
}

/** Deterministic style statistics computed in code, not by the model. */
export function computeStyleStats(bodies: string[]): StyleStats {
  let sentenceCount = 0;
  let sentenceWordTotal = 0;
  let wordTotal = 0;
  let contractionCount = 0;
  const greetings = new Map<string, number>();
  const signoffs = new Map<string, number>();

  for (const body of bodies) {
    const words = body.split(/\s+/).filter(Boolean);
    wordTotal += words.length;
    contractionCount += (body.match(CONTRACTION_RE) ?? []).length;

    for (const sentence of body.split(/[.!?]+\s/)) {
      const count = sentence.split(/\s+/).filter(Boolean).length;
      if (count > 0) {
        sentenceCount += 1;
        sentenceWordTotal += count;
      }
    }

    const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
    const first = lines[0];
    if (first && GREETING_RE.test(first) && first.length < 60) {
      bump(greetings, first.replace(/[,!.]+$/, ''));
    }
    for (const line of lines.slice(-3)) {
      if (SIGNOFF_RE.test(line) && line.length < 40) {
        bump(signoffs, line.replace(/[,!.]+$/, ''));
        break;
      }
    }
  }

  return {
    avgSentenceLen: sentenceCount ? round(sentenceWordTotal / sentenceCount) : 0,
    avgReplyLenWords: bodies.length ? round(wordTotal / bodies.length) : 0,
    contractionRatio: wordTotal ? round(contractionCount / (wordTotal / 100)) : 0,
    greetings: topEntries(greetings, 5),
    signoffs: topEntries(signoffs, 5),
  };
}

const STYLE_SCHEMA = {
  type: 'object',
  properties: {
    formality_score: {
      type: 'number',
      description: '0 = very casual, 1 = very formal',
    },
    common_phrases: {
      type: 'array',
      items: { type: 'string' },
      description: 'Phrases and expressions this writer characteristically uses',
    },
    punctuation_habits: {
      type: 'array',
      items: { type: 'string' },
      description: 'e.g. "uses em-dashes", "lowercase greetings", "exclamation points when thanking"',
    },
    style_prompt: {
      type: 'string',
      description:
        'A 150-250 word style guide, written as direct instructions to a ghostwriter, that would let them write emails indistinguishable from this person. Cover greeting/sign-off habits, formality, sentence rhythm, contractions, and any verbal tics.',
    },
  },
  required: ['formality_score', 'common_phrases', 'punctuation_habits', 'style_prompt'],
} as const;

interface StyleToolOutput {
  formality_score: number;
  common_phrases: string[];
  punctuation_habits: string[];
  style_prompt: string;
}

/**
 * Build the full style profile: deterministic stats from all samples plus an
 * LLM pass over a subset to capture the qualitative voice. Raw samples are
 * discarded by the caller after this returns.
 */
export async function buildStyleProfile(sentMessages: NormalizedMessage[]): Promise<StyleProfileDraft | null> {
  const bodies = sentMessages
    .map(cleanSentBody)
    .filter((b) => b.length >= 40 && b.length <= 8_000);
  if (bodies.length < 3) return null;

  const stats = computeStyleStats(bodies);

  // A representative spread (newest first arrives; sample across the range)
  const step = Math.max(1, Math.floor(bodies.length / 40));
  const samples = bodies.filter((_, i) => i % step === 0).slice(0, 40);

  const user = [
    'Here are emails written by one person. Study how they write.',
    `Measured stats: average sentence ${stats.avgSentenceLen} words; average email ${stats.avgReplyLenWords} words; ` +
      `${stats.contractionRatio} contractions per 100 words; ` +
      `common greetings: ${stats.greetings.join(' | ') || 'none detected'}; ` +
      `common sign-offs: ${stats.signoffs.join(' | ') || 'none detected'}.`,
    '',
    ...samples.map((body, i) => `--- EMAIL ${i + 1} ---\n${truncate(body, 1_200)}`),
  ].join('\n');

  const out = await structuredCall<StyleToolOutput>({
    model: models.draft(),
    system:
      'You are a writing-style analyst. You extract how a specific person writes email so that ' +
      'future drafts can be written in their exact voice. Be concrete and specific to THIS writer, ' +
      'never generic advice.',
    user,
    toolName: 'record_style_profile',
    schema: STYLE_SCHEMA as unknown as Record<string, unknown>,
    maxTokens: 2048,
  });

  return {
    ...stats,
    formalityScore: Math.max(0, Math.min(1, out.formality_score)),
    greetingPatterns: stats.greetings,
    signoffPatterns: stats.signoffs,
    commonPhrases: (out.common_phrases ?? []).slice(0, 15),
    punctuationHabits: (out.punctuation_habits ?? []).slice(0, 10),
    stylePrompt: out.style_prompt,
    sampleCount: bodies.length,
  };
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function topEntries(map: Map<string, number>, n: number): string[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k]) => k);
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
