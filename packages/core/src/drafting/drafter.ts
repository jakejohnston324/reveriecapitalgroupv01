import type { Relationship, StyleProfile } from '@prisma/client';
import { models } from '../env';
import { textCall } from '../llm/claude';
import type { NormalizedMessage } from '../types';
import { truncate } from '../providers/utils';

const TONE_BY_RELATIONSHIP: Record<Relationship, string> = {
  colleague:
    'This is a colleague the user works with regularly. Lean toward the casual end of the user\'s range: first names, direct, minimal ceremony.',
  client_external:
    'This is an external client, investor, or business counterpart. Lean toward the formal, polished end of the user\'s range while still sounding like them.',
  vendor:
    'This is a vendor or service provider. Businesslike and efficient; polite but brief.',
  personal:
    'This is a personal contact. Warm and informal, the most relaxed version of the user\'s voice.',
  automated: 'Automated sender; a reply is rarely needed. If drafting anyway, keep it minimal.',
  unknown:
    'Relationship unknown. Default to the middle of the user\'s range: professional but approachable.',
};

export async function draftReply(params: {
  thread: NormalizedMessage[];
  latest: NormalizedMessage;
  style: StyleProfile;
  relationship: Relationship;
  toneHint: string | null;
  userEmail: string;
  userName: string | null;
}): Promise<string> {
  const { style, latest } = params;

  const system = [
    `You are ghostwriting an email reply for ${params.userName ?? params.userEmail} (${params.userEmail}).`,
    'Write EXACTLY as they write. Their style guide, derived from their own sent email:',
    '',
    style.stylePrompt,
    '',
    `Measured habits: sentences average ${style.avgSentenceLen} words; emails average ${style.avgReplyLenWords} words; ` +
      `${style.contractionRatio} contractions per 100 words. ` +
      `Typical greetings: ${style.greetingPatterns.join(' | ') || 'none'}. ` +
      `Typical sign-offs: ${style.signoffPatterns.join(' | ') || 'none'}.`,
    '',
    `Relationship context: ${TONE_BY_RELATIONSHIP[params.relationship]}`,
    params.toneHint ? `Observed tone with this specific sender: ${params.toneHint}` : '',
    '',
    'Rules:',
    '- Output ONLY the body of the reply: greeting through sign-off. No subject line, no commentary, no placeholders like [Name] — use real names from the thread.',
    '- Answer what was actually asked. If the email asks a question the user alone can answer (a decision, an opinion, availability you cannot know), keep that part brief and natural rather than inventing specifics.',
    '- Match the user\'s typical email length. Do not pad.',
    '- Never mention being an assistant or that this is a draft.',
  ]
    .filter(Boolean)
    .join('\n');

  const threadContext = params.thread
    .map((m) => {
      const who = m.from.email === params.userEmail ? `${m.from.email} (the user)` : m.from.email;
      return `[${m.receivedAt.toISOString().slice(0, 10)}] From: ${who}\nSubject: ${m.subject}\n${truncate(m.bodyText, 1_500)}`;
    })
    .join('\n\n---\n\n');

  const user = [
    'Conversation so far (oldest first):',
    '',
    threadContext,
    '',
    `Write the user's reply to the latest message from ${latest.from.name ?? latest.from.email}.`,
  ].join('\n');

  return textCall({
    model: models.draft(),
    system,
    user,
    maxTokens: 1024,
  });
}
