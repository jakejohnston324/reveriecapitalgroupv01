import { NextRequest, NextResponse } from 'next/server';
import { db, parseSettings } from '@inboxpilot/core';
import { getSessionUser } from '@/lib/session';

export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = (await req.json()) as Record<string, unknown>;
  const merged = parseSettings({ ...(user.settings as object), ...body });
  await db.user.update({ where: { id: user.id }, data: { settings: { ...merged } } });
  return NextResponse.json({ ok: true, settings: merged });
}
