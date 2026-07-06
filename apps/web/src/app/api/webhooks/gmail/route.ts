import { NextRequest, NextResponse } from 'next/server';
import { db, enqueue, envOptional, QUEUE, type MailboxSyncJob } from '@inboxpilot/core';

/**
 * Gmail push notifications arrive via a Pub/Sub push subscription pointed at
 * this endpoint with ?token={GOOGLE_PUBSUB_TOKEN}. Always ack with 2xx once
 * authenticated — Pub/Sub retries anything else aggressively.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const expected = envOptional('GOOGLE_PUBSUB_TOKEN');
  if (!expected || req.nextUrl.searchParams.get('token') !== expected) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 403 });
  }

  try {
    const body = (await req.json()) as { message?: { data?: string } };
    const data = body.message?.data;
    if (data) {
      const decoded = JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as {
        emailAddress?: string;
      };
      if (decoded.emailAddress) {
        const conn = await db.mailboxConnection.findUnique({
          where: {
            provider_providerAccountEmail: {
              provider: 'google',
              providerAccountEmail: decoded.emailAddress.toLowerCase(),
            },
          },
          select: { id: true, status: true },
        });
        if (conn?.status === 'active') {
          await enqueue(QUEUE.mailboxSync, 'push', {
            connectionId: conn.id,
          } satisfies MailboxSyncJob);
        }
      }
    }
  } catch (err) {
    console.error('Gmail webhook error:', err);
  }
  return NextResponse.json({ ok: true });
}
