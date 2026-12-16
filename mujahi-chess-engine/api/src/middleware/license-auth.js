'use strict';

const KEY_REGEX = /^M[A-Z0-9]{7}$/;
const MASTER_UNLIMITED_KEY = 'UNLIMITED';
const FEN_DEDUP_TTL_MS = 60_000;
const MAX_LICENSE_CACHE_ENTRIES = 1000;
const MAX_FEN_DEDUP_ENTRIES = 2000;

const INSTALL_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

function isValidKeyFormat(key) {
  return key === MASTER_UNLIMITED_KEY || KEY_REGEX.test(key);
}

function extractLicenseKey(req) {
  const headerKey = req.get('x-license-key');
  if (headerKey && String(headerKey).trim()) {
    return String(headerKey).trim().toUpperCase();
  }
  const authHeader = req.get('authorization');
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim().toUpperCase();
  }
  return '';
}

function extractInstallId(req) {
  const raw = req.get('x-install-id');
  if (!raw) return '';
  const clean = String(raw).trim();
  return INSTALL_ID_REGEX.test(clean) ? clean : '';
}

function extractScanId(req) {
  const headerId = req.get('x-scan-id');
  const bodyId = req.body && typeof req.body === 'object' ? req.body.scanId : '';
  const raw = headerId || bodyId || '';
  if (!raw) return '';
  const clean = String(raw).trim().slice(0, 64);
  return /^[A-Za-z0-9_.:-]+$/.test(clean) ? clean : '';
}

function sendAuthError(res, status, code, message, extra = {}) {
  return res.status(status).json({
    success: false,
    error: {
      code,
      message,
    },
    ...extra,
  });
}

function isSafeHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function callKeyServerAuthorize(authConfig, payload) {
  if (typeof authConfig.customAuthorizer === 'function') {
    return authConfig.customAuthorizer(payload);
  }

  if (
    !authConfig.keyServerUrl ||
    !isSafeHttpUrl(authConfig.keyServerUrl) ||
    !authConfig.engineAuthSecret
  ) {
    const err = new Error('Engine license verification service is not configured.');
    err.code = 'AUTH_UNAVAILABLE';
    err.statusCode = 503;
    throw err;
  }

  const targetUrl = `${authConfig.keyServerUrl}/api/internal/authorize-engine`;
  const response = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Engine-Auth-Secret': authConfig.engineAuthSecret,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(authConfig.keyVerifyTimeoutMs || 5000),
  });

  const data = await response.json().catch(() => null);
  if (response.status === 401 || response.status >= 500 || !data || typeof data !== 'object') {
    const err = new Error(data?.error || 'Unable to verify license key with authorization server.');
    err.code = 'AUTH_UNAVAILABLE';
    err.statusCode = 503;
    throw err;
  }

  return data;
}

function buildEngineAuthPayload(record, config) {
  const tier = record.tier || (record.isPremium ? 'premium' : 'temporary');
  const isPremium = Boolean(record.isPremium || tier === 'premium');
  const movesRemain =
    typeof record.movesRemain === 'number'
      ? record.movesRemain
      : typeof record.moves_remain === 'number'
        ? record.moves_remain
        : null;
  const maxAllowedDepth =
    typeof record.maxAllowedDepth === 'number'
      ? record.maxAllowedDepth
      : isPremium
        ? config.engine.maxDepth
        : 7;

  return {
    tier,
    isPremium,
    movesRemain,
    maxAllowedDepth,
    ...(record.unlimited ? { unlimited: true } : {}),
  };
}

