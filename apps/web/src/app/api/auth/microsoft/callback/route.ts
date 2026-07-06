import { NextRequest, NextResponse } from 'next/server';
import { env } from '@inboxpilot/core';
import { completeOAuth } from '@/lib/connect';
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from '@/lib/session';

export async function GET(req: NextRequest): Promise<NextResponse> {
  const code = req.nextUrl.searchParams.get('code');
  const state = req.nextUrl.searchParams.get('state');
  if (!code || !state) {
    return NextResponse.redirect(`${env('APP_URL')}/?error=oauth_denied`);
  }
  try {
    const { userId } = await completeOAuth('microsoft', code, state);
    const res = NextResponse.redirect(`${env('APP_URL')}/?connected=microsoft`);
    res.cookies.set(SESSION_COOKIE, createSessionToken(userId), sessionCookieOptions);
    return res;
  } catch (err) {
    console.error('Microsoft OAuth callback failed:', err);
    return NextResponse.redirect(`${env('APP_URL')}/?error=oauth_failed`);
  }
}
