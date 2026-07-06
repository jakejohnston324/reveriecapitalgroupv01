import type { ClassificationFeedback, SenderProfile } from '@prisma/client';
import { CATEGORIES, CATEGORY_KEYS } from '../categories';
import { models } from '../env';
import { structuredCall } from '../llm/claude';
import type { ClassificationResult, NormalizedMessage } from '../types';
import { heuristicClassification } from './heuristics';
import { truncate } from '../providers/utils';

const RELATIONSHIPS = ['colleague', 'client_external', 'vendor', 'personal', 'automated', 'unknown'];

const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: CATEGORY_KEYS },
    confidence: { type: 'number', description: '0 to 1' },
    needs_reply: {
      type: 'boolean',
      description: 'True only if a real person is waiting on a reply from the user.',
    },
    relationship: { type: 'string', enum: RELATIONSHIPS },
    tone_hint: {
      type: 'string',
      description:
        'One short line describing how the user should sound when writing to this sender, e.g. "casual, first names, short sentences".',
    },
  },
  required: ['category', 'confidence', 'needs_reply', 'relationship'],
} as const;

interface ClassifyToolOutput {
  category: string;
  confidence: number;
  needs_reply: boolean;
  relationship: string;
  tone_hint?: string;
}

function systemPrompt(userEmail: string): string {
  const categoryList = CATEGORY_KEYS.map(
    (key) => `- ${key}: ${CATEGORIES[key].description}`,
  ).join('\n');
  return [
    `You triage the inbox of ${userEmail}. Classify the email into exactly one category:`,
    categoryList,
    '',
    'Also judge the relationship between the user and the sender (same-company colleague,',
    'external client/investor, vendor/service provider, personal contact, automated system,',
    'or unknown) and whether the email needs a written reply from the user.',
    'Prior sender history and past user corrections, when provided, are strong signals —',
    'a user correction for the same sender should almost always be followed.',
  ].join('\n');
}

export async function classifyMessage(params: {
  msg: NormalizedMessage;
  userEmail: string;
  sender: SenderProfile | null;
  feedback: ClassificationFeedback[];
}): Promise<ClassificationResult> {
  const { msg, sender, feedback } = params;

  const heuristic = heuristicClassification(msg, sender);
  if (heuristic) return heuristic;

  const senderContext = sender
    ? [
        `Sender history: ${sender.emailsReceived} received, ${sender.emailsReplied} replied to by the user.`,
        `Known relationship: ${sender.relationship}.`,
        sender.toneHint ? `Known tone: ${sender.toneHint}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    : 'Sender history: first email from this sender.';

  const feedbackContext = feedback.length
    ? 'Past user corrections for this sender/domain:\n' +
      feedback
        .map((f) => `- predicted ${f.predicted}, user moved it to ${f.corrected}`)
        .join('\n')
    : '';

  const headerBits = ['list-unsubscribe', 'precedence', 'auto-submitted']
    .filter((h) => msg.headers[h])
    .map((h) => `${h}: ${msg.headers[h]}`)
    .join('\n');

  const user = [
    senderContext,
    feedbackContext,
    '---',
    `From: ${msg.from.name ?? ''} <${msg.from.email}>`,
    `To: ${msg.to.map((a) => a.email).join(', ')}`,
    headerBits,
    `Subject: ${msg.subject}`,
    '',
    truncate(msg.bodyText, 3_500),
  ]
    .filter(Boolean)
    .join('\n');

  const model = models.classify();
  const out = await structuredCall<ClassifyToolOutput>({
    model,
    system: systemPrompt(params.userEmail),
    user,
    toolName: 'record_classification',
    schema: CLASSIFY_SCHEMA as unknown as Record<string, unknown>,
  });

  const category = (CATEGORY_KEYS as string[]).includes(out.category)
    ? (out.category as ClassificationResult['category'])
    : 'fyi';
  const relationship = RELATIONSHIPS.includes(out.relationship)
    ? (out.relationship as ClassificationResult['relationship'])
    : 'unknown';

  return {
    category,
    confidence: Math.max(0, Math.min(1, out.confidence)),
    needsReply: out.needs_reply && category === 'to_respond',
    relationship,
    toneHint: out.tone_hint,
    source: 'llm',
    modelUsed: model,
  };
}