function pruneMapIfNeeded(map, maxEntries, nowMs, isExpired) {
  if (map.size < maxEntries) return;
  for (const [k, v] of map.entries()) {
    if (isExpired(v, nowMs)) map.delete(k);
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function createLicenseMiddleware(config) {
  const licenseCache = new Map();
  const fenDedupCache = new Map();
  const inFlightWarmups = new Map();
  const blockedUsersCache = new Map();
  const userCheckTimestamps = new Map();

  function getCacheTtlMs() {
    const val = Number(config.auth?.cacheTtlMs);
    return Number.isFinite(val) && val >= 0 ? val : 300_000;
  }

  function isBlockedUser(installId, nowMs) {
    if (!installId) return false;
    const exp = blockedUsersCache.get(installId);
    if (!exp) return false;
    if (exp <= nowMs) {
      blockedUsersCache.delete(installId);
      return false;
    }
    return true;
  }

  function recordUserAccessResult(installId, result) {
    if (!installId || !result) return;
    if (!result.authorized && result.code === 'ACCESS_DISABLED') {
      blockedUsersCache.set(installId, Date.now() + 120_000);
    } else if (result.authorized) {
      blockedUsersCache.delete(installId);
    }
  }

  function cacheAuthorizedKey(key, authResult, nowMs) {
    const ttlMs = getCacheTtlMs();
    if (ttlMs <= 0) return null;

    pruneMapIfNeeded(licenseCache, MAX_LICENSE_CACHE_ENTRIES, nowMs, (entry, t) => entry.expiresAt <= t);
    const tier = authResult.tier || (authResult.isPremium ? 'premium' : 'temporary');
    const isPremium = Boolean(authResult.isPremium || tier === 'premium');
    const entry = {
      tier,
      isPremium,
      movesRemain:
        typeof authResult.moves_remain === 'number' ? authResult.moves_remain : null,
      maxAllowedDepth:
        typeof authResult.maxAllowedDepth === 'number'
          ? authResult.maxAllowedDepth
          : isPremium
            ? config.engine.maxDepth
            : 7,
      unlimited: Boolean(authResult.unlimited),
      revoked: false,
      staleAt: nowMs + Math.max(5_000, Math.floor(ttlMs / 2)),
      expiresAt: nowMs + ttlMs,
    };
    licenseCache.set(key, entry);
    return entry;
  }

  function buildDedupKey(cacheKey, fen, feature, scanId) {
    if (scanId) return `${cacheKey}|scan|${scanId}|${feature}`;
    if (fen) return `${cacheKey}|${fen}|${feature}`;
    return '';
  }

  function markFenDedup(cacheKey, fen, feature, nowMs, scanId = '') {
    const dedupKey = buildDedupKey(cacheKey, fen, feature, scanId);
    if (!dedupKey) return;
    pruneMapIfNeeded(fenDedupCache, MAX_FEN_DEDUP_ENTRIES, nowMs, (exp, t) => exp <= t);
    fenDedupCache.set(dedupKey, nowMs + FEN_DEDUP_TTL_MS);
  }

  function isFenDeduplicated(cacheKey, fen, feature, nowMs, scanId = '') {
    const dedupKey = buildDedupKey(cacheKey, fen, feature, scanId);
    if (!dedupKey) return false;
    const exp = fenDedupCache.get(dedupKey);
    return Boolean(exp && exp > nowMs);
  }

  function syncBackgroundAuthorize(cacheKey, payload) {
    Promise.resolve(callKeyServerAuthorize(config.auth, payload))
      .then((result) => {
        if (!result) return;
        recordUserAccessResult(payload.installId, result);
        const entry = licenseCache.get(cacheKey);
        if (!entry) return;
        if (!result.authorized) {
          if (result.code === 'INVALID_KEY') {
            entry.revoked = true;
          } else if (result.code === 'MOVES_EXHAUSTED') {
            entry.movesRemain = 0;
          }
          return;
        }
        const nowMs = Date.now();
        const ttlMs = getCacheTtlMs();
        entry.staleAt = nowMs + Math.max(5_000, Math.floor(ttlMs / 2));
        entry.expiresAt = nowMs + ttlMs;
        if (typeof result.moves_remain === 'number') {
          // Keep lower of local decremented count vs server count so active burst never overshoots
          entry.movesRemain =
            typeof entry.movesRemain === 'number'
              ? Math.min(entry.movesRemain, result.moves_remain)
              : result.moves_remain;
        }
      })
      .catch(() => {
        // Non-blocking background sync; transient errors will re-sync cleanly on next refresh
      });
  }

  function triggerBackgroundRefresh(key, installId = '', cacheKey = key) {
    const mapKey = installId ? `${cacheKey}|${installId}` : cacheKey;
    if (inFlightWarmups.has(mapKey)) return;
    const job = Promise.resolve(
      callKeyServerAuthorize(config.auth, {
        key,
        charge: false,
        ...(installId ? { installId } : {}),
      })
    )
      .then((result) => {
        if (!result) return;
        recordUserAccessResult(installId, result);
        const nowMs = Date.now();
        if (!result.authorized) {
          const entry = licenseCache.get(cacheKey);
          if (entry && result.code !== 'ACCESS_DISABLED') {
            if (result.code === 'INVALID_KEY') entry.revoked = true;
            if (result.code === 'MOVES_EXHAUSTED') entry.movesRemain = 0;
          }
          return;
        }
        cacheAuthorizedKey(cacheKey, result, nowMs);
      })
      .catch(() => {})
      .finally(() => {
        if (inFlightWarmups.get(mapKey) === job) {
          inFlightWarmups.delete(mapKey);
        }
      });
    inFlightWarmups.set(mapKey, job);
  }

  function attachQuota(req, res, quotaObj) {
    req.engineAuth = quotaObj;
    if (typeof quotaObj.movesRemain === 'number') {
      res.setHeader('X-Moves-Remaining', String(quotaObj.movesRemain));
    }
  }

  function requireEngineLicense(feature = 'analyze') {
    return async (req, res, next) => {
      const installId = extractInstallId(req);
      const nowMs = Date.now();
      if (isBlockedUser(installId, nowMs)) {
        return sendAuthError(
          res,
          403,
          'ACCESS_DISABLED',
          'Extension access has been disabled by the administrator.'
        );
      }

      if (!config.auth?.requireLicenseKey) {
        return next();
      }

      const key = extractLicenseKey(req);
      const scanId = extractScanId(req);

      if (!key && !installId) {
        return sendAuthError(
          res,
          401,
          'LICENSE_KEY_REQUIRED',
          'A valid Mujahi Chess license key or extension install ID is required for Cloud analysis.'
        );
      }

      if (key && !isValidKeyFormat(key)) {
        return sendAuthError(
          res,
          403,
          'INVALID_KEY',
          'License key must be an 8-character code starting with M.'
        );
      }

      // 0ms fast-path for built-in master UNLIMITED key (zero blocking delay)
      if (key === MASTER_UNLIMITED_KEY) {
        if (installId) {
          const lastCheck = userCheckTimestamps.get(installId) || 0;
          if (nowMs - lastCheck > 45_000) {
            userCheckTimestamps.set(installId, nowMs);
            syncBackgroundAuthorize(key, { key, charge: true, installId });
          }
        }
        attachQuota(req, res, {
          tier: 'premium',
          isPremium: true,
          movesRemain: null,
          maxAllowedDepth: Math.max(24, config.engine.maxDepth),
          unlimited: true,
        });
        return next();
      }

      const fen =
        feature === 'soft-mistakes'
          ? req.validatedSoftMistakes?.fen || ''
          : feature === 'sac-finder'
            ? req.validatedSacrifices?.fen || ''
            : feature === 'move-lab'
              ? req.validatedMoveLab?.fen || ''
              : feature === 'class-lab'
                ? req.validatedClassLab?.fen || ''
                : req.validatedAnalysis?.fen || '';

      const requestedDepths = req.validatedAnalysis?.requestedDepths;
      const requestedMaxDepth =
        feature === 'analyze' && Array.isArray(requestedDepths) && requestedDepths.length > 0
          ? Math.max(...requestedDepths)
          : undefined;

      const isKeylessFree = !key;
      const cacheKey = isKeylessFree ? `FREE:${installId}` : key;
      const cacheTtlMs = getCacheTtlMs();
      const cached = cacheTtlMs > 0 ? licenseCache.get(cacheKey) : null;

      // 0ms fast-path when license or free-install state is cached in RAM
      if (cached && cached.expiresAt > nowMs) {
        if (cached.revoked) {
          return sendAuthError(
            res,
            403,
            'INVALID_KEY',
            'This license key has been revoked or invalidated.'
          );
        }

        if (
          !isKeylessFree &&
          feature === 'analyze' &&
          requestedMaxDepth !== undefined &&
          requestedMaxDepth > cached.maxAllowedDepth
        ) {
          return sendAuthError(
            res,
            403,
            'DEPTH_LOCKED',
            `Temporary keys are limited to depth ${cached.maxAllowedDepth}. Use depth <= ${cached.maxAllowedDepth} or activate a Premium key.`,
            { maxAllowedDepth: cached.maxAllowedDepth }
          );
        }

        if (cached.tier === 'temporary' || cached.tier === 'free') {
          if ((cached.movesRemain ?? 0) <= 0) {
            return sendAuthError(
              res,
              403,
              'MOVES_EXHAUSTED',
              cached.tier === 'free'
                ? 'Free 200-move Cloud quota exhausted. Wait for cooldown or activate a license key.'
                : 'This temporary key has 0 moves remaining.',
              { maxAllowedDepth: cached.maxAllowedDepth }
            );
          }

          if (!isFenDeduplicated(cacheKey, fen, feature, nowMs, scanId)) {
            cached.movesRemain = Math.max(0, (cached.movesRemain ?? 0) - 1);
            markFenDedup(cacheKey, fen, feature, nowMs, scanId);
            // Persist deduction asynchronously so Stockfish starts with 0ms delay
            syncBackgroundAuthorize(cacheKey, {
              key,
              fen,
              requestedMaxDepth,
              feature,
              ...(scanId ? { scanId } : {}),
              ...(installId ? { installId } : {}),
            });
          } else if (nowMs > cached.staleAt) {
            triggerBackgroundRefresh(key, installId, cacheKey);
          }
        } else if (installId) {
          const lastCheck = userCheckTimestamps.get(installId) || 0;
          if (nowMs > cached.staleAt || nowMs - lastCheck > 45_000) {
            userCheckTimestamps.set(installId, nowMs);
            triggerBackgroundRefresh(key, installId, cacheKey);
          }
        } else if (nowMs > cached.staleAt) {
          // Stale-while-revalidate in background for Premium keys (0ms blocking delay)
          triggerBackgroundRefresh(key, installId, cacheKey);
        }

        attachQuota(req, res, buildEngineAuthPayload(cached, config));
        return next();
      }

      // Cache miss: validate against key server once and cache for subsequent moves
      try {
        const authResult = await callKeyServerAuthorize(config.auth, {
          key,
          fen,
          requestedMaxDepth,
          feature,
          ...(scanId ? { scanId } : {}),
          ...(installId ? { installId } : {}),
        });

        recordUserAccessResult(installId, authResult);

        if (!authResult.authorized) {
          const denyStatus = Number.isInteger(authResult.status) ? authResult.status : 403;
          if (authResult.code === 'MOVES_EXHAUSTED' && cacheTtlMs > 0) {
            licenseCache.set(cacheKey, {
              tier: isKeylessFree ? 'free' : 'temporary',
              isPremium: false,
              movesRemain: 0,
              maxAllowedDepth: authResult.maxAllowedDepth || (isKeylessFree ? 15 : 7),
              unlimited: false,
              revoked: false,
              staleAt: nowMs + 15_000,
              expiresAt: nowMs + 30_000,
            });
          }
          return sendAuthError(
            res,
            denyStatus,
            authResult.code || 'INVALID_KEY',
            authResult.error || 'License authorization denied.',
            typeof authResult.maxAllowedDepth === 'number'
              ? { maxAllowedDepth: authResult.maxAllowedDepth }
              : {}
          );
        }

        cacheAuthorizedKey(cacheKey, authResult, nowMs);
        markFenDedup(cacheKey, fen, feature, nowMs, scanId);
        attachQuota(req, res, buildEngineAuthPayload(authResult, config));
        return next();
      } catch (err) {
        return sendAuthError(
          res,
          503,
          'AUTH_UNAVAILABLE',
          err?.message || 'License server verification unavailable.'
        );
      }
    };
  }

  async function warmEngineLicense(req, res) {
    const installId = extractInstallId(req);
    const nowMs = Date.now();
    if (isBlockedUser(installId, nowMs)) {
      return sendAuthError(
        res,
        403,
        'ACCESS_DISABLED',
        'Extension access has been disabled by the administrator.'
      );
    }

    if (!config.auth?.requireLicenseKey) {
      return res.json({ success: true, warmed: true, required: false });
    }

    const key = extractLicenseKey(req);
    if (!key && !installId) {
      return sendAuthError(
        res,
        401,
        'LICENSE_KEY_REQUIRED',
        'A valid Mujahi Chess license key or extension install ID is required.'
      );
    }
    if (key && !isValidKeyFormat(key)) {
      return sendAuthError(
        res,
        403,
        'INVALID_KEY',
        'License key must be an 8-character code starting with M.'
      );
    }

    if (key === MASTER_UNLIMITED_KEY) {
      const quota = {
        tier: 'premium',
        isPremium: true,
        movesRemain: null,
        maxAllowedDepth: Math.max(24, config.engine.maxDepth),
        unlimited: true,
      };
      return res.json({ success: true, warmed: true, cached: true, quota });
    }

    const isKeylessFree = !key;
    const cacheKey = isKeylessFree ? `FREE:${installId}` : key;
    const force = Boolean(req.body?.force || req.query?.force === '1');
    const existing = licenseCache.get(cacheKey);
    if (!force && existing && !existing.revoked && existing.expiresAt > nowMs) {
      return res.json({
        success: true,
        warmed: true,
        cached: true,
        quota: buildEngineAuthPayload(existing, config),
      });
    }

    const mapKey = installId ? `${cacheKey}|${installId}` : cacheKey;
    let checkPromise = inFlightWarmups.get(mapKey);
    if (!checkPromise || force) {
      checkPromise = Promise.resolve(
        callKeyServerAuthorize(config.auth, {
          key,
          charge: false,
          ...(installId ? { installId } : {}),
        })
      ).finally(() => {
        if (inFlightWarmups.get(mapKey) === checkPromise) {
          inFlightWarmups.delete(mapKey);
        }
      });
      inFlightWarmups.set(mapKey, checkPromise);
    }

    try {
      const authResult = await checkPromise;
      recordUserAccessResult(installId, authResult);
      if (!authResult.authorized) {
        if (authResult.code !== 'ACCESS_DISABLED') {
          licenseCache.delete(cacheKey);
        }
        const denyStatus = Number.isInteger(authResult.status) ? authResult.status : 403;
        return sendAuthError(
          res,
          denyStatus,
          authResult.code || 'INVALID_KEY',
          authResult.error || 'License authorization denied.'
        );
      }

      cacheAuthorizedKey(cacheKey, authResult, Date.now());
      const quota = buildEngineAuthPayload(authResult, config);
      if (typeof quota.movesRemain === 'number') {
        res.setHeader('X-Moves-Remaining', String(quota.movesRemain));
      }
      return res.json({ success: true, warmed: true, cached: false, quota });
    } catch (err) {
      return sendAuthError(
        res,
        503,
        'AUTH_UNAVAILABLE',
        err?.message || 'License server verification unavailable.'
      );
    }
  }

  return {
    requireEngineLicense,
    warmEngineLicense,
  };
}

function requireEngineLicense(config, feature = 'analyze') {
  return createLicenseMiddleware(config).requireEngineLicense(feature);
}

module.exports = {
  createLicenseMiddleware,
  requireEngineLicense,
  extractLicenseKey,
};
