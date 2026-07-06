import { NextRequest, NextResponse } from 'next/server';
import { enqueue, envOptional, QUEUE, type MeetingSummarizeJob } from '@inboxpilot/core';

// Bot lifecycle states that mean the call ended and a transcript may exist.
const DONE_CODES = new Set(['done', 'call_ended', 'analysis_done']);

export async function POST(req: NextRequest): Promise<NextResponse> {
  const expected = envOptional('RECALL_WEBHOOK_SECRET');
  if (!expected || req.nextUrl.searchParams.get('token') !== expected) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 403 });
  }

  try {
    const body = (await req.json()) as {
      event?: string;
      data?: { bot_id?: string; status?: { code?: string } };
    };
    const botId = body.data?.bot_id;
    const code = body.data?.status?.code ?? '';
    const isDone = body.event === 'transcript.done' || DONE_CODES.has(code);

    if (botId && isDone) {
      await enqueue(
        QUEUE.meetingSummarize,
        'summarize',
        { recallBotId: botId } satisfies MeetingSummarizeJob,
        // the same terminal state can arrive via several events; dedupe
        { jobId: `summarize-${botId.replace(/[^a-zA-Z0-9_-]/g, '_')}` },
      );
    }
  } catch (err) {
    console.error('Recall webhook error:', err);
  }
  return NextResponse.json({ ok: true });
}
