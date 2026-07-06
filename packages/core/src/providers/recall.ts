import { env } from '../env';

function recallBase(): string {
  return `https://${env('RECALL_REGION', 'us-west-2')}.recall.ai/api/v1`;
}

async function recallFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${recallBase()}${path}`, {
    ...init,
    headers: {
      Authorization: `Token ${env('RECALL_API_KEY')}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`Recall API ${res.status} for ${path}: ${await res.text()}`);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function createRecallBot(params: {
  meetingUrl: string;
  joinAt: Date;
  botName?: string;
}): Promise<{ id: string }> {
  return recallFetch<{ id: string }>('/bot', {
    method: 'POST',
    body: JSON.stringify({
      meeting_url: params.meetingUrl,
      join_at: params.joinAt.toISOString(),
      bot_name: params.botName ?? 'InboxPilot Notetaker',
      transcription_options: { provider: 'meeting_captions' },
    }),
  });
}

interface TranscriptSegment {
  speaker?: string | null;
  words?: { text: string }[];
  text?: string;
}

/** Flatten Recall's transcript into "Speaker: utterance" lines. */
export async function getRecallTranscript(botId: string): Promise<string> {
  const segments = await recallFetch<TranscriptSegment[]>(`/bot/${botId}/transcript`);
  const lines: string[] = [];
  for (const segment of segments ?? []) {
    const text =
      segment.text ?? (segment.words ?? []).map((w) => w.text).join(' ').trim();
    if (!text) continue;
    lines.push(`${segment.speaker ?? 'Speaker'}: ${text}`);
  }
  return lines.join('\n');
}

export async function deleteRecallBot(botId: string): Promise<void> {
  // Purge recording + transcript media from Recall once we've summarized.
  await recallFetch(`/bot/${botId}/delete_media`, { method: 'POST' }).catch(() => undefined);
}
