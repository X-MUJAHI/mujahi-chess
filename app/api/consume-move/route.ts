import { NextRequest, NextResponse } from 'next/server';
import { consumeMoveForExtension } from '@/lib/store';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Install-Id',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { key?: unknown; installId?: unknown } | null;
    const rawKey = typeof body?.key === 'string' ? body.key : '';
    const rawInstallId =
      (typeof body?.installId === 'string' ? body.installId : '') ||
      req.headers.get('x-install-id') ||
      '';
    const result = await consumeMoveForExtension(rawKey, rawInstallId);
    return NextResponse.json(result, {
      status: result.ok ? 200 : result.accessBlocked ? 403 : 400,
      headers: CORS_HEADERS,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Invalid request payload.' },
      { status: 400, headers: CORS_HEADERS }
    );
  }
}
