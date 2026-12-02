import { NextRequest, NextResponse } from 'next/server';
import { isValidInstallId, upsertExtensionProfile } from '@/lib/store';

export const dynamic = 'force-dynamic';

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
    const body = (await req.json().catch(() => null)) as {
      installId?: unknown;
      activeKey?: unknown;
      engineProvider?: unknown;
      extensionVersion?: unknown;
      userAgent?: unknown;
      moveDelta?: unknown;
    } | null;

    const rawInstallId =
      (typeof body?.installId === 'string' ? body.installId : '') ||
      req.headers.get('x-install-id') ||
      '';
    const installId = rawInstallId.trim();

    if (!isValidInstallId(installId)) {
      return NextResponse.json(
        { allowed: false, reason: 'INVALID_INSTALL_ID', error: 'Invalid or missing installId.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const headerUa = req.headers.get('user-agent') || '';
    const result = await upsertExtensionProfile({
      installId,
      activeKey: typeof body?.activeKey === 'string' ? body.activeKey : undefined,
      engineProvider: typeof body?.engineProvider === 'string' ? body.engineProvider : undefined,
      extensionVersion:
        typeof body?.extensionVersion === 'string' ? body.extensionVersion : undefined,
      userAgent:
        typeof body?.userAgent === 'string' && body.userAgent.trim()
          ? body.userAgent
          : headerUa,
      moveDelta: typeof body?.moveDelta === 'number' ? body.moveDelta : 0,
    });

    return NextResponse.json(
      {
        allowed: result.allowed,
        reason: result.allowed ? null : 'ACCESS_DISABLED',
        checkedAt: new Date().toISOString(),
        profile: result.profile,
      },
      { status: 200, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json(
      { allowed: true, reason: null, error: 'Profile sync error.' },
      { status: 400, headers: CORS_HEADERS }
    );
  }
}
