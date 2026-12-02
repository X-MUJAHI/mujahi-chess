import { NextRequest, NextResponse } from 'next/server';
import { isAdminRequest, verifyAdminMutationHeaders } from '@/lib/admin-auth';
import {
  mergeStoreSnapshot,
  type DownloadConfig,
  type LicenseKeyRecord,
  type UserProfileRecord,
} from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  if (!verifyAdminMutationHeaders(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as {
    users?: UserProfileRecord[];
    keys?: LicenseKeyRecord[];
    downloadConfig?: DownloadConfig | null;
  } | null;

  const merged = await mergeStoreSnapshot({
    users: Array.isArray(body?.users) ? body.users : [],
    keys: Array.isArray(body?.keys) ? body.keys : [],
    downloadConfig: body?.downloadConfig ?? null,
  });

  return NextResponse.json(merged, { headers: { 'Cache-Control': 'no-store' } });
}
