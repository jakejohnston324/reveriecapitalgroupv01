import { NextRequest, NextResponse } from 'next/server';
import { createMailClient, db, decryptSecret, revokeGoogleToken } from '@inboxpilot/core';
import { getSessionUser } from '@/lib/session';

/**
 * Disconnect = revoke at the provider, remove push channels, and hard-delete
 * the connection row. Cascades wipe the style profile, sender profiles,
 * events, feedback, and meetings — the "delete everything" promise.
 */
export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { id } = await ctx.params;
  const conn = await db.mailboxConnection.findUnique({ where: { id } });
  if (!conn || conn.userId !== user.id) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }

  try {
    await createMailClient(conn).teardown();
  } catch {
    // best effort
  }
  if (conn.provider === 'google' && conn.refreshTokenEnc) {
    await revokeGoogleToken(decryptSecret(conn.refreshTokenEnc));
  }
  // Microsoft has no token-revocation endpoint for apps; deleting our copy of
  // the refresh token severs access, and users can revoke via account settings.

  await db.mailboxConnection.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
