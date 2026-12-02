import { NextRequest, NextResponse } from 'next/server';
import { isAdminRequest, verifyAdminMutationHeaders } from '@/lib/admin-auth';
import {
  deleteUserProfile,
  listUserProfiles,
  updateUserProfile,
} from '@/lib/store';

export const dynamic = 'force-dynamic';

function isActiveWithin24h(iso: string): boolean {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= 24 * 60 * 60 * 1000;
}

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  const users = await listUserProfiles();
  const stats = {
    total: users.length,
    allowed: users.filter((u) => u.allowed !== false).length,
    blocked: users.filter((u) => u.allowed === false).length,
    activeToday: users.filter((u) => isActiveWithin24h(u.lastSeenAt)).length,
  };

  return NextResponse.json({ users, stats }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PATCH(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  if (!verifyAdminMutationHeaders(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as {
    installId?: unknown;
    allowed?: unknown;
    note?: unknown;
  } | null;

  if (!body?.installId || typeof body.installId !== 'string') {
    return NextResponse.json({ error: 'installId is required.' }, { status: 400 });
  }

  const updated = await updateUserProfile(body.installId, {
    allowed: typeof body.allowed === 'boolean' ? body.allowed : undefined,
    note: typeof body.note === 'string' ? body.note : undefined,
  });

  if (!updated) {
    return NextResponse.json({ error: 'User profile not found.' }, { status: 404 });
  }

  return NextResponse.json({ user: updated });
}

export async function DELETE(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  if (!verifyAdminMutationHeaders(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const queryId = req.nextUrl.searchParams.get('installId');
  const body = (await req.json().catch(() => null)) as { installId?: string } | null;
  const targetId = queryId || body?.installId || '';

  if (!targetId) {
    return NextResponse.json({ error: 'installId is required.' }, { status: 400 });
  }

  const deleted = await deleteUserProfile(targetId);
  if (!deleted) {
    return NextResponse.json({ error: 'User profile not found.' }, { status: 404 });
  }

  return NextResponse.json({ deleted: true });
}
