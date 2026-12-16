'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLicenseMiddleware } = require('../src/middleware/license-auth');
const {
  validateAnalyzeBody,
  validateSoftMistakesBody,
  validateSacrificesBody,
  validateMoveLabBody,
  validateClassLabBody,
} = require('../src/middleware/validation');

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ALT_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

function createMockReq({ headers = {}, body = {}, validatedAnalysis, validatedMoveLab, validatedClassLab } = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v;
  }
  return {
    body,
    query: {},
    validatedAnalysis,
    validatedMoveLab,
    validatedClassLab,
    get(name) {
      return normalized[String(name).toLowerCase()];
    },
  };
}

function createMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headers,
    body: null,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

function makeConfig(customAuthorizer) {
  return {
    engine: {
      defaultDepth: 12,
      maxDepth: 20,
      timeoutMs: 15000,
      maxTimeoutMs: 120000,
    },
    auth: {
      requireLicenseKey: true,
      keyServerUrl: '',
      engineAuthSecret: '',
      keyVerifyTimeoutMs: 2000,
      cacheTtlMs: 300000,
      customAuthorizer,
    },
  };
}

test('Keyless free tier authorizes with installId, counts 1 move per scanId across retries, and enforces ACCESS_DISABLED', async () => {
  const freeQuota = new Map([['install_abc12345', 200]]);
  const disabledInstalls = new Set();
  const seenDedup = new Set();
  const authorizerCalls = [];

  const mw = createLicenseMiddleware(
    makeConfig(async (payload) => {
      authorizerCalls.push(payload);
      if (disabledInstalls.has(payload.installId)) {
        return {
          authorized: false,
          status: 403,
          code: 'ACCESS_DISABLED',
          error: 'Blocked by admin.',
        };
      }
      if (!payload.key && payload.installId) {
        let remain = freeQuota.get(payload.installId) ?? 200;
        if (payload.charge !== false) {
          const dedup = `${payload.installId}|${payload.scanId || payload.fen}|${payload.feature || 'analyze'}`;
          if (!seenDedup.has(dedup)) {
            seenDedup.add(dedup);
            remain = Math.max(0, remain - 1);
            freeQuota.set(payload.installId, remain);
          }
        }
        return {
          authorized: true,
          status: 200,
          tier: 'free',
          isPremium: false,
          moves_remain: remain,
          maxAllowedDepth: 15,
        };
      }
      return { authorized: false, status: 401, code: 'LICENSE_KEY_REQUIRED' };
    })
  );

  // 1. Missing both key & installId -> 401 LICENSE_KEY_REQUIRED
  {
    const req = createMockReq({ body: { fen: START_FEN } });
    const res = createMockRes();
    let nextCalled = false;
    await mw.requireEngineLicense('analyze')(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error.code, 'LICENSE_KEY_REQUIRED');
  }

  // 2. Warmup with installId only succeeds without consuming a move
  {
    const req = createMockReq({ headers: { 'X-Install-Id': 'install_abc12345' }, body: {} });
    const res = createMockRes();
    await mw.warmEngineLicense(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.quota.tier, 'free');
    assert.equal(res.body.quota.movesRemain, 200);
    assert.equal(res.body.quota.maxAllowedDepth, 15);
    assert.equal(freeQuota.get('install_abc12345'), 200);
  }

  // 3. Three retry attempts with identical scanId across different FEN/restarts only charge 1 move total
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const req = createMockReq({
      headers: {
        'X-Install-Id': 'install_abc12345',
        'X-Scan-Id': 'scan_retry_001',
      },
      body: { scanId: 'scan_retry_001', fen: START_FEN },
      validatedMoveLab: { fen: START_FEN, move: 'e2e4', depth: 15, timeoutMs: 15000 },
    });
    const res = createMockRes();
    let nextCalled = false;
    await mw.requireEngineLicense('move-lab')(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.engineAuth.tier, 'free');
    assert.equal(req.engineAuth.movesRemain, 199);
    assert.equal(res.headers['x-moves-remaining'], '199');
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(freeQuota.get('install_abc12345'), 199);

  // 4. New scanId charges next 1 move (199 -> 198), and passes validatedClassLab.fen
  {
    const req = createMockReq({
      headers: {
        'X-Install-Id': 'install_abc12345',
        'X-Scan-Id': 'scan_class_002',
      },
      body: { scanId: 'scan_class_002', fen: ALT_FEN },
      validatedClassLab: { fen: ALT_FEN, depth: 14, maxResults: 4, timeoutMs: 15000 },
    });
    const res = createMockRes();
    let nextCalled = false;
    await mw.requireEngineLicense('class-lab')(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.engineAuth.movesRemain, 198);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(freeQuota.get('install_abc12345'), 198);
    const classLabAuthorizerCall = authorizerCalls.find((c) => c.scanId === 'scan_class_002');
    assert.ok(classLabAuthorizerCall);
    assert.equal(classLabAuthorizerCall.fen, ALT_FEN);
    assert.equal(classLabAuthorizerCall.feature, 'class-lab');
  }

  // 5. Blocked installId stops immediately on force warm + subsequent requests
  disabledInstalls.add('install_abc12345');
  {
    const req = createMockReq({
      headers: { 'X-Install-Id': 'install_abc12345' },
      body: { force: true },
    });
    const res = createMockRes();
    await mw.warmEngineLicense(req, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.code, 'ACCESS_DISABLED');
  }
  {
    const req = createMockReq({
      headers: { 'X-Install-Id': 'install_abc12345', 'X-Scan-Id': 'scan_after_block' },
      validatedAnalysis: { fen: START_FEN, requestedDepths: [10] },
    });
    const res = createMockRes();
    let nextCalled = false;
    await mw.requireEngineLicense('analyze')(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.code, 'ACCESS_DISABLED');
  }
});

test('Validation middlewares accept optional scanId field across all Cloud endpoints', () => {
  const cfg = makeConfig(async () => ({ authorized: true }));

  const cases = [
    [
      validateAnalyzeBody(cfg),
      { fen: START_FEN, depth: 12, scanId: 'scan_analyze_1' },
      'validatedAnalysis',
    ],
    [
      validateSoftMistakesBody(cfg),
      { fen: START_FEN, minDropCp: 25, maxDropCp: 85, maxResults: 3, scanId: 'scan_soft_1' },
      'validatedSoftMistakes',
    ],
    [
      validateSacrificesBody(cfg),
      { fen: START_FEN, mode: 'balanced', maxResults: 4, scanId: 'scan_sac_1' },
      'validatedSacrifices',
    ],
    [
      validateMoveLabBody(cfg),
      { fen: START_FEN, move: 'e2e4', depth: 15, scanId: 'scan_movelab_1' },
      'validatedMoveLab',
    ],
    [
      validateClassLabBody(cfg),
      { fen: START_FEN, depth: 15, maxResults: 4, scanId: 'scan_classlab_1' },
      'validatedClassLab',
    ],
  ];

  for (const [middleware, body, prop] of cases) {
    const req = createMockReq({ body });
    const res = createMockRes();
    let errCaught = null;
    middleware(req, res, (err) => {
      errCaught = err || null;
    });
    assert.equal(errCaught, null, `Unexpected validation error for ${prop}`);
    assert.equal(req[prop].fen, START_FEN);
  }
});
