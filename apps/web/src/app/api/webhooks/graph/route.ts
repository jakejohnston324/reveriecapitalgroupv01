import { NextRequest, NextResponse } from 'next/server';
import { db, enqueue, env, QUEUE, type MailboxSyncJob } from '@inboxpilot/core';

/**
 * Microsoft Graph change notifications. Graph validates the endpoint by
 * POSTing with ?validationToken=... and expects the token echoed as
 * text/plain; real notifications carry our clientState for verification.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const validationToken = req.nextUrl.searchParams.get('validationToken');
  if (validationToken) {
    return new NextResponse(validationToken, {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
  }

  try {
    const body = (await req.json()) as {
      value?: { subscriptionId?: string; clientState?: string }[];
    };
    const seen = new Set<string>();
    for (const notification of body.value ?? []) {
      if (notification.clientState !== env('GRAPH_CLIENT_STATE')) continue;
      const subId = notification.subscriptionId;
      if (!subId || seen.has(subId)) continue;
      seen.add(subId);
      const conn = await db.mailboxConnection.findFirst({
        where: { watchRef: subId, status: 'active' },
        select: { id: true },
      });
      if (conn) {
        await enqueue(QUEUE.mailboxSync, 'push', {
          connectionId: conn.id,
        } satisfies MailboxSyncJob);
      }
    }
  } catch (err) {
    console.error('Graph webhook error:', err);
  }
  return new NextResponse(null, { status: 202 });
}
