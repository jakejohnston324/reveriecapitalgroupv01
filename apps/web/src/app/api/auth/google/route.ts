import { NextResponse } from 'next/server';
import { buildGoogleAuthUrl, db, randomToken } from '@inboxpilot/core';
import { getSessionUser } from '@/lib/session';

export async function GET(): Promise<NextResponse> {
  const user = await getSessionUser();
  const state = randomToken();
  await db.oAuthState.create({
    data: {
      state,
      provider: 'google',
      userId: user?.id,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    },
  });
  return NextResponse.redirect(buildGoogleAuthUrl(state));
}
