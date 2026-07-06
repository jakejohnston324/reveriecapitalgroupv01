import { NextResponse } from 'next/server';
import { env } from '@inboxpilot/core';
import { SESSION_COOKIE } from '@/lib/session';

export async function GET(): Promise<NextResponse> {
  const res = NextResponse.redirect(`${env('APP_URL')}/`);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
