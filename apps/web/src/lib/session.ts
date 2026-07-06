import { cookies } from 'next/headers';
import { db, env, signPayload, verifyPayload, type User } from '@inboxpilot/core';

export const SESSION_COOKIE = 'ip_session';
const SESSION_TTL_MS = 30 * 86_400_000; // 30 days

interface SessionData {
  userId: string;
  exp: number;
}

export function createSessionToken(userId: string): string {
  return signPayload({ userId, exp: Date.now() + SESSION_TTL_MS }, env('SESSION_SECRET'));
}

export async function getSessionUser(): Promise<User | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const data = verifyPayload<SessionData>(token, env('SESSION_SECRET'));
  if (!data || data.exp < Date.now()) return null;
  return db.user.findUnique({ where: { id: data.userId } });
}

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: SESSION_TTL_MS / 1000,
};
