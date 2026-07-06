import { NextResponse } from 'next/server';
import { buildMsAuthUrl, createPkcePair, db, randomToken } from '@inboxpilot/core';
import { getSessionUser } from '@/lib/session';

export async function GET(): Promise<NextResponse> {
  const user = await getSessionUser();
  const state = randomToken();
  const pkce = createPkcePair();
  await db.oAuthState.create({
    data: {
      state,
      provider: 'microsoft',
      codeVerifier: pkce.verifier,
      userId: user?.id,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    },
  });
  return NextResponse.redirect(buildMsAuthUrl(state, pkce.challenge));
}
