// --- CONSTANTS ---
const pieceToFen = { 'wp': 'P', 'wn': 'N', 'wb': 'B', 'wr': 'R', 'wq': 'Q', 'wk': 'K', 'bp': 'p', 'bn': 'n', 'bb': 'b', 'br': 'r', 'bq': 'q', 'bk': 'k' };
const colToNum = { 'a': 1, 'b': 2, 'c': 3, 'd': 4, 'e': 5, 'f': 6, 'g': 7, 'h': 8 };
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function randomIntInclusive(min, max) {
    if (max <= min) return min;
    const range = max - min + 1;
    const cryptoApi = window.crypto;
    if (cryptoApi?.getRandomValues) {
        const limit = Math.floor(0x100000000 / range) * range;
        const sample = new Uint32Array(1);
        let value;
        do { cryptoApi.getRandomValues(sample); value = sample[0]; } while (value >= limit);
        return min + (value % range);
    }
    return min + Math.floor(Math.random() * range);
}
let pendingAutoPlayDelayCancel = null;
function waitForAutoPlayDelay(ms, signal) {
    if (ms <= 0) return Promise.resolve(!signal?.aborted);
    return new Promise(resolve => {
        let timer = null;
        let settled = false;
        const finish = completed => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            if (pendingAutoPlayDelayCancel === cancel) pendingAutoPlayDelayCancel = null;
            resolve(completed);
        };
        const onAbort = () => finish(false);
        const cancel = () => finish(false);
        if (signal?.aborted) { finish(false); return; }
        pendingAutoPlayDelayCancel = cancel;
        timer = setTimeout(() => finish(true), ms);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
    });
}
function log(msg) { console.log(`[ChessEngine] ${msg}`); }

const KEY_SERVER_URL = 'https://mujahi-chess.vercel.app';
const PROFILE_SYNC_MIN_INTERVAL_MS = 60_000;
let lastProfileSyncAt = 0;
let pendingProfileMoveDelta = 0;

function getInstallId() {
    try {
        const existing = String(localStorage.getItem('ch_install_id') || '').trim();
        if (/^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
        let suffix = '';
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
        } else {
            suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
        }
        const generated = `inst_${suffix}`;
        localStorage.setItem('ch_install_id', generated);
        return generated;
    } catch (_) {
        return `inst_${Date.now().toString(36)}`;
    }
}

function isAccessBlocked() {
    return Boolean(window.chessHelper?.accessBlocked);
}

function setAccessBlocked(blocked, reason = '') {
    const next = Boolean(blocked);
    try { localStorage.setItem('ch_access_blocked', next ? 'true' : 'false'); } catch (_) {}
    if (window.chessHelper) window.chessHelper.accessBlocked = next;
    if (next) {
        if (turnCheckTimeout) { clearTimeout(turnCheckTimeout); turnCheckTimeout = null; }
        if (scheduledFrame) { cancelAnimationFrame(scheduledFrame); scheduledFrame = 0; }
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        if (pendingAutoPlayDelayCancel) pendingAutoPlayDelayCancel();
        if (activeAnalysisController) activeAnalysisController.abort();
        if (softMistakesController) softMistakesController.abort();
        if (sacFinderController) sacFinderController.abort();
        if (superModeAuxController) superModeAuxController.abort();
        softMistakesController = null;
        sacFinderController = null;
        superModeAuxController = null;
        mujahiProvider?.cancelAll();
        resetLocalEngineRuntime({ terminate: true, error: localEngineAbortError() });
        analysisGeneration++;
        activeAnalysisFen = '';
        lastProcessedFen = '';
        lastObservedFen = '';
        window.clearAllArrows?.();
        superModeClearBoardOverlay();
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                chrome.runtime.sendMessage({ type: 'STREAMER_SYNC', state: { enabled: false, visible: false } }, () => {
                    void chrome.runtime.lastError;
                });
            }
        } catch (_) {}
    }
    window.chessHelperUi?.setAccessBlocked?.(next, getInstallId(), reason);
    refreshSoftMistakesCard();
    refreshSacFinderCard();
    if (!next) {
        scheduleTurnCheck();
    }
}

function syncInstallProfile(moveDelta = 0, force = false) {
    const safeDelta = Number.isFinite(Number(moveDelta)) ? Math.max(0, Math.floor(Number(moveDelta))) : 0;
    pendingProfileMoveDelta += safeDelta;
    const now = Date.now();
    if (!force && pendingProfileMoveDelta < 5 && (now - lastProfileSyncAt) < PROFILE_SYNC_MIN_INTERVAL_MS) {
        return Promise.resolve({ ok: true, skipped: true, allowed: !isAccessBlocked() });
    }
    const installId = getInstallId();
    const deltaToSend = pendingProfileMoveDelta;
    pendingProfileMoveDelta = 0;
    lastProfileSyncAt = now;

    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        return Promise.resolve({ ok: false, allowed: !isAccessBlocked() });
    }
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({
                type: 'EXTENSION_PROFILE_SYNC',
                keyServerUrl: KEY_SERVER_URL,
                installId,
                activeKey: getActiveLicenseKey(),
                engineProvider: getEngineProvider(),
                moveDelta: deltaToSend
            }, (res) => {
                const lastErr = chrome.runtime.lastError;
                if (lastErr || !res) {
                    resolve({ ok: false, allowed: !isAccessBlocked() });
                    return;
                }
                if (res.allowed === false) {
                    setAccessBlocked(true, res.reason || res.payload?.reason || 'Access disabled by administrator.');
                } else if (res.ok && res.allowed === true && isAccessBlocked()) {
                    setAccessBlocked(false);
                }
                resolve(res);
            });
        } catch (_) {
            resolve({ ok: false, allowed: !isAccessBlocked() });
        }
    });
}

let countdownInterval = null;
let hasShownExhaustModal = false;

const fenCache = new Map();
const lichessFenCache = new Map();
const engineInFlight = new Map();
const databaseInFlight = new Map();
const engineAnalysisCache = new Map();
const superModeAuxCache = new Map();
const superModeSnapshotsByFen = new Map();
const softMistakesCache = new Map();
let softMistakesController = null;
let softMistakesCurrentFen = '';
let softMistakesSelectedMove = '';
let softMistakesLastState = { fen: '', status: 'Click Find when you want mild mistakes', candidates: [], sourceLabel: '' };
const sacFinderCache = new Map();
let sacFinderController = null;
let sacFinderCurrentFen = '';
let sacFinderSelectedMove = '';
let sacFinderLastState = { fen: '', status: 'Click Find to scan sacrifice moves', candidates: [], sourceLabel: '' };
const moveLabCache = new Map();
let moveLabController = null;
let moveLabCurrentFen = '';
let moveLabLastState = { fen: '', status: 'Enter a move (e.g. Nf3, exd5, O-O, g1f3)', result: null, sourceLabel: '' };
const classLabCache = new Map();
let classLabController = null;
let classLabCurrentFen = '';
let classLabSelectedMove = '';
let classLabLastState = { fen: '', status: 'Click Scan to find !! / ! / 🎭 moves (BETA)', candidates: [], sourceLabel: '', effectiveDepth: null };
function setBoundedCache(cache, key, value, limit = 300) { cache.delete(key); cache.set(key, value); if (cache.size > limit) cache.delete(cache.keys().next().value); }

// --- LOCAL STOCKFISH 19 WASM BRIDGE ---
// The content script runs on chess.com, so it cannot create a Worker from a
// chrome-extension:// URL directly. A small web-accessible extension iframe
// hosts the Worker on the extension origin and relays UCI messages securely.
const LOCAL_ENGINE_CHANNEL = 'chess-helper-local-stockfish-v1';
const LOCAL_ENGINE_HOST_PATH = 'engine/host.html';
const LOCAL_ENGINE_WORKER_PATH = 'engine/stockfish-19-lite-single.js';
let localEngineFrame = null;
let localEngineFrameOrigin = '';
let localEnginePort = null;
let localEngineHostPromise = null;
let localEngineHostResolve = null;
let localEngineHostReject = null;
let localEngineHostTimer = null;
let localEnginePortTimer = null;
let localEngineHostReady = false;
let localEngineUciPromise = null;
let localEngineFailure = null;
let localEngineSuppressModal = false;
let hasShownLocalEngineError = false;
let localEngineActiveSearch = null;
let localEngineSearchQueue = [];
const localEngineLineListeners = new Set();
const localWasmSearches = new Map();

const MUJAHI_DEFAULT_API_URL = 'https://mujahi-chess.onrender.com';
let mujahiProvider = null;
let hasShownMujahiError = false;

function normalizeEngineProvider(provider) {
    if (provider === 'wasm') return 'wasm';
    if (provider === 'mujahi') return 'mujahi';
    return 'api';
}
function getEngineProvider() {
    const provider = window.chessHelper?.engineProvider || localStorage.getItem('ch_engine_provider') || 'api';
    return normalizeEngineProvider(provider);
}
function getMujahiBaseUrl() {
    let baseUrl = MUJAHI_DEFAULT_API_URL;
    try {
        const custom = localStorage.getItem('ch_mujahi_api_url');
        if (custom && /^https?:\/\//i.test(custom.trim())) baseUrl = custom.trim().replace(/\/+$/, '');
    } catch (_) {}
    return baseUrl;
}
const LOCAL_HASH_ALLOWED = [16, 32, 64, 128, 256];
const STOCKFISH_MAX_ROOT_DEPTH = 245;
let localEngineAppliedHashMb = null;
let localEngineNeedsNewGame = false;

function getMaxPotentialConfig() {
    const mp = window.chessHelper?.maxPotential;
    let enabled = false;
    let hashMb = 32;
    try {
        enabled = mp ? Boolean(mp.enabled) : localStorage.getItem('ch_max_potential_enabled') === 'true';
        const rawHash = mp ? Number.parseInt(mp.hashMb, 10) : Number.parseInt(localStorage.getItem('ch_local_hash_mb') || '32', 10);
        hashMb = LOCAL_HASH_ALLOWED.includes(rawHash) ? rawHash : 32;
    } catch (_) {
        enabled = Boolean(mp?.enabled);
        const rawHash = Number.parseInt(mp?.hashMb, 10);
        hashMb = LOCAL_HASH_ALLOWED.includes(rawHash) ? rawHash : 32;
    }
    return { enabled, hashMb };
}
function getMaxAllowedLocalDepth() {
    return getMaxPotentialConfig().enabled ? STOCKFISH_MAX_ROOT_DEPTH : 20;
}
function getCloudRequestTimeoutMs(standardMs) {
    return getMaxPotentialConfig().enabled ? 180000 : standardMs;
}
function onMaxPotentialConfigChanged() {
    const { enabled, hashMb } = getMaxPotentialConfig();
    if (mujahiProvider) mujahiProvider.timeoutMs = enabled ? 180000 : 45000;
    fenCache.clear();
    engineInFlight.clear();
    moveLabCache.clear();
    classLabCache.clear();
    if (localEngineHostReady && (localEnginePort || localEngineFrame?.contentWindow) && !localEngineActiveSearch && localEngineAppliedHashMb !== hashMb) {
        try {
            localEnginePost({ type: 'command', command: `setoption name Hash value ${hashMb}` });
            localEnginePost({ type: 'command', command: 'isready' });
            localEngineAppliedHashMb = hashMb;
        } catch (_) {}
    }
    if (activeAnalysisController) activeAnalysisController.abort();
    activeAnalysisController = new AbortController();
    analysisGeneration++;
    activeAnalysisFen = '';
    lastProcessedFen = '';
    setTimeout(() => scheduleTurnCheck(), 0);
}
function getMujahiProvider() {
    const baseUrl = getMujahiBaseUrl();
    const desiredTimeoutMs = getCloudRequestTimeoutMs(45000);
    if (mujahiProvider && mujahiProvider.baseUrl !== baseUrl) {
        mujahiProvider.cancelAll();
        mujahiProvider = null;
    }
    if (!mujahiProvider && window.MujahiExtensionAdapter?.MujahiExtensionProvider) {
        mujahiProvider = new window.MujahiExtensionAdapter.MujahiExtensionProvider({
            baseUrl,
            debounceMs: 25,
            useSseStream: true,
            timeoutMs: desiredTimeoutMs
        });
        if (getCloudConfig().enabled) mujahiProvider.warmLicenseKey?.();
    } else if (mujahiProvider) {
        mujahiProvider.timeoutMs = desiredTimeoutMs;
    }
    return mujahiProvider;
}
const CLOUD_FEATURE_KEYS = ['arrows', 'softMistakes', 'sacFinder', 'moveLab', 'classLab'];
function getCloudConfig() {
    const ch = window.chessHelper?.cloud;
    let enabled = false;
    const features = {};
    try {
        enabled = ch ? Boolean(ch.enabled) : localStorage.getItem('ch_cloud_enabled') === 'true';
        for (const k of CLOUD_FEATURE_KEYS) {
            features[k] = ch?.features ? Boolean(ch.features[k]) : localStorage.getItem(`ch_cloud_${k}`) === 'true';
        }
    } catch (_) {
        enabled = Boolean(ch?.enabled);
        for (const k of CLOUD_FEATURE_KEYS) features[k] = Boolean(ch?.features?.[k]);
    }
    return { enabled, features };
}
function shouldUseCloudFor(feature) {
    const cloud = getCloudConfig();
    if (!cloud.enabled) return false;
    return Boolean(cloud.features?.[feature]);
}
function createCloudScanId(prefix = 'scan') {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}_${rand}`;
}
function isImmediateCloudFallbackError(err) {
    if (!err) return false;
    const code = String(err.code || '');
    const status = Number(err.status) || 0;
    if (status === 404 || code === 'NOT_FOUND' || code === 'UNSUPPORTED_PARAMETER') return true;
    if (code === 'LICENSE_KEY_REQUIRED' && !getActiveLicenseKey()) return true;
    return false;
}
function isTerminalCloudError(err) {
    if (!err) return false;
    if (err.name === 'AbortError') return true;
    if (isImmediateCloudFallbackError(err)) return false;
    const code = String(err.code || '');
    const status = Number(err.status) || 0;
    if (['ACCESS_DISABLED', 'INVALID_FEN', 'MOVES_EXHAUSTED', 'LICENSE_KEY_REQUIRED', 'INVALID_KEY', 'DEPTH_LOCKED', 'INVALID_MOVE', 'INVALID_DEPTH', 'INVALID_RANGE', 'INVALID_COUNT', 'CORS_FORBIDDEN'].includes(code)) {
        return true;
    }
    return status === 400 || status === 401 || status === 403;
}
function sleepWithAbort(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(localEngineAbortError()); return; }
        let timer = null;
        const onAbort = () => {
            if (timer !== null) clearTimeout(timer);
            reject(localEngineAbortError());
        };
        timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
async function runCloudWithRetry(feature, fn, { maxAttempts = 3, signal = null, onAttempt = null } = {}) {
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (signal?.aborted) throw localEngineAbortError();
        if (typeof onAttempt === 'function') onAttempt(attempt, maxAttempts, lastErr);
        try {
            const result = await fn(attempt);
            hasShownMujahiError = false;
            return result;
        } catch (err) {
            if (signal?.aborted || err?.name === 'AbortError') throw err;
            lastErr = err;
            if (isTerminalCloudError(err) || isImmediateCloudFallbackError(err) || attempt >= maxAttempts) {
                throw err;
            }
            const backoffMs = attempt === 1 ? 650 : 1250;
            log(`MUJAHI Cloud ${feature} attempt ${attempt}/${maxAttempts} failed (${err?.message || 'transient'}); retrying in ${backoffMs}ms`);
            await sleepWithAbort(backoffMs, signal);
        }
    }
    throw lastErr || new Error('MUJAHI Cloud request failed.');
}
function getAllowedCloudDepthCap() {
    if (hasPremiumAccess()) return 20;
    if (getActiveLicenseKey()) return 7;
    return 15;
}
function warmMujahiKey(licenseKey = null, force = false) {
    try {
        const cloud = getCloudConfig();
        if (!cloud.enabled && !force) return;
        const adapter = getMujahiProvider();
        adapter?.warmLicenseKey?.(licenseKey || getActiveLicenseKey(), { force });
    } catch (_) {}
}
function getActiveLicenseKey() {
    try {
        return String(localStorage.getItem('ch_active_key') || '').trim().toUpperCase();
    } catch (_) {
        return '';
    }
}
function hasPremiumAccess() {
    try {
        if (localStorage.getItem('ch_is_premium') === 'true') return true;
        if (getActiveLicenseKey() === 'UNLIMITED') {
            localStorage.setItem('ch_is_premium', 'true');
            return true;
        }
    } catch (_) {}
    return false;
}
function syncQuotaFromMujahi(quota) {
    if (!quota || typeof quota !== 'object') return;
    try {
        if (quota.isPremium || quota.unlimited || getActiveLicenseKey() === 'UNLIMITED') {
            localStorage.setItem('ch_is_premium', 'true');
        } else if (quota.tier === 'free') {
            localStorage.setItem('ch_is_premium', 'false');
            if (typeof quota.movesRemain === 'number' && Number.isFinite(quota.movesRemain)) {
                const remain = Math.max(0, Math.min(200, Math.floor(quota.movesRemain)));
                const used = 200 - remain;
                localStorage.setItem('ch_move_count', String(used));
                if (used >= 200 && !(parseInt(localStorage.getItem('ch_cooldown_start') || '0', 10) > 0)) {
                    localStorage.setItem('ch_cooldown_start', String(Date.now()));
                }
            }
        } else {
            localStorage.setItem('ch_is_premium', 'false');
            if (typeof quota.movesRemain === 'number' && Number.isFinite(quota.movesRemain)) {
                localStorage.setItem('ch_bonus_moves', String(Math.max(0, Math.floor(quota.movesRemain))));
            }
        }
        updateMoveUI();
    } catch (_) {}
}
function recordCloudToolMoveUsage(quota = null) {
    if (quota && typeof quota === 'object' && (quota.isPremium || quota.unlimited || typeof quota.movesRemain === 'number')) {
        syncQuotaFromMujahi(quota);
        return;
    }
    if (hasPremiumAccess() || isAccessBlocked()) return;
    try {
        const activeKey = getActiveLicenseKey();
        if (activeKey) {
            const bonus = parseInt(localStorage.getItem('ch_bonus_moves') || '0', 10);
            if (bonus > 0) {
                localStorage.setItem('ch_bonus_moves', String(bonus - 1));
                updateMoveUI();
                return;
            }
        }
        const count = parseInt(localStorage.getItem('ch_move_count') || '0', 10);
        if (count < 200) {
            const nextCount = count + 1;
            localStorage.setItem('ch_move_count', String(nextCount));
            if (nextCount >= 200) localStorage.setItem('ch_cooldown_start', String(Date.now()));
            updateMoveUI();
        }
        syncInstallProfile(1, false);
    } catch (_) {}
}
function testMujahiHealth() {
    const baseUrl = getMujahiBaseUrl();
    return new Promise((resolve) => {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            resolve({ ok: false, status: 0, error: 'Chrome extension runtime bridge unavailable. Reload page.' });
            return;
        }
        chrome.runtime.sendMessage({ type: 'MUJAHI_HEALTH', baseUrl }, (res) => {
            const lastErr = chrome.runtime.lastError;
            if (lastErr) {
                resolve({ ok: false, status: 0, error: lastErr.message });
                return;
            }
            resolve(res || { ok: false, status: 0, error: 'No response from MV3 background worker.' });
        });
    });
}
function testMujahiCloudCapabilities() {
    const baseUrl = getMujahiBaseUrl();
    return new Promise((resolve) => {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            resolve({ ok: false, status: 0, error: 'Chrome extension runtime bridge unavailable. Reload page.' });
            return;
        }
        chrome.runtime.sendMessage({ type: 'MUJAHI_CLOUD_CAPABILITIES', baseUrl }, (res) => {
            const lastErr = chrome.runtime.lastError;
            if (lastErr) {
                resolve({ ok: false, status: 0, error: lastErr.message });
                return;
            }
            resolve(res || { ok: false, status: 0, error: 'No response from MV3 background worker.' });
        });
    });
}
function onCloudConfigChanged() {
    fenCache.clear();
    engineInFlight.clear();
    softMistakesCache.clear();
    sacFinderCache.clear();
    moveLabCache.clear();
    classLabCache.clear();
    const cloud = getCloudConfig();
    if (cloud.enabled) {
        hasShownMujahiError = false;
        warmMujahiKey(null, true);
    } else {
        mujahiProvider?.cancelAll();
        if (softMistakesController) { softMistakesController.abort(); softMistakesController = null; }
        if (sacFinderController) { sacFinderController.abort(); sacFinderController = null; }
        if (moveLabController) { moveLabController.abort(); moveLabController = null; }
        if (classLabController) { classLabController.abort(); classLabController = null; }
    }
    if (activeAnalysisController) activeAnalysisController.abort();
    activeAnalysisController = new AbortController();
    analysisGeneration++;
    activeAnalysisFen = '';
    lastProcessedFen = '';
    setTimeout(() => scheduleTurnCheck(), 0);
}
function handleMujahiError(error) {
    const code = error?.code || '';
    const status = Number(error?.status) || 0;
    const message = error?.message || 'MUJAHI analysis request failed.';
    if (error?.name === 'AbortError') return null;

    // Transient mid-drag DOM animation positions should simply retry on next cycle without a modal
    if (code === 'INVALID_FEN') {
        log(`MUJAHI skipped transient board state: ${message}`);
        return null;
    }

    if (code === 'ACCESS_DISABLED') {
        setAccessBlocked(true, message);
        if (!hasShownMujahiError && window.showCustomModal) {
            hasShownMujahiError = true;
            window.showCustomModal(
                'Access Disabled',
                `${message}\n\nInstall ID: ${getInstallId()}`
            );
        }
        return false;
    }

    log(`MUJAHI error (${code || status || 'network'}): ${message}`);
    const isAuthError = ['LICENSE_KEY_REQUIRED', 'INVALID_KEY', 'MOVES_EXHAUSTED', 'DEPTH_LOCKED'].includes(code);
    const isCors = code === 'CORS_FORBIDDEN' || (status === 403 && !isAuthError);
    const isTerminalClient = isCors || isAuthError || status === 400 || status === 401 || status === 404 || code === 'INVALID_DEPTH';

    if ((code === 'INVALID_KEY' || code === 'MOVES_EXHAUSTED') && getActiveLicenseKey() !== 'UNLIMITED') {
        try {
            localStorage.removeItem('ch_active_key');
            localStorage.setItem('ch_is_premium', 'false');
            if (code === 'MOVES_EXHAUSTED') localStorage.setItem('ch_bonus_moves', '0');
            updateMoveUI();
        } catch (_) {}
    }

    if (!hasShownMujahiError && window.showCustomModal) {
        hasShownMujahiError = true;
        const extId = error?.extensionId || (typeof chrome !== 'undefined' ? chrome.runtime?.id : '') || '<extension-id>';
        if (isCors) {
            window.showCustomModal(
                'MUJAHI API Blocked by CORS (403)',
                `Your Render backend rejected requests from extension origin chrome-extension://${extId}.\n\nQuick fix: in Render Dashboard -> Environment -> add chrome-extension://${extId} to CORS_ALLOWED_ORIGINS (or redeploy the updated backend with CORS_ALLOW_EXTENSIONS=true).`
            );
        } else if (isAuthError) {
            const title =
                code === 'DEPTH_LOCKED'
                    ? 'Depth Locked on Temporary Key'
                    : code === 'MOVES_EXHAUSTED'
                        ? 'Key Moves Exhausted'
                        : 'License Key Required';
            const body =
                code === 'DEPTH_LOCKED'
                    ? `${message}\n\nLower arrow depths to <= 7 or activate a Premium key in Get Moves.`
                    : `${message}\n\nEnter a valid M-key in Get Moves to continue using MUJAHI Cloud Stockfish 19.`;
            window.showCustomModal(title, body, 'Get Moves', () => {
                window.chessHelperUi?.openGetMoves?.();
            });
        } else {
            window.showCustomModal(
                'MUJAHI API Error',
                `${message} (If Render Free tier just woke up, wait 30s and click the Refresh icon, or switch provider in Settings.)`
            );
        }
    }

    return isTerminalClient ? false : null;
}
function getLocalEngineOrigin() {
    if (localEngineFrameOrigin) return localEngineFrameOrigin;
    if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) throw new Error('Chrome extension runtime is unavailable.');
    return new URL(chrome.runtime.getURL('/')).origin;
}
function getAllowedLocalEngineOrigins() {
    const origins = new Set();
    if (typeof chrome !== 'undefined') {
        if (chrome.runtime?.id) origins.add(`chrome-extension://${chrome.runtime.id}`);
        if (chrome.runtime?.getURL) {
            try { origins.add(new URL(chrome.runtime.getURL('/')).origin); } catch (_) {}
            try { origins.add(new URL(chrome.runtime.getURL(LOCAL_ENGINE_HOST_PATH)).origin); } catch (_) {}
        }
    }
    return origins;
}
function localEnginePost(message) {
    const payload = { channel: LOCAL_ENGINE_CHANNEL, ...message };
    if (localEnginePort) {
        localEnginePort.postMessage(payload);
        return;
    }
    if (!localEngineFrame?.contentWindow) throw new Error('Local Stockfish host is not available.');
    localEngineFrame.contentWindow.postMessage(payload, getLocalEngineOrigin());
}
function localEngineAbortError() {
    const error = new Error('Local engine analysis was cancelled.');
    error.name = 'AbortError';
    return error;
}
function waitForLocalEngineLine(predicate, timeoutMs = 20000) {
    const effectiveTimeout = getMaxPotentialConfig().enabled && timeoutMs > 0 ? 0 : timeoutMs;
    return new Promise((resolve, reject) => {
        let timer = null;
        const listener = (line, error) => {
            if (error) { cleanup(); reject(error); return; }
            if (predicate(line)) { cleanup(); resolve(line); }
        };
        const cleanup = () => {
            localEngineLineListeners.delete(listener);
            if (timer) clearTimeout(timer);
        };
        localEngineLineListeners.add(listener);
        if (effectiveTimeout > 0) {
            timer = setTimeout(() => { cleanup(); reject(new Error('Timed out waiting for Stockfish UCI response.')); }, effectiveTimeout);
        }
    });
}
function rejectLocalEngineLineWaiters(error) {
    for (const listener of [...localEngineLineListeners]) listener('', error);
}
function failLocalEngine(error) {
    const incoming = error instanceof Error ? error : new Error(String(error || 'Unknown local engine error'));
    const isGenericNotRunning = /Stockfish worker is not running/i.test(incoming.message);
    if (!incoming.recoverableDisconnect && (!localEngineFailure || !isGenericNotRunning)) {
        localEngineFailure = incoming;
    }
    if (localEngineHostTimer) { clearTimeout(localEngineHostTimer); localEngineHostTimer = null; }
    if (localEnginePortTimer) { clearTimeout(localEnginePortTimer); localEnginePortTimer = null; }
    if (localEngineHostReject) {
        const reject = localEngineHostReject;
        localEngineHostResolve = localEngineHostReject = null;
        reject(incoming);
    }
    rejectLocalEngineLineWaiters(incoming);
    if (localEngineActiveSearch) finishLocalWasmSearch(localEngineActiveSearch, null, incoming);
    log(`Local Stockfish error: ${incoming.message}`);
    if (!incoming.recoverableDisconnect && getEngineProvider() === 'wasm' && !localEngineSuppressModal && !hasShownLocalEngineError && window.showCustomModal) {
        hasShownLocalEngineError = true;
        window.showCustomModal('Local Stockfish unavailable', `${incoming.message} Check the two Stockfish 19 Lite files in the extension/engine folder, or switch back to Hosted API in Settings.`);
    }
}
let localEngineKeepaliveTimer = null;
function updateLocalEngineKeepalive() {
    const active = Boolean(localEngineActiveSearch || localEngineSearchQueue.length);
    if (active && localEnginePort && !localEngineKeepaliveTimer) {
        localEngineKeepaliveTimer = setInterval(() => {
            if (!localEnginePort || (!localEngineActiveSearch && !localEngineSearchQueue.length)) {
                updateLocalEngineKeepalive();
                return;
            }
            try { localEnginePost({ type: 'ping' }); } catch (_) {}
        }, 15000);
    } else if ((!active || !localEnginePort) && localEngineKeepaliveTimer) {
        clearInterval(localEngineKeepaliveTimer);
        localEngineKeepaliveTimer = null;
    }
}
function isRecoverableLocalWasmError(err) {
    if (!err || err.name === 'AbortError') return false;
    if (err.recoverableDisconnect) return true;
    const msg = String(err.message || '');
    if (/context invalidated|not valid WebAssembly|placeholder/i.test(msg)) return false;
    return /disconnected|port closed|worker is not running|not available|timed out waiting/i.test(msg);
}
async function runLocalWasmTaskWithRecovery(taskFn, signal = null) {
    if (signal?.aborted) throw localEngineAbortError();
    if (localEngineFailure && !/context invalidated|not valid WebAssembly|placeholder/i.test(localEngineFailure.message || '')) {
        resetLocalEngineRuntime({ terminate: false, error: localEngineAbortError() });
    }
    const prevSuppress = localEngineSuppressModal;
    localEngineSuppressModal = true;
    try {
        return await taskFn();
    } catch (err) {
        if (signal?.aborted || !isRecoverableLocalWasmError(err)) throw err;
        log(`Recovering local WASM via extension iframe after disconnect: ${err.message}`);
        resetLocalEngineRuntime({ terminate: false, error: localEngineAbortError() });
        await ensureLocalEngineHost({ preferIframe: true });
        if (signal?.aborted) throw localEngineAbortError();
        return await taskFn();
    } finally {
        localEngineSuppressModal = prevSuppress;
    }
}
function startIframeLocalEngineHost() {
    if (localEnginePortTimer) {
        clearTimeout(localEnginePortTimer);
        localEnginePortTimer = null;
    }
    if (localEnginePort) {
        try { localEnginePort.disconnect(); } catch (_) {}
        localEnginePort = null;
    }
    updateLocalEngineKeepalive();
    if (localEngineFrame) {
        localEngineFrame.remove();
        localEngineFrame = null;
    }
    localEngineFrameOrigin = '';
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed!important;width:1px!important;height:1px!important;left:-10000px!important;top:-10000px!important;border:0!important;opacity:0!important;pointer-events:none!important;';
    frame.src = chrome.runtime.getURL(LOCAL_ENGINE_HOST_PATH);
    localEngineFrame = frame;
    if (localEngineHostTimer) clearTimeout(localEngineHostTimer);
    if (!getMaxPotentialConfig().enabled) {
        localEngineHostTimer = setTimeout(() => failLocalEngine(new Error(`Could not load ${LOCAL_ENGINE_HOST_PATH}. Check that the engine host files are present in the extension package.`)), 20000);
    }
    (document.documentElement || document.body).appendChild(frame);
}
function processLocalEngineHostPayload(data) {
    if (!data || data.channel !== LOCAL_ENGINE_CHANNEL) return;
    if (data.type === 'pong') return;
    if (data.type === 'ready') {
        localEngineHostReady = true;
        localEngineFailure = null;
        if (localEnginePortTimer) { clearTimeout(localEnginePortTimer); localEnginePortTimer = null; }
        if (localEngineHostTimer) { clearTimeout(localEngineHostTimer); localEngineHostTimer = null; }
        if (localEngineHostResolve) {
            const resolve = localEngineHostResolve;
            localEngineHostResolve = localEngineHostReject = null;
            resolve(true);
        }
        return;
    }
    if (data.type === 'error') {
        if (data.fallbackIframe && localEnginePort && !localEngineHostReady) {
            startIframeLocalEngineHost();
            return;
        }
        failLocalEngine(new Error(data.message || 'Stockfish Web Worker failed to start.'));
        return;
    }
    if (data.type === 'line') {
        const line = String(data.line || '').trim();
        if (!line) return;
        for (const listener of [...localEngineLineListeners]) listener(line, null);
        if (localEngineActiveSearch) handleLocalWasmLine(localEngineActiveSearch, line);
    }
}
function handleLocalEngineHostMessage(event) {
    if (!localEngineFrame || event.source !== localEngineFrame.contentWindow) return;
    const allowedOrigins = getAllowedLocalEngineOrigins();
    if (!allowedOrigins.has(event.origin)) return;
    localEngineFrameOrigin = event.origin;
    processLocalEngineHostPayload(event.data);
}
window.addEventListener('message', handleLocalEngineHostMessage);

function ensureLocalEngineHost({ preferIframe = false } = {}) {
    if (localEngineFailure) return Promise.reject(localEngineFailure);
    if (localEngineHostReady && ((!preferIframe && localEnginePort) || localEngineFrame?.isConnected)) return Promise.resolve(true);
    if (localEngineHostPromise) return localEngineHostPromise;
    if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return Promise.reject(new Error('This browser does not expose the extension runtime required by local WASM mode.'));

    localEngineHostPromise = new Promise((resolve, reject) => {
        localEngineHostResolve = resolve;
        localEngineHostReject = reject;
        localEngineHostTimer = setTimeout(() => failLocalEngine(new Error(`Could not load ${LOCAL_ENGINE_HOST_PATH}. Check that the engine host files are present in the extension package.`)), 20000);

        if (!preferIframe && typeof chrome.runtime?.connect === 'function') {
            try {
                const port = chrome.runtime.connect({ name: 'local-stockfish-client' });
                localEnginePort = port;
                updateLocalEngineKeepalive();
                if (localEnginePortTimer) clearTimeout(localEnginePortTimer);
                // If an offscreen document was suspended by mobile/idle policies and doesn't answer within 2.5s,
                // fall back immediately to the inline extension iframe instead of hanging for 20s.
                localEnginePortTimer = setTimeout(() => {
                    localEnginePortTimer = null;
                    if (!localEngineHostReady && localEnginePort === port && !localEngineFrame) {
                        log('Offscreen Stockfish host timed out; falling back to extension iframe');
                        startIframeLocalEngineHost();
                    }
                }, 2500);
                port.onMessage.addListener((msg) => {
                    if (localEnginePort !== port) return;
                    processLocalEngineHostPayload(msg);
                });
                port.onDisconnect.addListener(() => {
                    if (localEnginePort !== port) return;
                    localEnginePort = null;
                    updateLocalEngineKeepalive();
                    if (localEnginePortTimer) { clearTimeout(localEnginePortTimer); localEnginePortTimer = null; }
                    const errMsg = chrome.runtime.lastError?.message || '';
                    if (/context invalidated/i.test(errMsg)) {
                        failLocalEngine(new Error('Extension was reloaded — refresh this Chess.com tab once.'));
                        return;
                    }
                    if (!localEngineHostReady && !localEngineFrame) {
                        startIframeLocalEngineHost();
                        return;
                    }
                    if (localEngineHostReady) {
                        localEngineHostReady = false;
                        localEngineHostPromise = null;
                        localEngineUciPromise = null;
                        const discErr = new Error(errMsg || 'Stockfish background port disconnected.');
                        discErr.recoverableDisconnect = true;
                        failLocalEngine(discErr);
                    }
                });
                return;
            } catch (_) {
                localEnginePort = null;
                updateLocalEngineKeepalive();
            }
        }

        startIframeLocalEngineHost();
    }).catch(error => {
        localEngineHostPromise = null;
        throw error;
    });
    return localEngineHostPromise;
}
async function initializeLocalEngine() {
    await ensureLocalEngineHost();
    if (localEngineUciPromise) return localEngineUciPromise;
    localEngineUciPromise = (async () => {
        const { hashMb } = getMaxPotentialConfig();
        const uciOk = waitForLocalEngineLine(line => line === 'uciok');
        localEnginePost({ type: 'command', command: 'uci' });
        await uciOk;
        localEnginePost({ type: 'command', command: `setoption name Hash value ${hashMb}` });
        localEnginePost({ type: 'command', command: 'setoption name Skill Level value 20' });
        localEnginePost({ type: 'command', command: 'setoption name UCI_LimitStrength value false' });
        localEngineAppliedHashMb = hashMb;
        const readyOk = waitForLocalEngineLine(line => line === 'readyok');
        localEnginePost({ type: 'command', command: 'isready' });
        await readyOk;
        return true;
    })().catch(error => {
        localEngineUciPromise = null;
        throw error;
    });
    return localEngineUciPromise;
}
function parseLocalUciInfo(fen, line) {
    const depthMatch = line.match(/(?:^|\s)depth\s+(\d+)/);
    const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)(?:\s+(lowerbound|upperbound))?/);
    const pvMatch = line.match(/\bpv\s+(.+)$/);
    if (!depthMatch || !pvMatch) return null;
    const depth = Number(depthMatch[1]);
    const multipvMatch = line.match(/\bmultipv\s+(\d+)/);
    const multipv = multipvMatch ? Number(multipvMatch[1]) : 1;
    const seldepthMatch = line.match(/\bseldepth\s+(\d+)/);
    const nodesMatch = line.match(/\bnodes\s+(\d+)/);
    const npsMatch = line.match(/\bnps\s+(\d+)/);
    const timeMatch = line.match(/\btime\s+(\d+)/);
    const pvText = pvMatch[1].trim();
    const pvList = pvText.split(/\s+/).filter(m => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m));
    const move = pvList[0];
    if (!move || move === '(none)' || move === '0000') return null;
    let evaluation = null, rawCp = null, mate = null;
    const bound = scoreMatch?.[3] || 'exact';
    if (scoreMatch) {
        const scoreValue = Number(scoreMatch[2]);
        const whitePov = (fen.split(/\s+/)[1] || 'w') === 'b' ? -1 : 1;
        if (scoreMatch[1] === 'cp') {
            rawCp = scoreValue * whitePov;
            evaluation = rawCp / 100;
        } else {
            mate = scoreValue * whitePov;
        }
    }
    return {
        move,
        ponder: pvList[1] || null,
        multipv,
        evaluation: Number.isFinite(evaluation) ? evaluation : null,
        rawCp: Number.isFinite(rawCp) ? rawCp : null,
        mate: Number.isFinite(mate) ? mate : null,
        bound,
        pv: pvList,
        continuation: pvText,
        depth,
        seldepth: seldepthMatch ? Number(seldepthMatch[1]) : null,
        nodes: nodesMatch ? Number(nodesMatch[1]) : null,
        nps: npsMatch ? Number(npsMatch[1]) : null,
        time: timeMatch ? Number(timeMatch[1]) : null,
        version: 'Stockfish 19 Lite',
        raw: { uci: line }
    };
}
function settleLocalWasmWaiter(job, waiter, move, error = null) {
    if (waiter.settled) return;
    waiter.settled = true;
    if (waiter.signal && waiter.abortHandler) waiter.signal.removeEventListener('abort', waiter.abortHandler);
    job.waiters = job.waiters.filter(item => item !== waiter);
    if (error) waiter.reject(error); else waiter.resolve(move || null);
}
function resolveLocalWasmWaiters(job, analysis) {
    if (!analysis || job.isMultiPv) return;
    for (const waiter of [...job.waiters]) {
        if (analysis.depth >= waiter.depth) {
            const cacheKey = `wasm|${job.fen}|${waiter.depth}`;
            setBoundedCache(fenCache, cacheKey, analysis.move);
            settleLocalWasmWaiter(job, waiter, analysis.move);
        }
    }
}
function extractLocalMultiPvLines(job) {
    if (!job?.multiPvByDepth || !job.multiPvByDepth.size) return [];
    const depthsDesc = [...job.multiPvByDepth.keys()].sort((a, b) => b - a);
    for (const d of depthsDesc) {
        const pvMap = job.multiPvByDepth.get(d);
        const entries = [...pvMap.values()].filter(s => s && s.move);
        if (entries.length) {
            return entries.sort((a, b) => (a.multipv || 999) - (b.multipv || 999));
        }
    }
    return [];
}
function restoreLocalMultiPvDefault() {
    try {
        if ((localEnginePort || localEngineFrame?.contentWindow) && localEngineHostReady) {
            localEnginePost({ type: 'command', command: 'setoption name MultiPV value 1' });
        }
    } catch (_) {}
}
function finishLocalWasmSearch(job, moveOrPayload, error = null) {
    if (!job || job.finished) return;
    job.finished = true;
    if (job.isMultiPv) {
        restoreLocalMultiPvDefault();
        if (error) {
            for (const waiter of [...job.waiters]) settleLocalWasmWaiter(job, waiter, null, error);
        } else {
            const payload = (moveOrPayload && typeof moveOrPayload === 'object')
                ? moveOrPayload
                : { bestmove: moveOrPayload || null, terminal: !moveOrPayload, lines: extractLocalMultiPvLines(job) };
            for (const waiter of [...job.waiters]) settleLocalWasmWaiter(job, waiter, payload);
        }
    } else if (error) {
        for (const waiter of [...job.waiters]) settleLocalWasmWaiter(job, waiter, null, error);
    } else {
        const finalMove = moveOrPayload || job.latestAnalysis?.move || null;
        for (const waiter of [...job.waiters]) {
            if (job.latestAnalysis) {
                const cacheKey = `wasm|${job.fen}|${waiter.depth}`;
                setBoundedCache(fenCache, cacheKey, finalMove);
            }
            settleLocalWasmWaiter(job, waiter, finalMove);
        }
    }
    if (localEngineActiveSearch === job) localEngineActiveSearch = null;
    if (!job.isMultiPv && localWasmSearches.get(job.fen) === job) localWasmSearches.delete(job.fen);
    updateLocalEngineKeepalive();
    Promise.resolve().then(pumpLocalWasmQueue);
}
function handleLocalWasmLine(job, line) {
    if (localEngineActiveSearch !== job || job.finished) return;
    if (line.startsWith('info ')) {
        const analysis = parseLocalUciInfo(job.fen, line);
        if (!analysis) return;
        if (job.isMultiPv) {
            let pvMap = job.multiPvByDepth.get(analysis.depth);
            if (!pvMap) {
                pvMap = new Map();
                job.multiPvByDepth.set(analysis.depth, pvMap);
            }
            const existing = pvMap.get(analysis.multipv);
            if (!existing || analysis.bound === 'exact' || existing.bound !== 'exact') {
                pvMap.set(analysis.multipv, analysis);
            }
            return;
        }
        if (analysis.multipv !== 1) return;
        job.latestAnalysis = analysis;
        const prior = engineAnalysisCache.get(job.fen);
        if (!prior || analysis.depth >= (prior.depth || 0)) {
            setBoundedCache(engineAnalysisCache, job.fen, analysis, 120);
        }
        handleSuperModeEngineAnalysis(job.fen, analysis);
        resolveLocalWasmWaiters(job, analysis);
        return;
    }
    if (line.startsWith('bestmove ')) {
        const move = line.split(/\s+/)[1];
        const cleanMove = move && move !== '(none)' && move !== '0000' ? move : null;
        if (job.isMultiPv) {
            finishLocalWasmSearch(job, {
                bestmove: cleanMove,
                terminal: !cleanMove,
                lines: extractLocalMultiPvLines(job)
            });
            return;
        }
        if (job.restartDepth && job.restartDepth > (job.latestAnalysis?.depth || 0) && job.waiters.length) {
            job.started = false;
            job.startedDepth = 0;
            job.maxDepth = job.restartDepth;
            job.restartDepth = 0;
            if (localEngineActiveSearch === job) localEngineActiveSearch = null;
            localEngineSearchQueue.unshift(job);
            Promise.resolve().then(pumpLocalWasmQueue);
            return;
        }
        finishLocalWasmSearch(job, cleanMove);
    }
}
async function pumpLocalWasmQueue() {
    if (localEngineActiveSearch || !localEngineSearchQueue.length) {
        updateLocalEngineKeepalive();
        return;
    }
    const job = localEngineSearchQueue.shift();
    if (!job || job.finished) { Promise.resolve().then(pumpLocalWasmQueue); return; }
    if (!job.waiters.length) {
        if (!job.isMultiPv && localWasmSearches.get(job.fen) === job) localWasmSearches.delete(job.fen);
        Promise.resolve().then(pumpLocalWasmQueue);
        return;
    }
    localEngineActiveSearch = job;
    updateLocalEngineKeepalive();
    try {
        await initializeLocalEngine();
        if (localEngineActiveSearch !== job || job.finished) return;
        if (!job.waiters.length) { finishLocalWasmSearch(job, null); return; }
        const { hashMb } = getMaxPotentialConfig();
        let needsReadySync = false;
        if (localEngineAppliedHashMb !== hashMb) {
            localEnginePost({ type: 'command', command: `setoption name Hash value ${hashMb}` });
            localEngineAppliedHashMb = hashMb;
            needsReadySync = true;
        }
        if (localEngineNeedsNewGame) {
            localEnginePost({ type: 'command', command: 'ucinewgame' });
            localEngineNeedsNewGame = false;
            needsReadySync = true;
        }
        if (needsReadySync) {
            const readyOk = waitForLocalEngineLine(line => line === 'readyok');
            localEnginePost({ type: 'command', command: 'isready' });
            await readyOk;
            if (localEngineActiveSearch !== job || job.finished) return;
            if (!job.waiters.length) { finishLocalWasmSearch(job, null); return; }
        }
        job.started = true;
        job.startedDepth = job.maxDepth;
        if (job.isMultiPv) {
            localEnginePost({ type: 'command', command: `setoption name MultiPV value ${job.multiPv}` });
        } else {
            localEnginePost({ type: 'command', command: 'setoption name MultiPV value 1' });
        }
        localEnginePost({ type: 'command', command: `position fen ${job.fen}` });
        const moveFilter = job.isMultiPv && Array.isArray(job.searchMoves) && job.searchMoves.length
            ? ` searchmoves ${job.searchMoves.join(' ')}`
            : '';
        localEnginePost({ type: 'command', command: `go depth ${job.startedDepth}${moveFilter}` });
    } catch (error) {
        if (!localEngineFailure) failLocalEngine(error);
        else finishLocalWasmSearch(job, null, error);
    }
}
function runLocalWasmMultiPv(fen, { depth = 7, multiPv = 24, searchMoves = null, signal = null } = {}) {
    if (signal?.aborted) return Promise.reject(localEngineAbortError());
    if (localEngineFailure) return Promise.reject(localEngineFailure);
    const clampedMultiPv = Math.max(1, Math.min(40, Number.parseInt(multiPv, 10) || 1));
    const maxDepthCap = getMaxAllowedLocalDepth();
    const safeMoves = Array.isArray(searchMoves)
        ? searchMoves.filter(m => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(String(m || '')))
        : null;
    return new Promise((resolve, reject) => {
        const job = {
            isMultiPv: true,
            fen,
            maxDepth: Math.max(1, Math.min(maxDepthCap, Number.parseInt(depth, 10) || 7)),
            multiPv: clampedMultiPv,
            searchMoves: safeMoves,
            multiPvByDepth: new Map(),
            startedDepth: 0,
            started: false,
            finished: false,
            waiters: [],
            latestAnalysis: null
        };
        const waiter = { depth: job.maxDepth, signal, resolve, reject, settled: false, abortHandler: null };
        job.waiters.push(waiter);
        if (signal) {
            waiter.abortHandler = () => {
                settleLocalWasmWaiter(job, waiter, null, localEngineAbortError());
                if (!job.waiters.length) {
                    if (localEngineActiveSearch === job) {
                        try { localEnginePost({ type: 'command', command: 'stop' }); } catch (_) {}
                    } else {
                        localEngineSearchQueue = localEngineSearchQueue.filter(item => item !== job);
                    }
                }
            };
            signal.addEventListener('abort', waiter.abortHandler, { once: true });
            if (signal.aborted) { waiter.abortHandler(); return; }
        }
        localEngineSearchQueue.push(job);
        Promise.resolve().then(pumpLocalWasmQueue);
    });
}
function fetchLocalWasmBestMoveOnce(fen, depth, signal, cacheKey) {
    if (signal?.aborted) return Promise.resolve(null);
    if (localEngineFailure) return Promise.reject(localEngineFailure);
    return new Promise((resolve, reject) => {
        let job = localWasmSearches.get(fen);
        if (!job) {
            job = { fen, maxDepth: depth, startedDepth: 0, started: false, finished: false, waiters: [], latestAnalysis: null };
            localWasmSearches.set(fen, job);
            localEngineSearchQueue.push(job);
        } else {
            job.maxDepth = Math.max(job.maxDepth, depth);
        }
        const waiter = { depth, signal, resolve, reject, settled: false, abortHandler: null };
        job.waiters.push(waiter);
        if (signal) {
            waiter.abortHandler = () => {
                settleLocalWasmWaiter(job, waiter, null, localEngineAbortError());
                if (!job.waiters.length) {
                    if (localEngineActiveSearch === job) {
                        try { localEnginePost({ type: 'command', command: 'stop' }); } catch (_) {}
                    } else {
                        localEngineSearchQueue = localEngineSearchQueue.filter(item => item !== job);
                        if (localWasmSearches.get(fen) === job) localWasmSearches.delete(fen);
                    }
                }
            };
            signal.addEventListener('abort', waiter.abortHandler, { once: true });
            if (signal.aborted) { waiter.abortHandler(); return; }
        }
        if (job.latestAnalysis && job.latestAnalysis.depth >= depth) {
            const latest = job.latestAnalysis;
            setBoundedCache(fenCache, cacheKey, latest.move);
            settleLocalWasmWaiter(job, waiter, latest.move);
            return;
        }
        if (!job.started) Promise.resolve().then(pumpLocalWasmQueue);
        else if (job.maxDepth > job.startedDepth) {
            // A later higher-depth request on the same FEN restarts the active search once,
            // preserving existing waiters and any shallower results already delivered.
            job.restartDepth = Math.max(job.restartDepth || 0, job.maxDepth);
            try { localEnginePost({ type: 'command', command: 'stop' }); } catch (_) {}
        }
    });
}
async function fetchLocalWasmBestMove(fen, depth, signal, cacheKey) {
    if (signal?.aborted) return null;
    try {
        return await runLocalWasmTaskWithRecovery(
            () => fetchLocalWasmBestMoveOnce(fen, depth, signal, cacheKey),
            signal
        );
    } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) return null;
        throw err;
    }
}

const START_BOARD_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
let activeAnalysisController = null;
let cachedBoard = null;
let lastFenWasNativeComplete = false;
let trackedCastling = null;
let trackedCastlingBoard = null;
function clearFenCache() {
    fenCache.clear();
    lichessFenCache.clear();
    engineAnalysisCache.clear();
    superModeAuxCache.clear();
    superModeSnapshotsByFen.clear();
    softMistakesCache.clear();
    softMistakesSelectedMove = '';
    softMistakesLastState = { fen: '', status: 'Click Find when you want mild mistakes', candidates: [], sourceLabel: '' };
    sacFinderCache.clear();
    sacFinderSelectedMove = '';
    sacFinderLastState = { fen: '', status: 'Click Find to scan sacrifice moves', candidates: [], sourceLabel: '' };
    moveLabCache.clear();
    moveLabLastState = { fen: '', status: 'Enter a move (e.g. Nf3, exd5, O-O, g1f3)', result: null, sourceLabel: '' };
    classLabCache.clear();
    classLabSelectedMove = '';
    classLabLastState = { fen: '', status: 'Click Scan to find !! / ! / 🎭 moves (BETA)', candidates: [], sourceLabel: '', effectiveDepth: null };
    trackedCastling = null;
    trackedCastlingBoard = null;
    log("FEN cache cleared");
}

// --- FREEMIUM ---
function updateMoveUI() {
    const isPremium = hasPremiumAccess();
    const uiGet = id => window.chessHelperUi?.getEl?.(id) || null;
    const textEl = uiGet('ch-move-counter-text');
    const keyDisplay = uiGet('ch-active-key-display');
    let activeKey = getActiveLicenseKey() || localStorage.getItem('ch_active_key');
    if (!textEl) return;
    if (isPremium) {
        textEl.innerText = "Moves: Unlimited 💎";
        textEl.style.color = "#FFD700";
        if (keyDisplay) {
            if (activeKey) {
                keyDisplay.style.display = 'flex';
                const nameEl = uiGet('ch-active-key-name');
                const movesEl = uiGet('ch-active-key-moves');
                if (nameEl) nameEl.innerText = activeKey;
                if (movesEl) movesEl.innerText = "∞";
            } else { keyDisplay.style.display = 'none'; }
        }
        return;
    }
    const count = parseInt(localStorage.getItem('ch_move_count') || '0');
    let bonus = parseInt(localStorage.getItem('ch_bonus_moves') || '0');
    const cooldownStart = parseInt(localStorage.getItem('ch_cooldown_start') || '0');
    const SIX_HOURS = 6 * 60 * 60 * 1000;
    const now = Date.now();
    if (bonus <= 0 && activeKey) { localStorage.removeItem('ch_active_key'); activeKey = null; }
    if (keyDisplay) {
        if (bonus > 0 && activeKey) {
            keyDisplay.style.display = 'flex';
            const nameEl = uiGet('ch-active-key-name');
            const movesEl = uiGet('ch-active-key-moves');
            if (nameEl) nameEl.innerText = activeKey;
            if (movesEl) movesEl.innerText = bonus;
        } else { keyDisplay.style.display = 'none'; }
    }
    if (cooldownStart > 0 && count >= 200 && bonus <= 0) {
        const timePassed = now - cooldownStart;
        if (timePassed >= SIX_HOURS) {
            localStorage.setItem('ch_move_count', '0');
            localStorage.setItem('ch_cooldown_start', '0');
            hasShownExhaustModal = false;
            textEl.innerText = `Moves: 0/200`;
            if (countdownInterval) clearInterval(countdownInterval);
        } else {
            const timeLeft = SIX_HOURS - timePassed;
            const h = Math.floor((timeLeft / (1000 * 60 * 60)) % 24);
            const m = Math.floor((timeLeft / 1000 / 60) % 60);
            const s = Math.floor((timeLeft / 1000) % 60);
            textEl.innerText = `Resets in ${h}:${m < 10 ? '0' + m : m}:${s < 10 ? '0' + s : s}`;
            textEl.style.color = "#ff4444";
            if (!countdownInterval) countdownInterval = setInterval(updateMoveUI, 1000);
        }
    } else {
        if (countdownInterval) { clearInterval(countdownInterval); countdownInterval = null; }
        textEl.style.color = "var(--ch-text-secondary)";
        textEl.innerText = bonus > 0 ? `Moves: ${count}/200 (+${bonus} Bonus)` : `Moves: ${count}/200`;
    }
}

function checkFreemiumLimit({ reserveBonus = true } = {}) {
    if (isAccessBlocked()) return false;
    const isPremium = hasPremiumAccess();
    if (isPremium) return true;
    const count = parseInt(localStorage.getItem('ch_move_count') || '0');
    let bonus = parseInt(localStorage.getItem('ch_bonus_moves') || '0');
    const cooldownStart = parseInt(localStorage.getItem('ch_cooldown_start') || '0');
    const now = Date.now();
    if (count >= 200 && bonus > 0) {
        if (reserveBonus) localStorage.setItem('ch_bonus_moves', bonus - 1);
        return true;
    }
    if (count >= 200) {
        if (cooldownStart === 0) localStorage.setItem('ch_cooldown_start', now.toString());
        if (window.showCustomModal && !hasShownExhaustModal) {
            hasShownExhaustModal = true;
            window.showCustomModal("Moves Exhausted", "You've used your 200 free moves! Wait 6 hours, get a free key by watching an ad, or unlock Premium.", "Get Moves", () => {
                window.chessHelperUi?.openGetMoves?.();
            });
        }
        return false;
    }
    return true;
}

async function recordMoveUsage() {
    if (isAccessBlocked()) return;
    const isPremium = hasPremiumAccess();
    const activeKey = getActiveLicenseKey() || localStorage.getItem('ch_active_key');
    const count = parseInt(localStorage.getItem('ch_move_count') || '0');
    const installId = getInstallId();
    const usingCloudArrows = shouldUseCloudFor('arrows');
    // When using MUJAHI Cloud Stockfish, Render atomically verifies & deducts moves server-side
    // via /api/internal/authorize-engine and syncs remaining quota back via analysis.quota.
    if (!isPremium && activeKey && !usingCloudArrows) {
        try {
            let status = 0;
            let data = null;
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                const bgRes = await new Promise((resolve) => {
                    chrome.runtime.sendMessage({
                        type: 'EXTENSION_CONSUME_MOVE',
                        keyServerUrl: KEY_SERVER_URL,
                        key: activeKey,
                        installId
                    }, (res) => {
                        void chrome.runtime.lastError;
                        resolve(res || null);
                    });
                });
                status = Number(bgRes?.status) || 0;
                data = bgRes?.data || null;
            } else {
                const res = await fetch(`${KEY_SERVER_URL}/api/consume-move`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Install-Id': installId
                    },
                    body: JSON.stringify({ key: activeKey, installId })
                });
                status = res.status;
                data = await res.json().catch(() => null);
            }
            if (status === 403 || data?.accessBlocked) {
                setAccessBlocked(true, data?.error || 'Access disabled by administrator.');
                return;
            }
        } catch (e) { console.error("Sync failed", e); }
        syncInstallProfile(1, false);
    } else if (!usingCloudArrows) {
        syncInstallProfile(1, false);
    }
    if (isPremium) return;
    if (count < 200) localStorage.setItem('ch_move_count', count + 1);
    updateMoveUI();
}

// --- DOM UTILS (cached board + scoped queries) ---
function getBoard() {
    if (cachedBoard?.isConnected) return cachedBoard;
    cachedBoard = document.querySelector('wc-chess-board') || document.querySelector('.board') || document.querySelector('chess-board');
    return cachedBoard;
}
function getSquareRect(square) { const board = getBoard(); if (!board) return null; const rect = board.getBoundingClientRect(); const size = rect.width / 8; const isFlipped = board.classList.contains('flipped'); const file = colToNum[square[0]]; const rank = parseInt(square[1]); let x, y; if (isFlipped) { x = (8 - file) * size; y = (rank - 1) * size; } else { x = (file - 1) * size; y = (8 - rank) * size; } return { centerX: rect.left + x + size / 2, centerY: rect.top + y + size / 2 }; }
function algToSquareClass(sq) { return `square-${colToNum[sq[0]]}${sq[1]}`; }
function getPieceElementOnSquare(sq) { const board = getBoard(); return board?.querySelector(`.piece.${algToSquareClass(sq)}`) || null; }
function isMyPieceOnSquare(sq) { const el = getPieceElementOnSquare(sq); if (!el) return false; const my = getMyColor(); return el.classList.contains(`${my}p`) || el.classList.contains(`${my}n`) || el.classList.contains(`${my}b`) || el.classList.contains(`${my}r`) || el.classList.contains(`${my}q`) || el.classList.contains(`${my}k`); }
function getMyColor() { const board = getBoard(); if (!board) return 'w'; return board.classList.contains('flipped') ? 'b' : 'w'; }
function getActiveColor(board = getBoard()) { if (!board) return 'w'; const highlights = board.querySelectorAll('.highlight'); for (const hl of highlights) { const hlClass = Array.from(hl.classList).find(c => c.startsWith('square-')); if (!hlClass) continue; const piece = board.querySelector(`.piece.square-${hlClass.split('-')[1]}`); if (!piece) continue; if ([...piece.classList].some(c => c.startsWith('w'))) return 'b'; if ([...piece.classList].some(c => c.startsWith('b'))) return 'w'; } return 'w'; }
function getNativeFullFen(boardEl) {
    const candidates = [];
    for (const method of ['getFen', 'getFEN', 'fen']) {
        try { if (typeof boardEl?.[method] === 'function') candidates.push(boardEl[method]()); } catch (_) {}
    }
    for (const value of [boardEl?.fen, boardEl?.position, boardEl?.getAttribute?.('fen'), boardEl?.getAttribute?.('data-fen'), boardEl?.dataset?.fen]) {
        if (typeof value === 'string') candidates.push(value);
    }
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const fields = candidate.trim().split(/\s+/);
        if (fields.length < 4 || !/^[prnbqkPRNBQK1-8/]+$/.test(fields[0]) || !/^[wb]$/.test(fields[1]) || !/^(?:-|K?Q?k?q?)$/.test(fields[2]) || !/^(?:-|[a-h][36])$/.test(fields[3])) continue;
        return [...fields.slice(0, 4), fields[4] || '0', fields[5] || '1'].join(' ');
    }
    return null;
}
function inferCastlingFromPlacement(placement) {
    if (!placement) return '-';
    const rows = placement.split('/');
    if (rows.length !== 8) return '-';
    const expandRow = (rowStr) => {
        let out = '';
        for (const ch of rowStr) {
            if (/^[1-8]$/.test(ch)) out += '.'.repeat(Number(ch));
            else out += ch;
        }
        return out;
    };
    const r8 = expandRow(rows[0]);
    const r1 = expandRow(rows[7]);
    if (r8.length !== 8 || r1.length !== 8) return '-';
    let rights = '';
    if (r1[4] === 'K') {
        if (r1[7] === 'R') rights += 'K';
        if (r1[0] === 'R') rights += 'Q';
    }
    if (r8[4] === 'k') {
        if (r8[7] === 'r') rights += 'k';
        if (r8[0] === 'r') rights += 'q';
    }
    return rights || '-';
}
function getCloudLookupFens(fen) {
    if (!fen) return [];
    const fields = fen.trim().split(/\s+/);
    if (fields.length < 4) return [fen];
    const rest = [fields[3] || '-', fields[4] || '0', fields[5] || '1'];
    if (fields[2] === '-') {
        const inferred = inferCastlingFromPlacement(fields[0]);
        if (inferred !== '-') {
            return [[fields[0], fields[1], inferred, ...rest].join(' '), fen];
        }
        return [fen];
    }
    if (!lastFenWasNativeComplete) {
        return [fen, [fields[0], fields[1], '-', ...rest].join(' ')];
    }
    return [fen];
}
function getFEN() {
    const boardEl = getBoard();
    if (!boardEl) return null;
    const nativeFen = getNativeFullFen(boardEl);
    if (nativeFen) { lastFenWasNativeComplete = true; return nativeFen; }
    lastFenWasNativeComplete = false;
    const pieces = boardEl.querySelectorAll('.piece');
    if (!pieces.length) return null;
    const board = Array(64).fill(null);
    for (const piece of pieces) {
        let type = null, square = null;
        for (const cls of piece.classList) {
            if (!type && pieceToFen[cls]) type = pieceToFen[cls];
            else if (!square && cls.startsWith('square-')) square = cls.slice(7);
        }
        if (type && square && /^[1-8][1-8]$/.test(square)) {
            const file = Number(square[0]) - 1, rank = Number(square[1]);
            board[(8-rank)*8+file] = type;
        }
    }
    const rows = [];
    for (let r=0; r<8; r++) {
        let empty=0, row='';
        for (let c=0; c<8; c++) {
            const value=board[r*8+c];
            if (value===null) empty++;
            else { if (empty) { row+=empty; empty=0; } row+=value; }
        }
        if (empty) row+=empty;
        rows.push(row);
    }
    const placement = rows.join('/');
    if (trackedCastlingBoard !== boardEl) {
        trackedCastlingBoard = boardEl;
        trackedCastling = null;
    }
    if (placement === START_BOARD_PLACEMENT) {
        trackedCastling = { K: true, Q: true, k: true, q: true };
    } else if (trackedCastling) {
        if (board[60] !== 'K') { trackedCastling.K = false; trackedCastling.Q = false; }
        if (board[63] !== 'R') trackedCastling.K = false;
        if (board[56] !== 'R') trackedCastling.Q = false;
        if (board[4] !== 'k')  { trackedCastling.k = false; trackedCastling.q = false; }
        if (board[7] !== 'r')  trackedCastling.k = false;
        if (board[0] !== 'r')  trackedCastling.q = false;
    }
    let castlingStr = '-';
    if (trackedCastling) {
        const built = `${trackedCastling.K ? 'K' : ''}${trackedCastling.Q ? 'Q' : ''}${trackedCastling.k ? 'k' : ''}${trackedCastling.q ? 'q' : ''}`;
        castlingStr = built || '-';
    }
    return `${placement} ${getActiveColor(boardEl)} ${castlingStr} - 0 1`;
}

// --- API CALLS ---
const MAX_API_RETRIES = 2; // retries after the first attempt
const RETRY_BASE_MS = 500;
const BG_AUX_FETCH_HOSTS = new Set(['lichess.org', 'explorer.lichess.org', 'tablebase.lichess.ovh']);
function retryDelay(response, attempt) {
    const retryAfter = response?.headers?.get?.('Retry-After');
    if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) return Math.min(60000, Math.max(250, seconds * 1000));
        const dateDelay = Date.parse(retryAfter) - Date.now();
        if (Number.isFinite(dateDelay) && dateDelay > 0) return Math.min(60000, dateDelay);
    }
    return Math.min(8000, RETRY_BASE_MS * (2 ** attempt));
}
function reportHttpError(service, status) {
    if (status === 429) log(`${service}: HTTP 429 rate limited; retrying with backoff`);
    else if (status === 401) log(`${service}: HTTP 401 unauthorized; check API access`);
    else if (status === 403) log(`${service}: HTTP 403 forbidden; request blocked`);
    else if (status >= 500) log(`${service}: HTTP ${status} server error; retrying`);
    else log(`${service}: HTTP ${status}`);
}
function isBgAuxHostUrl(url) {
    try {
        const u = new URL(String(url));
        return u.protocol === 'https:' && BG_AUX_FETCH_HOSTS.has(u.hostname);
    } catch (_) {
        return false;
    }
}
function fetchJsonViaBackground(url, signal = null) {
    if (signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        return Promise.reject(err);
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        return new Promise((resolve, reject) => {
            let settled = false;
            const onAbort = () => {
                if (settled) return;
                settled = true;
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
            };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            try {
                chrome.runtime.sendMessage({ type: 'FETCH_JSON', url }, (res) => {
                    if (signal) signal.removeEventListener('abort', onAbort);
                    if (settled || signal?.aborted) return;
                    settled = true;
                    const lastErr = chrome.runtime.lastError;
                    if (lastErr) {
                        reject(new Error(lastErr.message));
                        return;
                    }
                    if (!res) {
                        reject(new Error('No response from extension service worker'));
                        return;
                    }
                    resolve({
                        ok: Boolean(res.ok),
                        status: Number(res.status) || 0,
                        data: res.data ?? null,
                        error: res.error || '',
                        headers: { get: (name) => (String(name).toLowerCase() === 'retry-after' ? (res.retryAfter || null) : null) },
                        async json() { return res.data ?? null; }
                    });
                });
            } catch (err) {
                if (signal) signal.removeEventListener('abort', onAbort);
                if (!settled) {
                    settled = true;
                    reject(err);
                }
            }
        });
    }
    return fetch(url, { signal, headers: { Accept: 'application/json' } });
}
async function fetchJsonWithRetry(url, options, service) {
    const useBg = isBgAuxHostUrl(url) && typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function';
    for (let attempt = 0; attempt <= MAX_API_RETRIES; attempt++) {
        if (options?.signal?.aborted) return null;
        try {
            const res = useBg ? await fetchJsonViaBackground(url, options?.signal) : await fetch(url, options);
            if (res.ok) return await res.json();
            reportHttpError(service, res.status);
            // Authentication/permission and other client errors won't improve by retrying.
            const retryable = res.status === 429 || res.status >= 500;
            if (!retryable) return false; // terminal client/auth error: report once, don't hammer the endpoint
            if (attempt === MAX_API_RETRIES) return null;
            await sleep(retryDelay(res, attempt));
        } catch (e) {
            if (e?.name === 'AbortError' || options?.signal?.aborted) return null;
            console.warn(`[${service}] Network error (attempt ${attempt + 1}/${MAX_API_RETRIES + 1})`, e);
            if (attempt === MAX_API_RETRIES) return null;
            await sleep(Math.min(8000, RETRY_BASE_MS * (2 ** attempt)));
        }
    }
    return null;
}

function getSoftMistakesConfig() {
    const cfg = window.chessHelper || {};
    const sm = cfg.softMistakes || {};
    const parsedMin = Number.parseInt(sm.minDropCp, 10);
    const minDropCp = Number.isFinite(parsedMin) ? Math.max(0, Math.min(300, parsedMin)) : 25;
    const parsedMax = Number.parseInt(sm.maxDropCp, 10);
    const maxDropCp = Math.max(minDropCp, Math.min(400, Number.isFinite(parsedMax) ? parsedMax : 85));
    const maxResults = Math.max(1, Math.min(4, Number.parseInt(sm.maxResults, 10) || 3));
    return {
        enabled: cfg.masterToggle !== false && !!cfg.superModeEnabled && !!cfg.superModeFeatures?.softMistakes,
        minDropCp,
        maxDropCp,
        maxResults
    };
}

function getMoverCpFromLocalLine(line, activeColor) {
    if (!line || line.mate !== null) return null;
    const whiteCp = Number.isFinite(line.rawCp)
        ? line.rawCp
        : Number.isFinite(line.evaluation)
            ? Math.round(line.evaluation * 100)
            : null;
    if (whiteCp === null || !Number.isFinite(whiteCp)) return null;
    const povFactor = activeColor === 'b' ? -1 : 1;
    return { cp: whiteCp * povFactor, whiteCp };
}

function selectStage1SoftMistakeShortlist(lines, activeColor, minDropCp, maxDropCp, limit = 4) {
    const sorted = (Array.isArray(lines) ? lines : []).filter(l => l && l.move).sort((a, b) => (a.multipv || 999) - (b.multipv || 999));
    if (!sorted.length) return { bestLine: null, shortlist: [], reason: 'no_moves' };
    const bestLine = sorted[0];
    const bestScore = getMoverCpFromLocalLine(bestLine, activeColor);
    if (!bestScore) {
        return { bestLine, shortlist: [], reason: bestLine.mate !== null ? 'mate_position' : 'no_score' };
    }
    const looseMin = minDropCp <= 0 ? -5 : Math.max(0, minDropCp - 20);
    const looseMax = maxDropCp + 40;
    const seen = new Set([bestLine.move]);
    const hits = [];
    for (let i = 1; i < sorted.length; i++) {
        const line = sorted[i];
        if (!line.move || seen.has(line.move)) continue;
        seen.add(line.move);
        const score = getMoverCpFromLocalLine(line, activeColor);
        if (!score) continue;
        const dropCp = bestScore.cp - score.cp;
        if (dropCp >= looseMin && dropCp <= looseMax) {
            hits.push({ move: line.move, dropCp });
        }
    }
    hits.sort((a, b) => {
        const aIn = a.dropCp >= minDropCp && a.dropCp <= maxDropCp ? 0 : 1;
        const bIn = b.dropCp >= minDropCp && b.dropCp <= maxDropCp ? 0 : 1;
        if (aIn !== bIn) return aIn - bIn;
        return a.dropCp - b.dropCp;
    });
    const shortlist = hits.slice(0, limit).map(h => h.move);
    let reason = 'ok';
    if (!shortlist.length) {
        const secondScore = sorted[1] ? getMoverCpFromLocalLine(sorted[1], activeColor) : null;
        const secondDrop = secondScore ? bestScore.cp - secondScore.cp : null;
        reason = sorted.length <= 1 ? 'only_move' : (secondDrop !== null && secondDrop > maxDropCp ? 'forced_best_move' : 'no_match_in_range');
    }
    return { bestLine, shortlist, reason };
}

function finalizeLocalSoftMistakeCandidates(lines, bestMoveHint, activeColor, minDropCp, maxDropCp, maxResults) {
    const sorted = (Array.isArray(lines) ? lines : []).filter(l => l && l.move).sort((a, b) => (a.multipv || 999) - (b.multipv || 999));
    if (!sorted.length) return { bestMove: bestMoveHint, candidates: [], reason: 'no_moves' };
    let anchorLine = sorted[0];
    let anchorScore = getMoverCpFromLocalLine(anchorLine, activeColor);
    if (bestMoveHint) {
        const hinted = sorted.find(l => l.move === bestMoveHint);
        const hintedScore = getMoverCpFromLocalLine(hinted, activeColor);
        if (hinted && hintedScore && (!anchorScore || hintedScore.cp >= anchorScore.cp)) {
            anchorLine = hinted;
            anchorScore = hintedScore;
        }
    }
    if (!anchorScore) {
        return { bestMove: anchorLine.move || bestMoveHint, candidates: [], reason: anchorLine.mate !== null ? 'mate_position' : 'no_score' };
    }
    const matches = [];
    const seen = new Set([anchorLine.move]);
    for (const line of sorted) {
        if (!line.move || seen.has(line.move)) continue;
        seen.add(line.move);
        const score = getMoverCpFromLocalLine(line, activeColor);
        if (!score) continue;
        const dropCp = Math.round(anchorScore.cp - score.cp);
        if (dropCp < minDropCp || dropCp > maxDropCp) continue;
        matches.push({
            move: line.move,
            dropCp,
            dropPawns: Number((dropCp / 100).toFixed(2)),
            evalCp: score.whiteCp,
            evalPawns: Number((score.whiteCp / 100).toFixed(2))
        });
    }
    matches.sort((a, b) => a.dropCp - b.dropCp);
    return {
        bestMove: anchorLine.move,
        candidates: matches.slice(0, maxResults),
        reason: matches.length ? 'ok' : 'no_match_in_range'
    };
}

function softMistakeReasonMessage(reason, cfg) {
    const minStr = (cfg.minDropCp / 100).toFixed(2);
    const maxStr = (cfg.maxDropCp / 100).toFixed(2);
    if (reason === 'forced_best_move' || reason === 'only_move') return 'Forced best move (no mild mistake)';
    if (reason === 'mate_position') return 'Mate line active (skipped)';
    if (reason === 'terminal') return 'Game position is terminal';
    return `None found in −${minStr}..−${maxStr}`;
}

function buildSoftMistakeChip(cand, state) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ch-soft-mistake-chip${softMistakesSelectedMove === cand.move ? ' is-active' : ''}`;
    const dropPawns = Number.isFinite(Number(cand.dropPawns)) ? Number(cand.dropPawns) : (Number(cand.dropCp || 0) / 100);
    const evalPawns = Number.isFinite(Number(cand.evalPawns)) ? Number(cand.evalPawns) : (Number(cand.evalCp || 0) / 100);
    btn.title = `${fmtMoveArrow(cand.move)}: drops ${dropPawns.toFixed(2)} pawns · new eval ${evalPawns >= 0 ? '+' : ''}${evalPawns.toFixed(2)} (click to play move)`;

    const moveEl = document.createElement('strong');
    moveEl.textContent = fmtMoveArrow(cand.move);
    const dropEl = document.createElement('span');
    dropEl.className = 'ch-sm-drop';
    dropEl.textContent = `−${dropPawns.toFixed(2)}`;
    const evalEl = document.createElement('span');
    evalEl.className = 'ch-sm-eval';
    evalEl.textContent = `${evalPawns >= 0 ? '+' : ''}${evalPawns.toFixed(2)}`;

    btn.append(moveEl, dropEl, evalEl);
    btn.addEventListener('mouseenter', () => {
        softMistakesSelectedMove = cand.move;
        window.drawArrow?.('softMistake', cand.move);
    });
    btn.addEventListener('mouseleave', () => {
        if (softMistakesSelectedMove === cand.move) {
            softMistakesSelectedMove = '';
            window.clearArrow?.('softMistake');
        }
    });
    btn.addEventListener('click', async () => {
        const liveFen = getFEN();
        const scannedFen = state.fen || softMistakesCurrentFen;
        if (!liveFen || (scannedFen && liveFen !== scannedFen)) {
            renderSoftMistakesState({ fen: liveFen || '', status: 'Board changed — click Find again', candidates: [], sourceLabel: '' });
            return;
        }
        if ((liveFen.split(' ')[1] || 'w') !== getMyColor()) {
            window.showCustomModal?.('Wait for your turn', 'You can only play a soft-mistake move on your turn.');
            return;
        }
        softMistakesSelectedMove = '';
        window.clearArrow?.('softMistake');
        for (const chip of (window.chessHelperUi?.queryAll?.('.ch-soft-mistake-chip') || [])) chip.disabled = true;
        try {
            await makeMove(cand.move);
        } finally {
            clearSoftMistakes();
        }
    });
    return btn;
}

function clearSoftMistakes() {
    if (softMistakesController) {
        softMistakesController.abort();
        softMistakesController = null;
    }
    softMistakesSelectedMove = '';
    window.clearArrow?.('softMistake');
    const liveFen = getFEN() || '';
    renderSoftMistakesState({ fen: liveFen, status: liveFen ? 'Click Find for this turn' : 'Click Find when you want mild mistakes', candidates: [], sourceLabel: '' });
}

function renderSoftMistakesState(state = softMistakesLastState) {
    softMistakesLastState = state;
    const uiGet = id => window.chessHelperUi?.getEl?.(id) || null;
    const card = uiGet('ch-soft-mistakes-card');
    const list = uiGet('ch-soft-mistakes-list');
    const rangeLabel = uiGet('ch-soft-mistakes-range-label');
    const findBtn = uiGet('ch-btn-find-soft-mistakes');

    const dock = uiGet('ch-soft-mistakes-dock');
    const dockList = uiGet('ch-dock-soft-mistakes-list');
    const dockRangeLabel = uiGet('ch-dock-soft-mistakes-range');
    const dockFindBtn = uiGet('ch-dock-find-soft-mistakes');
    const dockClearBtn = uiGet('ch-dock-clear-soft-mistakes');
    if (!card && !dock) return;

    if (isAccessBlocked()) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    const cfg = getSoftMistakesConfig();
    const candidates = Array.isArray(state.candidates) ? state.candidates : [];
    if (window.chessHelperStreamerState) {
        window.chessHelperStreamerState.softMistakes = cfg.enabled ? {
            status: state.status || '',
            loading: Boolean(state.loading),
            candidates: candidates.slice(0, 4).map(c => ({
                move: c.move,
                dropPawns: Number.isFinite(Number(c.dropPawns)) ? Number(c.dropPawns) : (Number(c.dropCp || 0) / 100),
                evalPawns: Number.isFinite(Number(c.evalPawns)) ? Number(c.evalPawns) : (Number(c.evalCp || 0) / 100),
            })),
        } : null;
        window.syncStreamerCompanion?.();
    }
    if (!cfg.enabled) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    const minStr = (cfg.minDropCp / 100).toFixed(2);
    const maxStr = (cfg.maxDropCp / 100).toFixed(2);
    const rangeText = `−${minStr}..−${maxStr}${state.sourceLabel ? ` · ${state.sourceLabel}` : ''}`;

    if (card) card.style.display = 'block';
    if (dock) dock.style.display = window.chessHelper?.streamerProof ? 'none' : 'block';
    if (rangeLabel) rangeLabel.textContent = rangeText;
    if (dockRangeLabel) dockRangeLabel.textContent = rangeText;

    for (const btn of [findBtn, dockFindBtn]) {
        if (!btn) continue;
        btn.disabled = Boolean(state.loading);
        btn.textContent = state.loading ? 'Scanning…' : 'Find';
    }

    if (candidates.length && !softMistakesSelectedMove) {
        softMistakesSelectedMove = candidates[0].move;
        window.drawArrow?.('softMistake', candidates[0].move);
    }

    if (list) {
        list.replaceChildren();
        if (!candidates.length) {
            const item = document.createElement('span');
            item.className = 'ch-soft-mistakes-status';
            item.textContent = state.status || 'Click Find when you want mild mistakes';
            list.appendChild(item);
        } else {
            for (const cand of candidates) list.appendChild(buildSoftMistakeChip(cand, state));
        }
    }

    if (dockList) {
        dockList.replaceChildren();
        const isIdlePrompt = !state.loading && !candidates.length && (!state.status || /^Click Find /i.test(state.status));
        if (dockClearBtn) {
            dockClearBtn.style.display = (!isIdlePrompt && !state.loading) ? 'inline-block' : 'none';
        }
        if (candidates.length) {
            for (const cand of candidates) dockList.appendChild(buildSoftMistakeChip(cand, state));
        } else if (!isIdlePrompt && state.status) {
            const item = document.createElement('span');
            item.className = 'ch-soft-mistakes-status';
            item.textContent = state.status;
            dockList.appendChild(item);
        }
    }
}

function refreshSoftMistakesCard() {
    renderSoftMistakesState(softMistakesLastState);
}

function syncSoftMistakesForFen(fen) {
    if (!fen) {
        softMistakesCurrentFen = '';
        softMistakesSelectedMove = '';
        if (softMistakesController) softMistakesController.abort();
        softMistakesController = null;
        window.clearArrow?.('softMistake');
        renderSoftMistakesState({ fen: '', status: 'Click Find when you want mild mistakes', candidates: [], sourceLabel: '' });
        return;
    }
    if (fen === softMistakesCurrentFen) {
        refreshSoftMistakesCard();
        return;
    }
    softMistakesCurrentFen = fen;
    softMistakesSelectedMove = '';
    if (softMistakesController) softMistakesController.abort();
    softMistakesController = null;
    window.clearArrow?.('softMistake');
    // Strictly on-demand: never auto-scan when the board changes; prompt user to click Find.
    renderSoftMistakesState({ fen, status: 'Click Find for this turn', candidates: [], sourceLabel: '' });
}

function fetchMujahiSoftMistakes(fen, cfg, signal, scanId = '') {
    const baseUrl = getMujahiBaseUrl();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(localEngineAbortError()); return; }
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            reject(new Error('Extension runtime bridge unavailable.'));
            return;
        }
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            reject(localEngineAbortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        chrome.runtime.sendMessage({
            type: 'MUJAHI_SOFT_MISTAKES',
            baseUrl,
            fen,
            minDropCp: cfg.minDropCp,
            maxDropCp: cfg.maxDropCp,
            maxResults: cfg.maxResults,
            timeoutMs: getCloudRequestTimeoutMs(30000),
            licenseKey: getActiveLicenseKey(),
            installId: getInstallId(),
            ...(scanId ? { scanId } : {})
        }, (res) => {
            signal?.removeEventListener('abort', onAbort);
            if (settled || signal?.aborted) return;
            settled = true;
            const lastErr = chrome.runtime.lastError;
            if (lastErr) { reject(new Error(lastErr.message)); return; }
            if (!res?.ok) {
                const err = new Error(res?.error || 'MUJAHI soft mistakes failed');
                err.status = Number(res?.status) || 0;
                err.code = res?.code || '';
                reject(err);
                return;
            }
            if (res.payload?.quota) syncQuotaFromMujahi(res.payload.quota);
            resolve(res.payload);
        });
    });
}

async function runLocalWasmSoftMistakes(fen, cfg, signal) {
    const activeColor = (fen.split(/\s+/)[1] || 'w') === 'b' ? 'b' : 'w';
    const stage1 = await runLocalWasmMultiPv(fen, { depth: 7, multiPv: 24, signal });
    if (stage1?.terminal) {
        return { candidates: [], reason: 'terminal', sourceLabel: 'SF19 Local' };
    }
    const { bestLine, shortlist, reason } = selectStage1SoftMistakeShortlist(
        stage1?.lines || [],
        activeColor,
        cfg.minDropCp,
        cfg.maxDropCp,
        Math.max(4, cfg.maxResults + 1)
    );
    if (!shortlist.length) {
        return { candidates: [], reason, sourceLabel: 'SF19 Local' };
    }
    const searchMoves = [bestLine.move, ...shortlist];
    const stage2 = await runLocalWasmMultiPv(fen, {
        depth: 10,
        multiPv: searchMoves.length,
        searchMoves,
        signal
    });
    const out = finalizeLocalSoftMistakeCandidates(
        stage2?.lines || [],
        bestLine.move,
        activeColor,
        cfg.minDropCp,
        cfg.maxDropCp,
        cfg.maxResults
    );
    return { ...out, sourceLabel: 'SF19 Local' };
}

async function runLocalWasmSoftMistakesWithRetry(fen, cfg, signal) {
    return runLocalWasmTaskWithRecovery(() => runLocalWasmSoftMistakes(fen, cfg, signal), signal);
}

async function findSoftMistakes() {
    if (isAccessBlocked()) { refreshSoftMistakesCard(); return; }
    const cfg = getSoftMistakesConfig();
    if (!cfg.enabled) { refreshSoftMistakesCard(); return; }
    const fen = getFEN();
    if (!fen) {
        renderSoftMistakesState({ fen: '', status: 'Open a live board first', candidates: [], sourceLabel: '' });
        return;
    }

    softMistakesCurrentFen = fen;
    softMistakesSelectedMove = '';
    window.clearArrow?.('softMistake');

    const provider = getEngineProvider();
    const useCloud = shouldUseCloudFor('softMistakes');
    const cacheKey = `${useCloud ? 'cloud' : provider}|${fen}|${cfg.minDropCp}|${cfg.maxDropCp}|${cfg.maxResults}`;
    const cached = softMistakesCache.get(cacheKey);
    if (cached) {
        renderSoftMistakesState({ fen, ...cached });
        return;
    }

    if (useCloud && !checkFreemiumLimit({ reserveBonus: false })) {
        return;
    }

    if (softMistakesController) softMistakesController.abort();
    const controller = new AbortController();
    softMistakesController = controller;
    renderSoftMistakesState({
        fen,
        loading: true,
        status: useCloud ? 'Scanning Cloud (1/3)…' : 'Scanning 2-stage moves…',
        candidates: [],
        sourceLabel: ''
    });

    try {
        let result = null;
        if (useCloud) {
            const scanId = createCloudScanId('sm');
            try {
                const payload = await runCloudWithRetry(
                    'soft-mistakes',
                    () => fetchMujahiSoftMistakes(fen, cfg, controller.signal, scanId),
                    {
                        maxAttempts: 3,
                        signal: controller.signal,
                        onAttempt: (attempt) => {
                            if (attempt > 1 && getFEN() === fen) {
                                renderSoftMistakesState({
                                    fen,
                                    loading: true,
                                    status: `Retrying Cloud (${attempt}/3)…`,
                                    candidates: [],
                                    sourceLabel: ''
                                });
                            }
                        }
                    }
                );
                recordCloudToolMoveUsage(payload?.quota);
                result = {
                    candidates: Array.isArray(payload?.candidates) ? payload.candidates : [],
                    reason: payload?.reason || 'ok',
                    sourceLabel: 'Cloud SF19'
                };
            } catch (apiErr) {
                if (apiErr?.name === 'AbortError' || controller.signal.aborted) return;
                if (isTerminalCloudError(apiErr)) {
                    handleMujahiError(apiErr);
                    throw apiErr;
                }
                if (getFEN() === fen) {
                    renderSoftMistakesState({
                        fen,
                        loading: true,
                        status: 'Cloud failed (3/3) — falling back to Local WASM…',
                        candidates: [],
                        sourceLabel: ''
                    });
                }
                result = await runLocalWasmSoftMistakesWithRetry(fen, cfg, controller.signal);
            }
        } else {
            result = await runLocalWasmSoftMistakesWithRetry(fen, cfg, controller.signal);
        }

        if (controller.signal.aborted || getFEN() !== fen) return;
        const nextState = result.candidates.length
            ? { fen, loading: false, candidates: result.candidates, status: '', sourceLabel: result.sourceLabel }
            : { fen, loading: false, candidates: [], status: softMistakeReasonMessage(result.reason, cfg), sourceLabel: result.sourceLabel };

        setBoundedCache(softMistakesCache, cacheKey, nextState, 120);
        renderSoftMistakesState(nextState);
    } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        if (getFEN() === fen) {
            renderSoftMistakesState({
                fen,
                loading: false,
                candidates: [],
                status: err?.message || 'Scan failed — try again',
                sourceLabel: ''
            });
        }
    } finally {
        if (softMistakesController === controller) softMistakesController = null;
    }
}

// --- SAC FINDER (ON-DEMAND SACRIFICE SCANNER) ---
const SAC_SEE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };
const SAC_PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const SAC_PIECE_TYPES = ['p', 'n', 'b', 'r', 'q'];
const SAC_PIECE_NAMES = { n: 'N', b: 'B', r: 'R', q: 'Q', p: 'P', k: 'K' };
const SAC_FINDER_MODES = {
    strict: { mode: 'strict', maxDropCp: 15, minAdvantageCp: 1 },
    balanced: { mode: 'balanced', maxDropCp: 35, minAdvantageCp: 1 },
    pure: { mode: 'pure', maxDropCp: null, minAdvantageCp: 1 }
};

function normalizeSacFinderMode(rawMode) {
    if (rawMode === 'strict' || rawMode === 'balanced' || rawMode === 'pure') return rawMode;
    return 'balanced';
}

function getSacFinderConfig() {
    const cfg = window.chessHelper || {};
    const mode = normalizeSacFinderMode(cfg.sacFinder?.mode || localStorage.getItem('ch_sac_finder_mode'));
    const policy = SAC_FINDER_MODES[mode];
    const trapCheck = cfg.sacFinder?.trapCheck !== undefined
        ? Boolean(cfg.sacFinder.trapCheck)
        : (localStorage.getItem('ch_sac_finder_trap_check') === 'true');
    return {
        enabled: cfg.masterToggle !== false && !!cfg.superModeEnabled && !!cfg.superModeFeatures?.sacFinder,
        mode: policy.mode,
        maxDropCp: policy.maxDropCp,
        minAdvantageCp: policy.minAdvantageCp,
        maxResults: 4,
        trapCheck
    };
}

function indexToSquare(idx) {
    return `${'abcdefgh'[idx % 8]}${Math.floor(idx / 8) + 1}`;
}

function squareToIndex(sq) {
    if (!sq || sq.length < 2) return -1;
    const f = 'abcdefgh'.indexOf(sq[0]);
    const r = Number(sq[1]) - 1;
    if (f < 0 || f > 7 || r < 0 || r > 7) return -1;
    return r * 8 + f;
}

function isKingInCheckOnBoard(board, color) {
    let kingIdx = -1;
    for (let i = 0; i < 64; i++) {
        if (board[i]?.color === color && board[i]?.type === 'k') {
            kingIdx = i;
            break;
        }
    }
    if (kingIdx < 0) return false;
    return attackersOf(board, kingIdx, color === 'w' ? 'b' : 'w').length > 0;
}

function applySacMoveToBoard(board, fromIdx, toIdx, { promo = null, epCaptureIdx = -1, rookFromIdx = -1, rookToIdx = -1 } = {}) {
    const next = board.slice();
    const moving = next[fromIdx];
    if (!moving) return next;
    next[fromIdx] = null;
    if (epCaptureIdx >= 0) next[epCaptureIdx] = null;
    if (rookFromIdx >= 0 && rookToIdx >= 0 && next[rookFromIdx]) {
        next[rookToIdx] = { ...next[rookFromIdx], square: indexToSquare(rookToIdx) };
        next[rookFromIdx] = null;
    }
    next[toIdx] = {
        type: promo || moving.type,
        color: moving.color,
        square: indexToSquare(toIdx)
    };
    return next;
}

function generateLegalMovesFromFen(fen) {
    const parts = String(fen || '').trim().split(/\s+/);
    const board = fenToPieceBoard(fen);
    if (!board) return null;
    const activeColor = parts[1] === 'b' ? 'b' : 'w';
    const enemyColor = activeColor === 'w' ? 'b' : 'w';
    const castling = parts[2] || '-';
    const epIdx = parts[3] && parts[3] !== '-' ? squareToIndex(parts[3]) : -1;
    const moves = [];

    const pushIfLegal = (fromIdx, toIdx, extra = {}) => {
        const moving = board[fromIdx];
        const target = board[toIdx];
        const afterBoard = applySacMoveToBoard(board, fromIdx, toIdx, extra);
        if (isKingInCheckOnBoard(afterBoard, activeColor)) return;
        const capturedValue = extra.epCaptureIdx >= 0
            ? 1
            : (target && target.color === enemyColor ? (SUPER_PIECE_VALUES[target.type] || 0) : 0);
        const uci = `${indexToSquare(fromIdx)}${indexToSquare(toIdx)}${extra.promo || ''}`;
        moves.push({
            uci,
            fromIdx,
            toIdx,
            movedPiece: moving,
            promo: extra.promo || null,
            capturedValue,
            afterBoard
        });
    };

    const knightOffsets = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
    const diagDirs = [[-1,-1],[-1,1],[1,-1],[1,1]];
    const orthDirs = [[-1,0],[1,0],[0,-1],[0,1]];

    for (let idx = 0; idx < 64; idx++) {
        const piece = board[idx];
        if (!piece || piece.color !== activeColor) continue;
        const f = idx % 8;
        const r = Math.floor(idx / 8);

        if (piece.type === 'p') {
            const dir = activeColor === 'w' ? 1 : -1;
            const startRank = activeColor === 'w' ? 1 : 6;
            const promoRank = activeColor === 'w' ? 7 : 0;
            const oneR = r + dir;
            if (oneR >= 0 && oneR <= 7) {
                const oneIdx = oneR * 8 + f;
                if (!board[oneIdx]) {
                    if (oneR === promoRank) {
                        for (const promo of ['q', 'r', 'b', 'n']) pushIfLegal(idx, oneIdx, { promo });
                    } else {
                        pushIfLegal(idx, oneIdx);
                        if (r === startRank) {
                            const twoIdx = (r + dir * 2) * 8 + f;
                            if (!board[twoIdx]) pushIfLegal(idx, twoIdx);
                        }
                    }
                }
                for (const df of [-1, 1]) {
                    const cf = f + df;
                    if (cf < 0 || cf > 7) continue;
                    const capIdx = oneR * 8 + cf;
                    const target = board[capIdx];
                    if (target && target.color === enemyColor) {
                        if (oneR === promoRank) {
                            for (const promo of ['q', 'r', 'b', 'n']) pushIfLegal(idx, capIdx, { promo });
                        } else {
                            pushIfLegal(idx, capIdx);
                        }
                    } else if (capIdx === epIdx) {
                        const epCapIdx = r * 8 + cf;
                        const epPawn = board[epCapIdx];
                        if (epPawn && epPawn.color === enemyColor && epPawn.type === 'p') {
                            pushIfLegal(idx, capIdx, { epCaptureIdx: epCapIdx });
                        }
                    }
                }
            }
            continue;
        }

        if (piece.type === 'n') {
            for (const [df, dr] of knightOffsets) {
                const nf = f + df, nr = r + dr;
                if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
                const toIdx = nr * 8 + nf;
                if (board[toIdx]?.color === activeColor) continue;
                pushIfLegal(idx, toIdx);
            }
            continue;
        }

        if (piece.type === 'k') {
            for (let df = -1; df <= 1; df++) {
                for (let dr = -1; dr <= 1; dr++) {
                    if (!df && !dr) continue;
                    const nf = f + df, nr = r + dr;
                    if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
                    const toIdx = nr * 8 + nf;
                    if (board[toIdx]?.color === activeColor) continue;
                    pushIfLegal(idx, toIdx);
                }
            }
            if (activeColor === 'w' && idx === 4 && !isKingInCheckOnBoard(board, 'w')) {
                if (castling.includes('K') && !board[5] && !board[6] && board[7]?.color === 'w' && board[7]?.type === 'r' &&
                    !attackersOf(board, 5, 'b').length && !attackersOf(board, 6, 'b').length) {
                    pushIfLegal(4, 6, { rookFromIdx: 7, rookToIdx: 5 });
                }
                if (castling.includes('Q') && !board[3] && !board[2] && !board[1] && board[0]?.color === 'w' && board[0]?.type === 'r' &&
                    !attackersOf(board, 3, 'b').length && !attackersOf(board, 2, 'b').length) {
                    pushIfLegal(4, 2, { rookFromIdx: 0, rookToIdx: 3 });
                }
            } else if (activeColor === 'b' && idx === 60 && !isKingInCheckOnBoard(board, 'b')) {
                if (castling.includes('k') && !board[61] && !board[62] && board[63]?.color === 'b' && board[63]?.type === 'r' &&
                    !attackersOf(board, 61, 'w').length && !attackersOf(board, 62, 'w').length) {
                    pushIfLegal(60, 62, { rookFromIdx: 63, rookToIdx: 61 });
                }
                if (castling.includes('q') && !board[59] && !board[58] && !board[57] && board[56]?.color === 'b' && board[56]?.type === 'r' &&
                    !attackersOf(board, 59, 'w').length && !attackersOf(board, 58, 'w').length) {
                    pushIfLegal(60, 58, { rookFromIdx: 56, rookToIdx: 59 });
                }
            }
            continue;
        }

        const dirs = piece.type === 'b' ? diagDirs : piece.type === 'r' ? orthDirs : [...diagDirs, ...orthDirs];
        for (const [df, dr] of dirs) {
            let nf = f + df, nr = r + dr;
            while (nf >= 0 && nf <= 7 && nr >= 0 && nr <= 7) {
                const toIdx = nr * 8 + nf;
                const occupant = board[toIdx];
                if (!occupant) {
                    pushIfLegal(idx, toIdx);
                } else {
                    if (occupant.color === enemyColor) pushIfLegal(idx, toIdx);
                    break;
                }
                nf += df;
                nr += dr;
            }
        }
    }

    return { board, activeColor, moves };
}

function findLeastValuableLegalAttacker(simBoard, targetIdx, side) {
    const attackers = attackersOf(simBoard, targetIdx, side);
    if (!attackers.length) return null;
    const sorted = attackers
        .map(piece => ({ piece, index: squareToIndex(piece.square), val: SAC_SEE_VALUES[piece.type] || 99 }))
        .sort((a, b) => a.val - b.val);
    for (const candidate of sorted) {
        if (candidate.index < 0) continue;
        const nextSim = simBoard.slice();
        nextSim[targetIdx] = { ...candidate.piece, square: indexToSquare(targetIdx) };
        nextSim[candidate.index] = null;
        if (!isKingInCheckOnBoard(nextSim, side)) {
            return candidate;
        }
    }
    return null;
}

function seeGainBySide(board, targetIdx, firstColor) {
    const target = board[targetIdx];
    if (!target || target.color === firstColor) return 0;
    const sim = board.slice();
    const gains = [];
    let side = firstColor;
    let current = target;
    let guard = 0;

    while (guard++ < 32) {
        const atk = findLeastValuableLegalAttacker(sim, targetIdx, side);
        if (!atk) break;
        gains.push(SAC_SEE_VALUES[current.type] || 0);
        sim[targetIdx] = { ...atk.piece, square: indexToSquare(targetIdx) };
        sim[atk.index] = null;
        current = sim[targetIdx];
        side = side === 'w' ? 'b' : 'w';
    }

    if (!gains.length) return 0;
    let best = 0;
    for (let i = gains.length - 1; i >= 0; i--) {
        best = Math.max(0, gains[i] - best);
    }
    return best;
}

function applyUciMoveToSacBoard(board, uci) {
    if (!board || !uci || uci.length < 4) return null;
    const fromIdx = squareToIndex(uci.slice(0, 2));
    const toIdx = squareToIndex(uci.slice(2, 4));
    const promo = uci.length >= 5 && 'qrbn'.includes(uci[4]) ? uci[4] : null;
    if (fromIdx < 0 || toIdx < 0) return null;
    const moving = board[fromIdx];
    if (!moving) return null;

    let epCaptureIdx = -1;
    if (moving.type === 'p' && (fromIdx % 8) !== (toIdx % 8) && !board[toIdx]) {
        const capIdx = Math.floor(fromIdx / 8) * 8 + (toIdx % 8);
        if (board[capIdx]?.type === 'p' && board[capIdx]?.color !== moving.color) {
            epCaptureIdx = capIdx;
        }
    }

    let rookFromIdx = -1;
    let rookToIdx = -1;
    if (moving.type === 'k' && Math.abs((toIdx % 8) - (fromIdx % 8)) === 2) {
        const rankBase = Math.floor(fromIdx / 8) * 8;
        if ((toIdx % 8) === 6) {
            rookFromIdx = rankBase + 7;
            rookToIdx = rankBase + 5;
        } else if ((toIdx % 8) === 2) {
            rookFromIdx = rankBase;
            rookToIdx = rankBase + 3;
        }
    }

    return applySacMoveToBoard(board, fromIdx, toIdx, { promo, epCaptureIdx, rookFromIdx, rookToIdx });
}

function pieceBoardToSacPlacement(board) {
    const rows = [];
    for (let rank = 7; rank >= 0; rank--) {
        let rowStr = '';
        let empty = 0;
        for (let file = 0; file < 8; file++) {
            const p = board[rank * 8 + file];
            if (!p) {
                empty++;
            } else {
                if (empty > 0) {
                    rowStr += String(empty);
                    empty = 0;
                }
                rowStr += p.color === 'w' ? p.type.toUpperCase() : p.type.toLowerCase();
            }
        }
        if (empty > 0) rowStr += String(empty);
        rows.push(rowStr);
    }
    return rows.join('/');
}

function applyUciMoveToSacFen(fen, uci) {
    const parts = String(fen || '').trim().split(/\s+/);
    const board = fenToPieceBoard(fen);
    if (!board || !uci || uci.length < 4) return null;
    const fromIdx = squareToIndex(uci.slice(0, 2));
    const toIdx = squareToIndex(uci.slice(2, 4));
    const promo = uci.length >= 5 && 'qrbn'.includes(uci[4]) ? uci[4] : null;
    if (fromIdx < 0 || toIdx < 0) return null;
    const moving = board[fromIdx];
    if (!moving) return null;

    const active = parts[1] === 'b' ? 'b' : 'w';
    const nextActive = active === 'w' ? 'b' : 'w';
    const target = board[toIdx];

    let epCaptureIdx = -1;
    if (moving.type === 'p' && (fromIdx % 8) !== (toIdx % 8) && !target) {
        const capIdx = Math.floor(fromIdx / 8) * 8 + (toIdx % 8);
        if (board[capIdx]?.type === 'p' && board[capIdx]?.color !== moving.color) {
            epCaptureIdx = capIdx;
        }
    }

    let rookFromIdx = -1;
    let rookToIdx = -1;
    if (moving.type === 'k' && Math.abs((toIdx % 8) - (fromIdx % 8)) === 2) {
        const rankBase = Math.floor(fromIdx / 8) * 8;
        if ((toIdx % 8) === 6) {
            rookFromIdx = rankBase + 7;
            rookToIdx = rankBase + 5;
        } else if ((toIdx % 8) === 2) {
            rookFromIdx = rankBase;
            rookToIdx = rankBase + 3;
        }
    }

    const nextBoard = applySacMoveToBoard(board, fromIdx, toIdx, { promo, epCaptureIdx, rookFromIdx, rookToIdx });

    let castling = parts[2] && parts[2] !== '-' ? parts[2] : '';
    if (castling) {
        if (moving.type === 'k') {
            castling = active === 'w' ? castling.replace(/[KQ]/g, '') : castling.replace(/[kq]/g, '');
        }
        if (fromIdx === 7 || toIdx === 7) castling = castling.replace('K', '');
        if (fromIdx === 0 || toIdx === 0) castling = castling.replace('Q', '');
        if (fromIdx === 63 || toIdx === 63) castling = castling.replace('k', '');
        if (fromIdx === 56 || toIdx === 56) castling = castling.replace('q', '');
    }
    const castlingStr = castling || '-';

    let epStr = '-';
    if (moving.type === 'p' && Math.abs(Math.floor(toIdx / 8) - Math.floor(fromIdx / 8)) === 2) {
        const midRank = (Math.floor(fromIdx / 8) + Math.floor(toIdx / 8)) / 2;
        epStr = indexToSquare(midRank * 8 + (fromIdx % 8));
    }

    const prevHalf = Number.parseInt(parts[4] || '0', 10) || 0;
    const prevFull = Number.parseInt(parts[5] || '1', 10) || 1;
    const resetHalf = moving.type === 'p' || Boolean(target) || epCaptureIdx >= 0;
    const nextHalf = resetHalf ? 0 : prevHalf + 1;
    const nextFull = active === 'b' ? prevFull + 1 : prevFull;

    return `${pieceBoardToSacPlacement(nextBoard)} ${nextActive} ${castlingStr} ${epStr} ${nextHalf} ${nextFull}`;
}

function computeSacMaterialDiff(board, moverColor) {
    let diff = 0;
    for (let i = 0; i < 64; i++) {
        const p = board[i];
        if (!p) continue;
        const val = SAC_PIECE_VALUES[p.type] || 0;
        diff += p.color === moverColor ? val : -val;
    }
    return diff;
}

function analyzeSacPvTradeoff(fen, pv, sacInfo = null) {
    const board = fenToPieceBoard(fen);
    const activeColor = (String(fen || '').trim().split(/\s+/)[1] || 'w') === 'b' ? 'b' : 'w';
    if (!board || !Array.isArray(pv) || !pv.length) {
        return {
            pvAccepted: false,
            dipPawns: 0,
            regainedPawns: 0,
            netTradePawns: 0,
            tradeKind: sacInfo ? 'bait' : 'attack'
        };
    }

    const startDiff = computeSacMaterialDiff(board, activeColor);
    let sim = board;
    let afterMoveDiff = startDiff;
    let prevDiff = startDiff;
    let minDuringTrade = startDiff;
    let tradeCapturedByEnemy = false;
    let regainedAfterTrade = 0;
    let firstEnemyCaptured = false;

    for (let ply = 0; ply < pv.length && ply < 12; ply++) {
        const next = applyUciMoveToSacBoard(sim, pv[ply]);
        if (!next) break;
        sim = next;
        const diff = computeSacMaterialDiff(sim, activeColor);

        if (ply === 0) {
            afterMoveDiff = diff;
            minDuringTrade = diff;
            prevDiff = diff;
            continue;
        }

        if (ply % 2 === 1) {
            if (diff < prevDiff) {
                if (ply === 1) firstEnemyCaptured = true;
                tradeCapturedByEnemy = true;
                minDuringTrade = Math.min(minDuringTrade, diff);
            }
        } else if (tradeCapturedByEnemy) {
            regainedAfterTrade = Math.max(regainedAfterTrade, diff - minDuringTrade);
        }

        prevDiff = diff;
    }

    const finalDiff = prevDiff;
    const dipFromStart = tradeCapturedByEnemy ? Math.max(0, startDiff - minDuringTrade) : 0;
    const dipFromAfterMove = tradeCapturedByEnemy ? Math.max(0, afterMoveDiff - minDuringTrade) : 0;
    const dipPawns = Math.max(dipFromStart, dipFromAfterMove);
    const regainedPawns = tradeCapturedByEnemy ? Math.max(0, regainedAfterTrade) : 0;
    const netTradePawns = finalDiff - startDiff;

    let tradeKind = 'attack';
    if (regainedPawns >= 1 && netTradePawns >= 0) {
        tradeKind = 'regain+';
    } else if (regainedPawns >= 1) {
        tradeKind = 'regain';
    } else if (!tradeCapturedByEnemy && sacInfo) {
        tradeKind = 'bait';
    }

    return {
        pvAccepted: firstEnemyCaptured || tradeCapturedByEnemy,
        dipPawns,
        regainedPawns,
        netTradePawns,
        tradeKind
    };
}

function findOverloadOrPinSac(afterBoard, activeColor, enemyColor, excludeIdx, capturedValue) {
    let best = null;
    const attackedFriendly = [];
    for (let idx = 0; idx < 64; idx++) {
        const p = afterBoard[idx];
        if (!p || p.color !== activeColor || !SAC_PIECE_TYPES.includes(p.type)) continue;
        if (attackersOf(afterBoard, idx, enemyColor).length) {
            attackedFriendly.push({ idx, piece: p });
        }
    }

    for (const target of attackedFriendly) {
        if (target.idx === excludeIdx) continue;
        const targetVal = SAC_PIECE_VALUES[target.piece.type] || 0;
        if (targetVal - capturedValue < 1) continue;
        if (seeGainBySide(afterBoard, target.idx, enemyColor) > 0) continue;

        const defs = attackersOf(afterBoard, target.idx, activeColor);
        if (defs.length !== 1 || defs[0].type === 'k') continue;
        const defIdx = squareToIndex(defs[0].square);
        if (defIdx < 0) continue;

        const sim = afterBoard.slice();
        sim[defIdx] = null;

        for (let hIdx = 0; hIdx < 64; hIdx++) {
            if (hIdx === target.idx || hIdx === defIdx) continue;
            const hp = sim[hIdx];
            if (!hp || hp.color !== activeColor || (hp.type !== 'q' && hp.type !== 'r')) continue;
            if (seeGainBySide(afterBoard, hIdx, enemyColor) === 0 && seeGainBySide(sim, hIdx, enemyColor) >= 4) {
                const net = targetVal - capturedValue;
                if (!best || net > best.sacPawns) {
                    best = { sacPawns: net, sacPiece: target.piece.type, sacKind: 'pin', hungSquare: indexToSquare(target.idx) };
                }
            }
        }

        for (const other of attackedFriendly) {
            if (other.idx === target.idx || other.idx === defIdx) continue;
            const otherNet = seeGainBySide(sim, other.idx, enemyColor) - capturedValue;
            if (otherNet >= 1) {
                const net = Math.max(1, Math.min(targetVal - capturedValue, otherNet));
                if (!best || net > best.sacPawns) {
                    best = { sacPawns: net, sacPiece: target.piece.type, sacKind: 'overload', hungSquare: indexToSquare(target.idx) };
                }
            }
        }
    }
    return best;
}

function selectBalancedSacCandidates(entries, limit = 22) {
    const byScoreDesc = [...entries].sort((a, b) => b.priority - a.priority || b.sacPawns - a.sacPawns);
    const pawns = byScoreDesc.filter(e => e.sacPawns === 1);
    const minors = byScoreDesc.filter(e => e.sacPawns >= 2 && e.sacPawns <= 3);
    const majors = byScoreDesc.filter(e => e.sacPawns >= 4);

    const picked = [];
    const seen = new Set();
    const addFrom = (arr, cap) => {
        let added = 0;
        for (const item of arr) {
            if (picked.length >= limit || added >= cap) break;
            if (seen.has(item.move)) continue;
            seen.add(item.move);
            picked.push(item);
            added++;
        }
    };

    addFrom(pawns, 8);
    addFrom(minors, 8);
    addFrom(majors, 6);
    addFrom(byScoreDesc, limit);
    return picked;
}

function findBoardSacrificeCandidates(fen, { limit = 22 } = {}) {
    const pos = generateLegalMovesFromFen(fen);
    if (!pos || !pos.moves.length) return { activeColor: pos?.activeColor || 'w', sacMoves: [], sacMap: new Map() };

    const { board, activeColor, moves } = pos;
    const enemyColor = activeColor === 'w' ? 'b' : 'w';
    const beforeSeeCache = new Map();
    const getBeforeSee = (idx) => {
        if (!beforeSeeCache.has(idx)) {
            beforeSeeCache.set(idx, seeGainBySide(board, idx, enemyColor));
        }
        return beforeSeeCache.get(idx);
    };

    const sacEntries = [];
    for (const move of moves) {
        const movedType = move.promo || move.movedPiece.type;
        const isCheck = isKingInCheckOnBoard(move.afterBoard, enemyColor);
        const landingLoss = seeGainBySide(move.afterBoard, move.toIdx, enemyColor);
        const directNetSac = SAC_PIECE_TYPES.includes(movedType)
            ? Math.max(0, landingLoss - move.capturedValue)
            : 0;

        let bestExposedSac = 0;
        let exposedType = null;
        let exposedIdx = -1;
        let exposedNewlyHung = false;
        for (let idx = 0; idx < 64; idx++) {
            if (idx === move.toIdx) continue;
            const p = move.afterBoard[idx];
            if (!p || p.color !== activeColor || !SAC_PIECE_TYPES.includes(p.type)) continue;
            const afterSee = seeGainBySide(move.afterBoard, idx, enemyColor);
            const net = afterSee - move.capturedValue;
            if (net < 1) continue;
            const beforePiece = board[idx];
            const beforeSee = (beforePiece && beforePiece.color === activeColor && beforePiece.type === p.type)
                ? getBeforeSee(idx)
                : 0;
            const newlyHung = afterSee > beforeSee;
            if (net === 1 && !newlyHung) continue;
            if (net > bestExposedSac || (net === bestExposedSac && newlyHung && !exposedNewlyHung)) {
                bestExposedSac = net;
                exposedType = p.type;
                exposedIdx = idx;
                exposedNewlyHung = newlyHung;
            }
        }

        const tacticalBonus =
            (isCheck ? 55 : 0) +
            (move.capturedValue > 0 ? 30 + move.capturedValue * 4 : 0) +
            (move.promo ? 20 : 0);

        if (directNetSac >= 1) {
            const oversizePenalty = Math.max(0, directNetSac - 3) * 4;
            sacEntries.push({
                move: move.uci,
                sacPawns: directNetSac,
                sacPiece: movedType,
                sacKind: 'direct',
                hungSquare: indexToSquare(move.toIdx),
                priority: 300 + tacticalBonus + Math.min(directNetSac, 3) * 8 - oversizePenalty
            });
        } else if (bestExposedSac >= 1 && exposedNewlyHung && exposedIdx >= 0) {
            const oversizePenalty = Math.max(0, bestExposedSac - 3) * 4;
            sacEntries.push({
                move: move.uci,
                sacPawns: bestExposedSac,
                sacPiece: exposedType,
                sacKind: 'exposed',
                hungSquare: indexToSquare(exposedIdx),
                priority: 220 + tacticalBonus + Math.min(bestExposedSac, 3) * 8 - oversizePenalty
            });
        } else if (bestExposedSac >= 2 && exposedIdx >= 0) {
            const oversizePenalty = Math.max(0, bestExposedSac - 3) * 4;
            sacEntries.push({
                move: move.uci,
                sacPawns: bestExposedSac,
                sacPiece: exposedType,
                sacKind: 'hanging',
                hungSquare: indexToSquare(exposedIdx),
                priority: 120 + tacticalBonus + Math.min(bestExposedSac, 3) * 6 - oversizePenalty
            });
        } else {
            const overloadOrPin = findOverloadOrPinSac(
                move.afterBoard,
                activeColor,
                enemyColor,
                move.toIdx,
                move.capturedValue
            );
            if (overloadOrPin) {
                sacEntries.push({
                    move: move.uci,
                    sacPawns: overloadOrPin.sacPawns,
                    sacPiece: overloadOrPin.sacPiece,
                    sacKind: overloadOrPin.sacKind,
                    hungSquare: overloadOrPin.hungSquare,
                    priority: 165 + tacticalBonus + Math.min(overloadOrPin.sacPawns, 3) * 6
                });
            }
        }
    }

    const trimmed = selectBalancedSacCandidates(sacEntries, limit);
    const sacMap = new Map(trimmed.map(item => [item.move, item]));
    return { activeColor, sacMoves: trimmed.map(item => item.move), sacMap };
}

function findGreedyOpponentCaptureForSac(afterMoveFen, sacInfo) {
    const pos = generateLegalMovesFromFen(afterMoveFen);
    if (!pos || !pos.moves.length) return null;
    const captures = pos.moves.filter(m => m.capturedValue >= 1);
    if (!captures.length) return null;

    const targetSq = sacInfo?.hungSquare || '';
    const hungCaptures = targetSq
        ? captures.filter(m => indexToSquare(m.toIdx) === targetSq)
        : [];
    if (hungCaptures.length) {
        hungCaptures.sort((a, b) => (SAC_PIECE_VALUES[a.movedPiece.type] || 9) - (SAC_PIECE_VALUES[b.movedPiece.type] || 9));
        return hungCaptures[0];
    }

    captures.sort((a, b) => {
        const aGain = a.capturedValue - (SAC_PIECE_VALUES[a.movedPiece.type] || 0) * 0.1;
        const bGain = b.capturedValue - (SAC_PIECE_VALUES[b.movedPiece.type] || 0) * 0.1;
        return bGain - aGain;
    });
    return captures[0];
}

function getMoverScoreFromLocalLine(line, activeColor) {
    if (!line) return null;
    const povFactor = activeColor === 'b' ? -1 : 1;
    if (line.mate !== null && line.mate !== undefined && Number.isFinite(Number(line.mate))) {
        const whiteMate = Number(line.mate);
        return {
            type: 'mate',
            mate: whiteMate === 0 ? 0 : whiteMate * povFactor,
            whiteMate,
            cp: null,
            whiteCp: null
        };
    }
    const whiteCp = Number.isFinite(line.rawCp)
        ? line.rawCp
        : Number.isFinite(line.evaluation)
            ? Math.round(line.evaluation * 100)
            : null;
    if (whiteCp === null || !Number.isFinite(whiteCp)) return null;
    return { type: 'cp', cp: whiteCp * povFactor, whiteCp, mate: null, whiteMate: null };
}

function sortLocalSacMatches(matches, { mode, trapCheck }) {
    matches.sort((a, b) => {
        if (trapCheck) {
            const aTrap = a.trapMistake ? 1 : 0;
            const bTrap = b.trapMistake ? 1 : 0;
            if (aTrap !== bTrap) return bTrap - aTrap;
            if (aTrap && bTrap && b.trapGainCp !== a.trapGainCp) {
                return b.trapGainCp - a.trapGainCp;
            }
        }

        const aMate = a.mate !== null && a.mate > 0 ? 1 : 0;
        const bMate = b.mate !== null && b.mate > 0 ? 1 : 0;
        if (aMate !== bMate) return bMate - aMate;

        if (mode === 'pure') {
            const aRegainTier = a.regainedPawns >= a.sacPawns ? 0 : (a.regainedPawns > 0 ? 1 : 2);
            const bRegainTier = b.regainedPawns >= b.sacPawns ? 0 : (b.regainedPawns > 0 ? 1 : 2);
            if (aRegainTier !== bRegainTier) return aRegainTier - bRegainTier;
            if (b.moverEvalCp !== a.moverEvalCp) return b.moverEvalCp - a.moverEvalCp;
            return b.sacPawns - a.sacPawns;
        }

        if (mode === 'balanced') {
            const aScore = a.dropCp - (a.regainedPawns >= a.sacPawns ? 12 : (a.regainedPawns > 0 ? 6 : 0));
            const bScore = b.dropCp - (b.regainedPawns >= b.sacPawns ? 12 : (b.regainedPawns > 0 ? 6 : 0));
            if (aScore !== bScore) return aScore - bScore;
        }

        if (a.dropCp !== b.dropCp) return a.dropCp - b.dropCp;
        if (b.regainedPawns !== a.regainedPawns) return b.regainedPawns - a.regainedPawns;
        return b.sacPawns - a.sacPawns;
    });
}

function finalizeSacFinderCandidates(fen, lines, bestMoveHint, activeColor, sacMap, cfg, { skipSlice = false } = {}) {
    const mode = normalizeSacFinderMode(cfg?.mode);
    const trapCheck = Boolean(cfg?.trapCheck);
    const minAdvantageCp = Number.isFinite(Number(cfg?.minAdvantageCp)) ? Number(cfg.minAdvantageCp) : 1;
    const maxDropCp = mode === 'pure'
        ? null
        : (Number.isFinite(Number(cfg?.maxDropCp)) ? Number(cfg.maxDropCp) : (mode === 'strict' ? 15 : 35));
    const maxResults = Number.isInteger(Number(cfg?.maxResults)) ? Number(cfg.maxResults) : 4;

    const sorted = (Array.isArray(lines) ? lines : [])
        .filter(l => l && l.move)
        .sort((a, b) => (a.multipv || 999) - (b.multipv || 999));
    if (!sorted.length) return { candidates: [], reason: 'no_moves', mode, trapCheck };

    let anchorLine = sorted[0];
    let anchorScore = getMoverScoreFromLocalLine(anchorLine, activeColor);
    if (bestMoveHint) {
        const hinted = sorted.find(l => l.move === bestMoveHint);
        const hintedScore = getMoverScoreFromLocalLine(hinted, activeColor);
        const hintedBetter = hintedScore && (
            !anchorScore ||
            (hintedScore.type === 'mate' && hintedScore.mate > 0 && (anchorScore.type !== 'mate' || anchorScore.mate <= 0 || hintedScore.mate < anchorScore.mate)) ||
            (hintedScore.type === 'cp' && anchorScore.type === 'cp' && hintedScore.cp > anchorScore.cp)
        );
        if (hinted && hintedBetter) {
            anchorLine = hinted;
            anchorScore = hintedScore;
        }
    }

    if (!anchorScore) return { candidates: [], reason: 'no_score', mode, trapCheck };
    if (anchorScore.type === 'cp' && anchorScore.cp < minAdvantageCp) {
        return { candidates: [], reason: 'not_better_position', mode, trapCheck };
    }
    if (anchorScore.type === 'mate' && anchorScore.mate <= 0) {
        return { candidates: [], reason: 'not_better_position', mode, trapCheck };
    }

    const matches = [];
    const seen = new Set();
    for (const line of sorted) {
        if (!line.move || seen.has(line.move)) continue;
        const sacInfo = sacMap.get(line.move);
        if (!sacInfo) continue;
        seen.add(line.move);

        const score = getMoverScoreFromLocalLine(line, activeColor);
        if (!score) continue;

        let dropCp = 0;
        let evalPawns = 0;
        let evalLabel = '';
        if (score.type === 'mate') {
            if (score.mate <= 0) continue;
            if (mode !== 'pure' && anchorScore.type === 'mate' && anchorScore.mate > 0 && score.mate > anchorScore.mate + (mode === 'strict' ? 1 : 3)) continue;
            evalPawns = score.whiteMate > 0 ? 99 : -99;
            evalLabel = `#${Math.abs(score.mate)}`;
            dropCp = -500;
        } else {
            if (score.cp < minAdvantageCp) continue;
            if (anchorScore.type === 'mate' && anchorScore.mate > 0) {
                if (mode !== 'pure' || score.cp < 300) continue;
                dropCp = Math.max(0, 9900 - score.cp);
            } else {
                dropCp = Math.round(anchorScore.cp - score.cp);
                if (maxDropCp !== null && dropCp > maxDropCp) continue;
            }
            evalPawns = Number((score.whiteCp / 100).toFixed(2));
            evalLabel = `${evalPawns >= 0 ? '+' : ''}${evalPawns.toFixed(2)}`;
        }

        const pvList = Array.isArray(line.pv) ? line.pv.slice(0, 10) : [line.move];
        const tradeoff = fen
            ? analyzeSacPvTradeoff(fen, pvList, sacInfo)
            : { pvAccepted: false, dipPawns: 0, regainedPawns: 0, netTradePawns: 0, tradeKind: 'attack' };

        matches.push({
            move: line.move,
            sacPawns: sacInfo.sacPawns,
            sacPiece: sacInfo.sacPiece,
            sacKind: sacInfo.sacKind,
            hungSquare: sacInfo.hungSquare || '',
            dropCp,
            moverEvalCp: score.type === 'cp' ? score.cp : (9900 - score.mate * 10),
            evalCp: score.whiteCp ?? null,
            evalPawns,
            mate: score.type === 'mate' ? score.mate : null,
            evalLabel,
            pv: pvList.slice(0, 8),
            pvAccepted: tradeoff.pvAccepted,
            dipPawns: tradeoff.dipPawns,
            regainedPawns: tradeoff.regainedPawns,
            netTradePawns: tradeoff.netTradePawns,
            tradeKind: tradeoff.tradeKind,
            trapMistake: false,
            trapGainCp: 0,
            trapOppCapture: '',
            trapAfterEvalLabel: '',
            trapPunishMove: ''
        });
    }

    sortLocalSacMatches(matches, { mode, trapCheck });

    return {
        candidates: skipSlice ? matches : matches.slice(0, maxResults),
        reason: matches.length ? 'ok' : 'no_sac_keeps_eval',
        mode,
        trapCheck
    };
}

function sacFinderReasonMessage(reason) {
    if (reason === 'no_board_sacs') return 'No hanging pawn/piece sacrifices available';
    if (reason === 'not_better_position') return 'Need a positive evaluation (> +0.00)';
    if (reason === 'terminal') return 'Game position is terminal';
    return 'No sacrifice keeps eval > 0 in selected mode';
}

function buildSacFinderChip(cand, state) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ch-sac-finder-chip${sacFinderSelectedMove === cand.move ? ' is-active' : ''}`;
    const pieceLabel = SAC_PIECE_NAMES[cand.sacPiece] || '';
    const regainTag = Number(cand.regainedPawns) >= 1 ? '↺' : '';
    const trapTag = cand.trapMistake ? '⚡' : '';
    const sacLabel = `−${cand.sacPawns}${pieceLabel}${regainTag}${trapTag}`;
    const evalLabel = cand.evalLabel || (cand.mate ? `#${Math.abs(cand.mate)}` : `${Number(cand.evalPawns || 0) >= 0 ? '+' : ''}${Number(cand.evalPawns || 0).toFixed(2)}`);
    const hangKindText = cand.sacKind === 'overload'
        ? 'overload bait'
        : cand.sacKind === 'pin'
            ? 'soft-pin bait'
            : (cand.sacKind === 'exposed' || cand.sacKind === 'hanging' ? 'indirect hang' : 'direct sac');
    const tradeText = Number(cand.regainedPawns) >= 1
        ? ` · wins back ${cand.regainedPawns} mat after trade-off`
        : (cand.tradeKind === 'bait' ? ' · bait (capture loses)' : '');
    const trapText = cand.trapMistake && cand.trapOppCapture
        ? ` · TRAP: if ${fmtMoveArrow(cand.trapOppCapture)} (+${(cand.trapGainCp / 100).toFixed(2)} opp mistake) → play ${fmtMoveArrow(cand.trapPunishMove || '')} (${cand.trapAfterEvalLabel})`
        : '';
    const pvPreview = Array.isArray(cand.pv) && cand.pv.length > 1 ? ` · pv ${cand.pv.slice(0, 4).map(fmtMoveArrow).join(' ')}` : '';
    btn.title = `${fmtMoveArrow(cand.move)}: ${hangKindText} (${cand.sacPawns} ${pieceLabel || 'mat'})${tradeText}${trapText} · eval ${evalLabel}${pvPreview} (click to play)`;

    const moveEl = document.createElement('strong');
    moveEl.textContent = fmtMoveArrow(cand.move);
    const matEl = document.createElement('span');
    matEl.className = 'ch-sac-mat';
    matEl.textContent = sacLabel;
    const evalEl = document.createElement('span');
    evalEl.className = 'ch-sm-eval';
    evalEl.textContent = evalLabel;

    btn.append(moveEl, matEl, evalEl);
    btn.addEventListener('mouseenter', () => {
        sacFinderSelectedMove = cand.move;
        window.drawArrow?.('sacFinder', cand.move);
    });
    btn.addEventListener('mouseleave', () => {
        if (sacFinderSelectedMove === cand.move) {
            sacFinderSelectedMove = '';
            window.clearArrow?.('sacFinder');
        }
    });
    btn.addEventListener('click', async () => {
        const liveFen = getFEN();
        const scannedFen = state.fen || sacFinderCurrentFen;
        if (!liveFen || (scannedFen && liveFen !== scannedFen)) {
            renderSacFinderState({ fen: liveFen || '', status: 'Board changed — click Find again', candidates: [], sourceLabel: '' });
            return;
        }
        if ((liveFen.split(' ')[1] || 'w') !== getMyColor()) {
            window.showCustomModal?.('Wait for your turn', 'You can only play a sacrifice move on your turn.');
            return;
        }
        sacFinderSelectedMove = '';
        window.clearArrow?.('sacFinder');
        for (const chip of (window.chessHelperUi?.queryAll?.('.ch-sac-finder-chip') || [])) chip.disabled = true;
        try {
            await makeMove(cand.move);
        } finally {
            clearSacFinder();
        }
    });
    return btn;
}

function clearSacFinder() {
    if (sacFinderController) {
        sacFinderController.abort();
        sacFinderController = null;
    }
    sacFinderSelectedMove = '';
    window.clearArrow?.('sacFinder');
    const liveFen = getFEN() || '';
    renderSacFinderState({ fen: liveFen, status: liveFen ? 'Click Find for this turn' : 'Click Find to scan sacrifice moves', candidates: [], sourceLabel: '' });
}

function renderSacFinderState(state = sacFinderLastState) {
    sacFinderLastState = state;
    const uiGet = id => window.chessHelperUi?.getEl?.(id) || null;
    const card = uiGet('ch-sac-finder-card');
    const list = uiGet('ch-sac-finder-list');
    const sourceEl = uiGet('ch-sac-finder-source-label');
    const findBtn = uiGet('ch-btn-find-sacs');

    const dock = uiGet('ch-sac-finder-dock');
    const dockList = uiGet('ch-dock-sac-finder-list');
    const dockRange = uiGet('ch-dock-sac-finder-range');
    const dockFindBtn = uiGet('ch-dock-find-sacs');
    const dockClearBtn = uiGet('ch-dock-clear-sacs');
    if (!card && !dock) return;

    if (isAccessBlocked()) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    const cfg = getSacFinderConfig();
    const candidates = Array.isArray(state.candidates) ? state.candidates : [];
    if (window.chessHelperStreamerState) {
        window.chessHelperStreamerState.sacFinder = cfg.enabled ? {
            status: state.status || '',
            loading: Boolean(state.loading),
            candidates: candidates.slice(0, 4).map(c => ({
                move: c.move,
                sacPawns: Number(c.sacPawns || 0),
                sacPiece: c.sacPiece || '',
                evalLabel: c.evalLabel || '',
            })),
        } : null;
        window.syncStreamerCompanion?.();
    }
    if (!cfg.enabled) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    if (card) card.style.display = 'block';
    if (dock) dock.style.display = window.chessHelper?.streamerProof ? 'none' : 'block';
    const trapLabel = cfg.trapCheck ? ' · 1-step' : '';
    if (sourceEl) sourceEl.textContent = state.sourceLabel ? `· ${cfg.mode}${trapLabel} · ${state.sourceLabel}` : `· ${cfg.mode}${trapLabel}`;
    if (dockRange) dockRange.textContent = state.sourceLabel ? `SAC (${cfg.mode}${cfg.trapCheck ? '+1' : ''}) · ${state.sourceLabel}` : `SAC (${cfg.mode}${cfg.trapCheck ? '+1' : ''})`;

    if (findBtn) {
        findBtn.disabled = Boolean(state.loading);
        findBtn.textContent = state.loading ? 'Scanning…' : 'Find';
    }
    if (dockFindBtn) {
        dockFindBtn.disabled = Boolean(state.loading);
        dockFindBtn.textContent = state.loading ? 'Scanning…' : 'Find Sac';
    }

    if (candidates.length && !sacFinderSelectedMove) {
        sacFinderSelectedMove = candidates[0].move;
        window.drawArrow?.('sacFinder', candidates[0].move);
    }

    if (list) {
        list.replaceChildren();
        if (!candidates.length) {
            const item = document.createElement('span');
            item.className = 'ch-soft-mistakes-status';
            item.textContent = state.status || 'Click Find to scan sacrifice moves';
            list.appendChild(item);
        } else {
            for (const cand of candidates) list.appendChild(buildSacFinderChip(cand, state));
        }
    }

    if (dockList) {
        dockList.replaceChildren();
        const isIdlePrompt = !state.loading && !candidates.length && (!state.status || /^Click Find /i.test(state.status));
        if (dockClearBtn) {
            dockClearBtn.style.display = (!isIdlePrompt && !state.loading) ? 'inline-block' : 'none';
        }
        if (candidates.length) {
            for (const cand of candidates) dockList.appendChild(buildSacFinderChip(cand, state));
        } else if (!isIdlePrompt && state.status) {
            const item = document.createElement('span');
            item.className = 'ch-soft-mistakes-status';
            item.textContent = state.status;
            dockList.appendChild(item);
        }
    }
}

function refreshSacFinderCard() {
    renderSacFinderState(sacFinderLastState);
}

function syncSacFinderForFen(fen) {
    if (!fen) {
        sacFinderCurrentFen = '';
        sacFinderSelectedMove = '';
        if (sacFinderController) sacFinderController.abort();
        sacFinderController = null;
        window.clearArrow?.('sacFinder');
        renderSacFinderState({ fen: '', status: 'Click Find to scan sacrifice moves', candidates: [], sourceLabel: '' });
        return;
    }
    if (fen === sacFinderCurrentFen) {
        refreshSacFinderCard();
        return;
    }
    sacFinderCurrentFen = fen;
    sacFinderSelectedMove = '';
    if (sacFinderController) sacFinderController.abort();
    sacFinderController = null;
    window.clearArrow?.('sacFinder');
    renderSacFinderState({ fen, status: 'Click Find for this turn', candidates: [], sourceLabel: '' });
}

function fetchMujahiSacFinder(fen, cfg, signal, scanId = '') {
    const baseUrl = getMujahiBaseUrl();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(localEngineAbortError()); return; }
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            reject(new Error('Extension runtime bridge unavailable.'));
            return;
        }
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            reject(localEngineAbortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        chrome.runtime.sendMessage({
            type: 'MUJAHI_SAC_FINDER',
            baseUrl,
            fen,
            mode: cfg.mode,
            maxDropCp: cfg.maxDropCp,
            minAdvantageCp: cfg.minAdvantageCp,
            maxResults: cfg.maxResults,
            trapCheck: Boolean(cfg.trapCheck),
            timeoutMs: getCloudRequestTimeoutMs(60000),
            licenseKey: getActiveLicenseKey(),
            installId: getInstallId(),
            ...(scanId ? { scanId } : {})
        }, (res) => {
            signal?.removeEventListener('abort', onAbort);
            if (settled || signal?.aborted) return;
            settled = true;
            const lastErr = chrome.runtime.lastError;
            if (lastErr) { reject(new Error(lastErr.message)); return; }
            if (!res?.ok) {
                const err = new Error(res?.error || 'MUJAHI sac finder failed');
                err.status = Number(res?.status) || 0;
                err.code = res?.code || '';
                reject(err);
                return;
            }
            if (res.payload?.quota) syncQuotaFromMujahi(res.payload.quota);
            resolve(res.payload);
        });
    });
}

async function applyLocalWasmTrapCheckToCandidates(fen, activeColor, candidates, sacMap, signal) {
    const limit = Math.min(6, candidates.length);
    for (let i = 0; i < limit; i++) {
        if (signal?.aborted) throw localEngineAbortError();
        const cand = candidates[i];
        const sacInfo = sacMap.get(cand.move);
        const afterOurFen = applyUciMoveToSacFen(fen, cand.move);
        if (!afterOurFen) continue;

        const oppCap = findGreedyOpponentCaptureForSac(afterOurFen, sacInfo);
        if (!oppCap) continue;

        const afterOppCapFen = applyUciMoveToSacFen(afterOurFen, oppCap.uci);
        if (!afterOppCapFen) continue;

        const trapRes = await runLocalWasmMultiPv(afterOppCapFen, { depth: 10, multiPv: 1, signal });
        if (!trapRes || trapRes.terminal) continue;

        const topLine = trapRes.lines?.[0];
        const afterScore = getMoverScoreFromLocalLine(topLine, activeColor);
        if (!afterScore) continue;

        const punishMove = topLine?.move || trapRes.bestmove || '';
        let trapGainCp = 0;
        let trapAfterEvalLabel = '';
        let clearlyWinningAfterTake = false;

        if (afterScore.type === 'mate') {
            if (afterScore.mate > 0) {
                clearlyWinningAfterTake = true;
                trapAfterEvalLabel = `#${Math.abs(afterScore.mate)}`;
                if (cand.mate !== null && cand.mate > 0) {
                    trapGainCp = Math.max(0, (cand.mate - afterScore.mate) * 150);
                } else {
                    trapGainCp = Math.max(200, 9900 - (cand.moverEvalCp || 0));
                }
            } else {
                trapAfterEvalLabel = `-#${Math.abs(afterScore.mate)}`;
            }
        } else {
            const whitePawns = Number((afterScore.whiteCp / 100).toFixed(2));
            trapAfterEvalLabel = `${whitePawns >= 0 ? '+' : ''}${whitePawns.toFixed(2)}`;
            clearlyWinningAfterTake = afterScore.cp >= 50;
            if (cand.mate === null || cand.mate <= 0) {
                trapGainCp = Math.round(afterScore.cp - cand.moverEvalCp);
            }
        }

        cand.trapOppCapture = oppCap.uci;
        cand.trapGainCp = Math.max(0, trapGainCp);
        cand.trapAfterEvalLabel = trapAfterEvalLabel;
        cand.trapPunishMove = punishMove;
        cand.trapMistake = clearlyWinningAfterTake && cand.trapGainCp >= 50;
    }
    return candidates;
}

async function runLocalWasmSacFinder(fen, cfg, signal) {
    const { activeColor, sacMoves, sacMap } = findBoardSacrificeCandidates(fen, { limit: 22 });
    if (!sacMoves.length) {
        return { candidates: [], reason: 'no_board_sacs', sourceLabel: 'SF19 Local' };
    }
    const cachedBest = engineAnalysisCache.get(fen);
    let bestMoveHint = cachedBest?.move || null;
    let bestBaselineScore = cachedBest ? getMoverScoreFromLocalLine(cachedBest, activeColor) : null;

    if (!bestMoveHint || !bestBaselineScore) {
        const baseline = await runLocalWasmMultiPv(fen, { depth: 8, multiPv: 1, signal });
        if (baseline?.terminal) {
            return { candidates: [], reason: 'terminal', sourceLabel: 'SF19 Local' };
        }
        const topLine = baseline?.lines?.[0];
        bestMoveHint = topLine?.move || baseline?.bestmove || null;
        bestBaselineScore = getMoverScoreFromLocalLine(topLine, activeColor);
    }

    if (bestBaselineScore) {
        if (bestBaselineScore.type === 'cp' && bestBaselineScore.cp < cfg.minAdvantageCp - 30) {
            return { candidates: [], reason: 'not_better_position', sourceLabel: 'SF19 Local' };
        }
        if (bestBaselineScore.type === 'mate' && bestBaselineScore.mate <= 0) {
            return { candidates: [], reason: 'not_better_position', sourceLabel: 'SF19 Local' };
        }
    }

    const searchMoves = bestMoveHint && !sacMap.has(bestMoveHint)
        ? [bestMoveHint, ...sacMoves]
        : [...sacMoves];
    const stage2 = await runLocalWasmMultiPv(fen, {
        depth: 12,
        multiPv: searchMoves.length,
        searchMoves,
        signal
    });
    if (stage2?.terminal) {
        return { candidates: [], reason: 'terminal', sourceLabel: 'SF19 Local' };
    }
    const out = finalizeSacFinderCandidates(
        fen,
        stage2?.lines || [],
        bestMoveHint,
        activeColor,
        sacMap,
        cfg,
        { skipSlice: Boolean(cfg.trapCheck) }
    );
    if (cfg.trapCheck && out.candidates.length) {
        await applyLocalWasmTrapCheckToCandidates(fen, activeColor, out.candidates, sacMap, signal);
        sortLocalSacMatches(out.candidates, { mode: out.mode, trapCheck: true });
        out.candidates = out.candidates.slice(0, cfg.maxResults || 4);
    }
    return { ...out, sourceLabel: 'SF19 Local' };
}

async function runLocalWasmSacFinderWithRetry(fen, cfg, signal) {
    return runLocalWasmTaskWithRecovery(() => runLocalWasmSacFinder(fen, cfg, signal), signal);
}

async function findSacFinder() {
    if (isAccessBlocked()) { refreshSacFinderCard(); return; }
    const cfg = getSacFinderConfig();
    if (!cfg.enabled) { refreshSacFinderCard(); return; }
    const fen = getFEN();
    if (!fen) {
        renderSacFinderState({ fen: '', status: 'Open a live board first', candidates: [], sourceLabel: '' });
        return;
    }

    sacFinderCurrentFen = fen;
    sacFinderSelectedMove = '';
    window.clearArrow?.('sacFinder');

    const provider = getEngineProvider();
    const useCloud = shouldUseCloudFor('sacFinder');
    const cacheKey = `${useCloud ? 'cloud' : provider}|${fen}|${cfg.mode}|${cfg.maxDropCp}|${cfg.minAdvantageCp}|${cfg.maxResults}|${Boolean(cfg.trapCheck)}`;
    const cached = sacFinderCache.get(cacheKey);
    if (cached) {
        renderSacFinderState({ fen, ...cached });
        return;
    }

    if (useCloud && !checkFreemiumLimit({ reserveBonus: false })) {
        return;
    }

    if (sacFinderController) sacFinderController.abort();
    const controller = new AbortController();
    sacFinderController = controller;
    renderSacFinderState({
        fen,
        loading: true,
        status: useCloud ? 'Scanning Cloud (1/3)…' : 'Scanning sacrifices…',
        candidates: [],
        sourceLabel: ''
    });

    try {
        let result = null;
        if (useCloud) {
            const scanId = createCloudScanId('sac');
            try {
                const payload = await runCloudWithRetry(
                    'sac-finder',
                    () => fetchMujahiSacFinder(fen, cfg, controller.signal, scanId),
                    {
                        maxAttempts: 3,
                        signal: controller.signal,
                        onAttempt: (attempt) => {
                            if (attempt > 1 && getFEN() === fen) {
                                renderSacFinderState({
                                    fen,
                                    loading: true,
                                    status: `Retrying Cloud (${attempt}/3)…`,
                                    candidates: [],
                                    sourceLabel: ''
                                });
                            }
                        }
                    }
                );
                recordCloudToolMoveUsage(payload?.quota);
                result = {
                    candidates: Array.isArray(payload?.candidates) ? payload.candidates : [],
                    reason: payload?.reason || 'ok',
                    sourceLabel: 'Cloud SF19'
                };
            } catch (apiErr) {
                if (apiErr?.name === 'AbortError' || controller.signal.aborted) return;
                if (isTerminalCloudError(apiErr)) {
                    handleMujahiError(apiErr);
                    throw apiErr;
                }
                if (getFEN() === fen) {
                    renderSacFinderState({
                        fen,
                        loading: true,
                        status: 'Cloud failed (3/3) — falling back to Local WASM…',
                        candidates: [],
                        sourceLabel: ''
                    });
                }
                result = await runLocalWasmSacFinderWithRetry(fen, cfg, controller.signal);
            }
        } else {
            result = await runLocalWasmSacFinderWithRetry(fen, cfg, controller.signal);
        }

        if (controller.signal.aborted || getFEN() !== fen) return;
        const nextState = result.candidates.length
            ? { fen, loading: false, candidates: result.candidates, status: '', sourceLabel: result.sourceLabel }
            : { fen, loading: false, candidates: [], status: sacFinderReasonMessage(result.reason), sourceLabel: result.sourceLabel };

        setBoundedCache(sacFinderCache, cacheKey, nextState, 120);
        renderSacFinderState(nextState);
    } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        if (getFEN() === fen) {
            renderSacFinderState({
                fen,
                loading: false,
                candidates: [],
                status: err?.message || 'Scan failed — try again',
                sourceLabel: ''
            });
        }
    } finally {
        if (sacFinderController === controller) sacFinderController = null;
    }
}

// --- MOVELAB (ON-DEMAND SINGLE-MOVE ANALYZER) ---
function getMoveLabConfig() {
    const cfg = window.chessHelper || {};
    const rawD15 = cfg.arrows?.d15?.depth ?? localStorage.getItem('ch_depth_d15');
    const parsedDepth = Number.parseInt(rawD15, 10);
    const depth = Math.max(1, Math.min(getMaxAllowedLocalDepth(), Number.isFinite(parsedDepth) ? parsedDepth : 15));
    return {
        enabled: cfg.masterToggle !== false && !!cfg.superModeEnabled && !!cfg.superModeFeatures?.moveLab,
        depth
    };
}

function formatMoveLabEvalLabel({ whiteCp = null, whiteMate = null } = {}) {
    if (whiteMate !== null && whiteMate !== undefined && Number.isFinite(Number(whiteMate))) {
        const m = Number(whiteMate);
        if (m > 0) return `+M${m}`;
        if (m < 0) return `-M${Math.abs(m)}`;
        return '0.00';
    }
    if (whiteCp === null || whiteCp === undefined || !Number.isFinite(Number(whiteCp))) return '—';
    const pawns = Number(whiteCp) / 100;
    const rounded = Math.abs(pawns) < 0.005 ? 0 : pawns;
    return `${rounded >= 0 ? '+' : '-'}${Math.abs(rounded).toFixed(2)}`;
}

function buildSanForLegalMove(board, activeColor, move, allMoves) {
    const enemyColor = activeColor === 'w' ? 'b' : 'w';
    const givesCheck = isKingInCheckOnBoard(move.afterBoard, enemyColor);
    const toSq = indexToSquare(move.toIdx);
    const fromSq = indexToSquare(move.fromIdx);
    const fromFile = fromSq[0];
    const fromRank = fromSq[1];
    const isCapture = move.capturedValue > 0 || (board[move.toIdx] && board[move.toIdx].color === enemyColor);

    let base = '';
    if (move.movedPiece.type === 'k' && Math.abs((move.fromIdx % 8) - (move.toIdx % 8)) === 2) {
        base = (move.toIdx % 8) === 6 ? 'O-O' : 'O-O-O';
    } else if (move.movedPiece.type === 'p') {
        const promoSuffix = move.promo ? `=${move.promo.toUpperCase()}` : '';
        base = isCapture ? `${fromFile}x${toSq}${promoSuffix}` : `${toSq}${promoSuffix}`;
    } else {
        const letter = move.movedPiece.type.toUpperCase();
        const others = (allMoves || []).filter(m =>
            m !== move &&
            m.movedPiece.type === move.movedPiece.type &&
            m.toIdx === move.toIdx
        );
        let disambig = '';
        if (others.length) {
            const sameFile = others.some(m => (m.fromIdx % 8) === (move.fromIdx % 8));
            const sameRank = others.some(m => Math.floor(m.fromIdx / 8) === Math.floor(move.fromIdx / 8));
            if (!sameFile) disambig = fromFile;
            else if (!sameRank) disambig = fromRank;
            else disambig = `${fromFile}${fromRank}`;
        }
        base = `${letter}${disambig}${isCapture ? 'x' : ''}${toSq}`;
    }

    return `${base}${givesCheck ? '+' : ''}`;
}

function normalizeSanMatchToken(text, { stripCaptures = false } = {}) {
    let s = String(text || '').trim().replace(/\s+/g, '');
    s = s.replace(/[+#!?]+$/g, '');
    s = s.replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O');
    if (stripCaptures) s = s.replace(/x/gi, '');
    return s;
}

function resolveMoveLabInput(fen, rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return { ok: false, error: 'Enter a move first (e.g. Nf3 or g1f3).' };

    const pos = generateLegalMovesFromFen(fen);
    if (!pos) return { ok: false, error: 'Could not read board position.' };
    if (!pos.moves.length) return { ok: false, error: 'No legal moves in this position.' };

    const withSan = pos.moves.map(m => ({
        move: m,
        uci: m.uci,
        san: buildSanForLegalMove(pos.board, pos.activeColor, m, pos.moves)
    }));

    // 1. Direct UCI match (accepts e2-e4, g1f3, e7e8=q, e7e8q)
    const uciCandidate = trimmed.toLowerCase().replace(/[\s\-=+#!?]/g, '');
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uciCandidate)) {
        const uciMatch = withSan.find(entry => entry.uci === uciCandidate);
        if (uciMatch) return { ok: true, uci: uciMatch.uci, san: uciMatch.san, afterFen: applyUciMoveToSacFen(fen, uciMatch.uci) };
    }

    // 2. Exact case-sensitive SAN match (with and without 'x')
    const sanExact = normalizeSanMatchToken(trimmed, { stripCaptures: false });
    const sanNoCap = normalizeSanMatchToken(trimmed, { stripCaptures: true });

    const exactMatches = withSan.filter(entry => normalizeSanMatchToken(entry.san) === sanExact);
    if (exactMatches.length === 1) {
        return { ok: true, uci: exactMatches[0].uci, san: exactMatches[0].san, afterFen: applyUciMoveToSacFen(fen, exactMatches[0].uci) };
    }

    const noCapExactMatches = withSan.filter(entry => normalizeSanMatchToken(entry.san, { stripCaptures: true }) === sanNoCap);
    if (noCapExactMatches.length === 1) {
        return { ok: true, uci: noCapExactMatches[0].uci, san: noCapExactMatches[0].san, afterFen: applyUciMoveToSacFen(fen, noCapExactMatches[0].uci) };
    }

    // 3. Case-insensitive SAN match (handles nf3, o-o, exd5, qh5)
    const lowerSanExact = sanExact.toLowerCase();
    const lowerSanNoCap = sanNoCap.toLowerCase();
    const ciMatches = withSan.filter(entry => {
        const a = normalizeSanMatchToken(entry.san).toLowerCase();
        const b = normalizeSanMatchToken(entry.san, { stripCaptures: true }).toLowerCase();
        return a === lowerSanExact || b === lowerSanNoCap;
    });
    if (ciMatches.length === 1) {
        return { ok: true, uci: ciMatches[0].uci, san: ciMatches[0].san, afterFen: applyUciMoveToSacFen(fen, ciMatches[0].uci) };
    }
    if (ciMatches.length > 1) {
        const suggestions = ciMatches.slice(0, 3).map(e => e.san.replace(/[+]+$/, '')).join(' or ');
        return { ok: false, error: `Ambiguous move — try ${suggestions}` };
    }

    return { ok: false, error: `Illegal or unknown move "${trimmed}"` };
}

function getSanForUciOnFen(fen, uci) {
    if (!fen || !uci) return fmtMoveArrow(uci);
    const pos = generateLegalMovesFromFen(fen);
    if (!pos) return fmtMoveArrow(uci);
    const found = pos.moves.find(m => m.uci === uci);
    return found ? buildSanForLegalMove(pos.board, pos.activeColor, found, pos.moves) : fmtMoveArrow(uci);
}

function renderMoveLabState(state = moveLabLastState) {
    moveLabLastState = state;
    const uiGet = id => window.chessHelperUi?.getEl?.(id) || null;
    const card = uiGet('ch-move-lab-card');
    const resultEl = uiGet('ch-move-lab-result');
    const depthEl = uiGet('ch-move-lab-depth-label');
    const runBtn = uiGet('ch-btn-move-lab-run');
    const clearBtn = uiGet('ch-btn-clear-move-lab');

    const dock = uiGet('ch-move-lab-dock');
    const dockResultEl = uiGet('ch-dock-move-lab-result');
    const dockRangeEl = uiGet('ch-dock-move-lab-range');
    const dockRunBtn = uiGet('ch-dock-move-lab-run');
    const dockClearBtn = uiGet('ch-dock-clear-move-lab');
    if (!card && !dock) return;

    if (isAccessBlocked()) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    const cfg = getMoveLabConfig();
    const res = state.result || null;

    if (window.chessHelperStreamerState) {
        window.chessHelperStreamerState.moveLab = cfg.enabled ? {
            status: state.status || '',
            loading: Boolean(state.loading),
            depth: res?.depth || cfg.depth,
            move: res?.move || '',
            san: res?.san || '',
            opponentReply: res?.opponentReply || '',
            replySan: res?.replySan || '',
            evalLabel: res?.evalLabel || '',
        } : null;
        window.syncStreamerCompanion?.();
    }

    if (!cfg.enabled) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    if (card) card.style.display = 'block';
    if (dock) dock.style.display = window.chessHelper?.streamerProof ? 'none' : 'block';

    const shownDepth = res?.depth || cfg.depth;
    if (depthEl) {
        depthEl.textContent = state.sourceLabel ? `D${shownDepth} · ${state.sourceLabel}` : `D${shownDepth}`;
    }
    if (dockRangeEl) {
        dockRangeEl.textContent = state.sourceLabel ? `MOVELAB · D${shownDepth} · ${state.sourceLabel}` : `MOVELAB · D${shownDepth}`;
    }

    if (runBtn) {
        runBtn.disabled = Boolean(state.loading);
        runBtn.textContent = state.loading ? '…' : 'Go';
    }
    if (dockRunBtn) {
        dockRunBtn.disabled = Boolean(state.loading);
        dockRunBtn.textContent = state.loading ? '…' : 'Go';
    }

    const hasOutput = Boolean(res || state.isError || (state.status && !/^Enter /i.test(state.status) && !state.loading));
    if (clearBtn) clearBtn.style.display = hasOutput ? 'inline-block' : 'none';
    if (dockClearBtn) dockClearBtn.style.display = hasOutput ? 'inline-block' : 'none';

    if (res && res.move) {
        window.drawArrow?.('moveLab', res.move);
        if (res.opponentReply) window.drawArrow?.('moveLabReply', res.opponentReply);
        else window.clearArrow?.('moveLabReply');
    }

    const buildOutputNodes = () => {
        const nodes = [];
        if (res && res.found) {
            const evalPill = document.createElement('span');
            const myColor = getMyColor();
            let toneClass = '';
            if (res.mate !== null && res.mate !== undefined && Number.isFinite(Number(res.mate))) {
                const m = Number(res.mate);
                const goodForMe = myColor === 'w' ? m > 0 : m < 0;
                if (m !== 0) toneClass = goodForMe ? 'is-positive' : 'is-negative';
            } else if (Number.isFinite(Number(res.evalCp))) {
                const cpForMe = myColor === 'w' ? Number(res.evalCp) : -Number(res.evalCp);
                if (cpForMe >= 25) toneClass = 'is-positive';
                else if (cpForMe <= -25) toneClass = 'is-negative';
            }
            evalPill.className = `ch-move-lab-eval-pill${toneClass ? ` ${toneClass}` : ''}`;
            const winPart = Number.isFinite(Number(res.moverWinPercent)) ? ` · ${res.moverWinPercent}%` : '';
            evalPill.textContent = `${res.san || fmtMoveArrow(res.move)} ${res.evalLabel}${winPart}`;
            const pvText = Array.isArray(res.pv) && res.pv.length ? ` · PV: ${res.pv.slice(0, 6).map(fmtMoveArrow).join(' ')}` : '';
            evalPill.title = `Depth ${res.depth || cfg.depth} · Eval ${res.evalLabel}${winPart}${pvText}`;
            nodes.push(evalPill);

            if (res.opponentReply) {
                const replyPill = document.createElement('span');
                replyPill.className = 'ch-move-lab-reply-pill';
                replyPill.textContent = `vs ${res.replySan || fmtMoveArrow(res.opponentReply)}`;
                replyPill.title = `Best opponent reply: ${res.replySan || res.opponentReply} (${fmtMoveArrow(res.opponentReply)})`;
                nodes.push(replyPill);
            } else if (res.afterMateText) {
                const replyPill = document.createElement('span');
                replyPill.className = 'ch-move-lab-reply-pill';
                replyPill.textContent = res.afterMateText;
                nodes.push(replyPill);
            }
            return nodes;
        }
        if (state.status) {
            const msg = document.createElement('span');
            msg.className = state.isError ? 'ch-move-lab-error' : 'ch-soft-mistakes-status';
            msg.textContent = state.status;
            nodes.push(msg);
        }
        return nodes;
    };

    if (resultEl) {
        resultEl.replaceChildren();
        const nodes = buildOutputNodes();
        if (nodes.length) {
            for (const n of nodes) resultEl.appendChild(n);
        } else {
            const msg = document.createElement('span');
            msg.className = 'ch-soft-mistakes-status';
            msg.textContent = 'Enter a move (e.g. Nf3, exd5, O-O, g1f3)';
            resultEl.appendChild(msg);
        }
    }

    if (dockResultEl) {
        dockResultEl.replaceChildren();
        const isIdlePrompt = !res && !state.loading && !state.isError && (!state.status || /^Enter /i.test(state.status));
        if (!isIdlePrompt) {
            for (const n of buildOutputNodes()) dockResultEl.appendChild(n);
        }
    }
}

function refreshMoveLabCard() {
    renderMoveLabState(moveLabLastState);
}

function clearMoveLab(clearInput = false) {
    if (moveLabController) {
        moveLabController.abort();
        moveLabController = null;
    }
    window.clearArrow?.('moveLab');
    window.clearArrow?.('moveLabReply');
    if (clearInput) {
        const i1 = window.chessHelperUi?.getEl?.('ch-move-lab-input');
        const i2 = window.chessHelperUi?.getEl?.('ch-dock-move-lab-input');
        if (i1) i1.value = '';
        if (i2) i2.value = '';
    }
    const cfg = getMoveLabConfig();
    const liveFen = getFEN() || '';
    renderMoveLabState({
        fen: liveFen,
        loading: false,
        status: liveFen ? `Enter a move (D${cfg.depth})` : 'Open a live board first',
        result: null,
        sourceLabel: ''
    });
}

function syncMoveLabForFen(fen) {
    const cfg = getMoveLabConfig();
    if (!fen) {
        moveLabCurrentFen = '';
        if (moveLabController) moveLabController.abort();
        moveLabController = null;
        window.clearArrow?.('moveLab');
        window.clearArrow?.('moveLabReply');
        renderMoveLabState({ fen: '', loading: false, status: 'Open a live board first', result: null, sourceLabel: '' });
        return;
    }
    if (fen === moveLabCurrentFen) {
        refreshMoveLabCard();
        return;
    }
    moveLabCurrentFen = fen;
    if (moveLabController) moveLabController.abort();
    moveLabController = null;
    window.clearArrow?.('moveLab');
    window.clearArrow?.('moveLabReply');
    renderMoveLabState({
        fen,
        loading: false,
        status: `Enter a move (D${cfg.depth})`,
        result: null,
        sourceLabel: ''
    });
}

function fetchMujahiMoveLab(fen, uci, depth, signal, scanId = '') {
    const baseUrl = getMujahiBaseUrl();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(localEngineAbortError()); return; }
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            reject(new Error('Extension runtime bridge unavailable.'));
            return;
        }
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            reject(localEngineAbortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        chrome.runtime.sendMessage({
            type: 'MUJAHI_MOVE_LAB',
            baseUrl,
            fen,
            move: uci,
            depth,
            timeoutMs: getCloudRequestTimeoutMs(45000),
            licenseKey: getActiveLicenseKey(),
            installId: getInstallId(),
            ...(scanId ? { scanId } : {})
        }, (res) => {
            signal?.removeEventListener('abort', onAbort);
            if (settled || signal?.aborted) return;
            settled = true;
            const lastErr = chrome.runtime.lastError;
            if (lastErr) { reject(new Error(lastErr.message)); return; }
            if (!res?.ok) {
                const err = new Error(res?.error || 'MUJAHI MoveLab failed');
                err.status = Number(res?.status) || 0;
                err.code = res?.code || '';
                reject(err);
                return;
            }
            if (res.payload?.quota) syncQuotaFromMujahi(res.payload.quota);
            resolve(res.payload);
        });
    });
}

async function runLocalWasmMoveLab(fen, resolved, depth, signal) {
    const activeColor = (fen.split(/\s+/)[1] || 'w') === 'b' ? 'b' : 'w';
    const res = await runLocalWasmMultiPv(fen, {
        depth,
        multiPv: 1,
        searchMoves: [resolved.uci],
        signal
    });
    if (res?.terminal) {
        return { found: false, reason: 'terminal', sourceLabel: 'SF19 Local' };
    }
    const lines = Array.isArray(res?.lines) ? res.lines : [];
    const line = lines.find(l => l && l.move === resolved.uci) || lines[0];
    if (!line || (line.move && line.move !== resolved.uci)) {
        return { found: false, reason: 'illegal_move', sourceLabel: 'SF19 Local' };
    }

    const pv = Array.isArray(line.pv) && line.pv.length ? line.pv.slice(0, 8) : [resolved.uci];
    let opponentReply = pv[1] || null;
    if (!opponentReply && resolved.afterFen) {
        const afterPos = generateLegalMovesFromFen(resolved.afterFen);
        if (afterPos && afterPos.moves.length) {
            const replyRes = await runLocalWasmMultiPv(resolved.afterFen, {
                depth: Math.max(4, Math.min(8, depth)),
                multiPv: 1,
                signal
            });
            const replyLine = replyRes?.lines?.[0];
            const replyMove = replyLine?.move || replyRes?.bestmove || null;
            if (replyMove) {
                opponentReply = replyMove;
                if (Array.isArray(replyLine?.pv) && replyLine.pv.length) {
                    pv.push(...replyLine.pv.slice(0, 7));
                } else {
                    pv.push(replyMove);
                }
            }
        }
    }

    const whiteCp = Number.isFinite(line.rawCp)
        ? line.rawCp
        : (Number.isFinite(line.evaluation) ? Math.round(line.evaluation * 100) : null);
    const whiteMate = line.mate !== null && line.mate !== undefined && Number.isFinite(Number(line.mate))
        ? Number(line.mate)
        : null;
    const whiteWin = computeWhiteWinPercent({ rawCp: whiteCp, evaluation: line.evaluation, mate: whiteMate });
    const moverWinPercent = whiteWin !== null ? Math.round(activeColor === 'w' ? whiteWin : 100 - whiteWin) : null;

    return {
        found: true,
        move: resolved.uci,
        san: resolved.san,
        opponentReply,
        replySan: opponentReply && resolved.afterFen ? getSanForUciOnFen(resolved.afterFen, opponentReply) : '',
        evalCp: whiteCp,
        mate: whiteMate,
        evalLabel: formatMoveLabEvalLabel({ whiteCp, whiteMate }),
        moverWinPercent,
        depth: Number(line.depth) || depth,
        pv: pv.slice(0, 8),
        sourceLabel: 'SF19 Local'
    };
}

async function runLocalWasmMoveLabWithRetry(fen, resolved, depth, signal) {
    return runLocalWasmTaskWithRecovery(() => runLocalWasmMoveLab(fen, resolved, depth, signal), signal);
}

async function runHostedMoveLab(fen, resolved, depth, signal) {
    const afterFen = resolved.afterFen || applyUciMoveToSacFen(fen, resolved.uci);
    if (!afterFen) throw new Error('Could not apply move to board.');
    const activeColor = (fen.split(/\s+/)[1] || 'w') === 'b' ? 'b' : 'w';
    const hostedDepth = Math.min(15, Math.max(1, depth - 1));
    const url = `https://stockfish.online/api/s/v2.php?fen=${encodeURIComponent(afterFen)}&depth=${hostedDepth}`;
    const data = await fetchJsonWithRetry(url, signal ? { signal } : {}, `MoveLab depth ${hostedDepth}`);
    if (!data?.success) {
        throw new Error(data?.data || 'Hosted engine failed for this move.');
    }

    const bestParts = typeof data.bestmove === 'string' ? data.bestmove.trim().split(/\s+/) : [];
    const oppReplyRaw = bestParts[1] && bestParts[1] !== '(none)' ? bestParts[1] : null;
    const rawEval = data.evaluation ?? data.eval ?? data.score;
    const numEval = rawEval === null || rawEval === undefined || rawEval === '' ? null : Number(rawEval);
    const whiteCp = Number.isFinite(numEval) ? Math.round(numEval * 100) : null;
    const rawMate = data.mate;
    const whiteMate = rawMate === null || rawMate === undefined || rawMate === '' || rawMate === 'null' ? null : Number(rawMate);
    const contStr = typeof data.continuation === 'string' ? data.continuation.trim() : '';
    const contList = contStr ? contStr.split(/\s+/).filter(Boolean) : [];
    const opponentReply = oppReplyRaw || contList[0] || null;
    const pv = [resolved.uci, ...(opponentReply ? (contList[0] === opponentReply ? contList : [opponentReply, ...contList]) : contList)].slice(0, 8);
    const whiteWin = computeWhiteWinPercent({ rawCp: whiteCp, evaluation: numEval, mate: whiteMate });
    const moverWinPercent = whiteWin !== null ? Math.round(activeColor === 'w' ? whiteWin : 100 - whiteWin) : null;

    return {
        found: true,
        move: resolved.uci,
        san: resolved.san,
        opponentReply,
        replySan: opponentReply ? getSanForUciOnFen(afterFen, opponentReply) : '',
        evalCp: whiteCp,
        mate: Number.isFinite(whiteMate) ? whiteMate : null,
        evalLabel: formatMoveLabEvalLabel({ whiteCp, whiteMate: Number.isFinite(whiteMate) ? whiteMate : null }),
        moverWinPercent,
        depth: Number(data.depth) || depth,
        pv,
        sourceLabel: 'Hosted SF'
    };
}

async function analyzeMoveLab(rawInput) {
    if (isAccessBlocked()) { refreshMoveLabCard(); return; }
    const cfg = getMoveLabConfig();
    if (!cfg.enabled) { refreshMoveLabCard(); return; }
    const fen = getFEN();
    if (!fen) {
        renderMoveLabState({ fen: '', loading: false, isError: true, status: 'Open a live board first', result: null, sourceLabel: '' });
        return;
    }

    moveLabCurrentFen = fen;
    const resolved = resolveMoveLabInput(fen, rawInput);
    if (!resolved.ok) {
        window.clearArrow?.('moveLab');
        window.clearArrow?.('moveLabReply');
        renderMoveLabState({
            fen,
            loading: false,
            isError: true,
            status: resolved.error,
            result: null,
            sourceLabel: ''
        });
        return;
    }

    // Immediate visual preview of the entered move while the engine calculates
    window.drawArrow?.('moveLab', resolved.uci);
    window.clearArrow?.('moveLabReply');

    // Check immediate checkmate / stalemate after the move before spinning the engine
    if (resolved.afterFen) {
        const afterPos = generateLegalMovesFromFen(resolved.afterFen);
        if (afterPos && afterPos.moves.length === 0) {
            const oppColor = afterPos.activeColor;
            const ourColor = oppColor === 'w' ? 'b' : 'w';
            const isMate = isKingInCheckOnBoard(afterPos.board, oppColor);
            const whiteMate = isMate ? (ourColor === 'w' ? 1 : -1) : null;
            const whiteCp = isMate ? null : 0;
            const immediateResult = {
                found: true,
                move: resolved.uci,
                san: resolved.san,
                opponentReply: null,
                replySan: '',
                evalCp: whiteCp,
                mate: whiteMate,
                evalLabel: isMate ? (ourColor === 'w' ? '+M1' : '-M1') : '0.00',
                moverWinPercent: isMate ? 100 : 50,
                depth: cfg.depth,
                pv: [resolved.uci],
                afterMateText: isMate ? 'Checkmate' : 'Stalemate'
            };
            renderMoveLabState({
                fen,
                loading: false,
                isError: false,
                status: '',
                result: immediateResult,
                sourceLabel: 'Immediate'
            });
            return;
        }
    }

    const provider = getEngineProvider();
    const useCloud = shouldUseCloudFor('moveLab');
    const cloudDepth = useCloud ? Math.min(cfg.depth, getAllowedCloudDepthCap()) : cfg.depth;
    const cacheKey = `${useCloud ? 'cloud' : provider}|${fen}|${resolved.uci}|${cloudDepth}`;
    const cached = moveLabCache.get(cacheKey);
    if (cached) {
        renderMoveLabState({ fen, ...cached });
        return;
    }

    if (useCloud && !checkFreemiumLimit({ reserveBonus: false })) {
        return;
    }

    if (moveLabController) moveLabController.abort();
    const controller = new AbortController();
    moveLabController = controller;
    renderMoveLabState({
        fen,
        loading: true,
        isError: false,
        status: useCloud ? `Analyzing ${resolved.san} · Cloud (1/3)…` : `Analyzing ${resolved.san} @ D${cfg.depth}…`,
        result: null,
        sourceLabel: ''
    });

    try {
        let out = null;
        if (useCloud) {
            const scanId = createCloudScanId('ml');
            try {
                const payload = await runCloudWithRetry(
                    'move-lab',
                    () => fetchMujahiMoveLab(fen, resolved.uci, cloudDepth, controller.signal, scanId),
                    {
                        maxAttempts: 3,
                        signal: controller.signal,
                        onAttempt: (attempt) => {
                            if (attempt > 1 && getFEN() === fen) {
                                renderMoveLabState({
                                    fen,
                                    loading: true,
                                    isError: false,
                                    status: `Retrying Cloud (${attempt}/3)…`,
                                    result: null,
                                    sourceLabel: ''
                                });
                            }
                        }
                    }
                );
                recordCloudToolMoveUsage(payload?.quota);
                out = {
                    found: payload?.found !== false,
                    move: payload?.move || resolved.uci,
                    san: resolved.san,
                    opponentReply: payload?.opponentReply || null,
                    replySan: (payload?.opponentReply && resolved.afterFen) ? getSanForUciOnFen(resolved.afterFen, payload.opponentReply) : '',
                    evalCp: payload?.evalCp ?? null,
                    mate: payload?.mate ?? null,
                    evalLabel: payload?.evalLabel || formatMoveLabEvalLabel({ whiteCp: payload?.evalCp, whiteMate: payload?.mate }),
                    moverWinPercent: payload?.moverWinPercent ?? null,
                    depth: Number(payload?.depth) || cloudDepth,
                    pv: Array.isArray(payload?.pv) ? payload.pv : [resolved.uci],
                    sourceLabel: 'Cloud SF19'
                };
            } catch (apiErr) {
                if (apiErr?.name === 'AbortError' || controller.signal.aborted) return;
                if (isTerminalCloudError(apiErr)) {
                    handleMujahiError(apiErr);
                    throw apiErr;
                }
                if (getFEN() === fen) {
                    renderMoveLabState({
                        fen,
                        loading: true,
                        isError: false,
                        status: 'Cloud failed (3/3) — falling back to Local WASM…',
                        result: null,
                        sourceLabel: ''
                    });
                }
                out = await runLocalWasmMoveLabWithRetry(fen, resolved, cfg.depth, controller.signal);
            }
        } else if (provider === 'wasm') {
            out = await runLocalWasmMoveLabWithRetry(fen, resolved, cfg.depth, controller.signal);
        } else {
            try {
                out = await runLocalWasmMoveLabWithRetry(fen, resolved, cfg.depth, controller.signal);
            } catch (wasmErr) {
                if (wasmErr?.name === 'AbortError' || controller.signal.aborted) return;
                out = await runHostedMoveLab(fen, resolved, cfg.depth, controller.signal);
            }
        }

        if (controller.signal.aborted || getFEN() !== fen) return;
        const nextState = out?.found
            ? { fen, loading: false, isError: false, status: '', result: out, sourceLabel: out.sourceLabel || '' }
            : { fen, loading: false, isError: true, status: 'Move could not be evaluated in this position', result: null, sourceLabel: out?.sourceLabel || '' };

        if (out?.found) {
            setBoundedCache(moveLabCache, cacheKey, nextState, 160);
        }
        renderMoveLabState(nextState);
    } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        if (getFEN() === fen) {
            renderMoveLabState({
                fen,
                loading: false,
                isError: true,
                status: err?.message || 'Move analysis failed — try again',
                result: null,
                sourceLabel: ''
            });
        }
    } finally {
        if (moveLabController === controller) moveLabController = null;
    }
}

// --- CLASSLAB [BETA] (CHESS.COM-STYLE MOVE CLASSIFIER) ---
function getClassLabConfig() {
    const cfg = window.chessHelper || {};
    const presetRaw = cfg.classLab?.depthPreset || localStorage.getItem('ch_class_lab_depth_preset') || 'green';
    const maxAllowedDepth = getMaxAllowedLocalDepth();
    const allowedPresets = getMaxPotentialConfig().enabled
        ? ['green', '12', '15', '18', '20', '22', '24', '26', '28']
        : ['green', '12', '15', '18', '20'];
    const depthPreset = allowedPresets.includes(presetRaw) ? presetRaw : 'green';
    const rawGreen = cfg.arrows?.d15?.depth ?? localStorage.getItem('ch_depth_d15');
    const parsedGreen = Number.parseInt(rawGreen, 10);
    const greenDepth = Math.max(1, Math.min(maxAllowedDepth, Number.isFinite(parsedGreen) ? parsedGreen : 15));
    const chosenDepth = depthPreset === 'green' ? greenDepth : Number.parseInt(depthPreset, 10);
    const effectiveDepth = Math.max(6, Math.min(maxAllowedDepth, Number.isFinite(chosenDepth) ? chosenDepth : 15));
    return {
        enabled: cfg.masterToggle !== false && !!cfg.superModeEnabled && !!cfg.superModeFeatures?.classLab,
        depthPreset,
        greenDepth,
        effectiveDepth,
        maxResults: 4
    };
}

function getClassLabMoverWinPercent(score) {
    if (!score) return null;
    if (score.type === 'mate') {
        if (score.mate > 0) return 100;
        if (score.mate < 0) return 0;
        return 50;
    }
    return computeWhiteWinPercent({ rawCp: score.cp, mate: null });
}

function getClassLabEffectiveCp(score) {
    if (!score) return null;
    if (score.type === 'cp') return score.cp;
    if (score.mate > 0) return 9900 - Math.min(90, score.mate) * 25;
    if (score.mate < 0) return -9900 + Math.min(90, Math.abs(score.mate)) * 25;
    return 0;
}

function formatClassLabScoreFields(score) {
    if (!score) {
        return { evalCp: null, evalPawns: null, mate: null, evalLabel: '—' };
    }
    if (score.type === 'mate') {
        return {
            evalCp: null,
            evalPawns: score.whiteMate > 0 ? 99 : -99,
            mate: score.whiteMate,
            evalLabel: formatMoveLabEvalLabel({ whiteMate: score.whiteMate })
        };
    }
    const whiteCp = score.whiteCp;
    return {
        evalCp: whiteCp,
        evalPawns: Number((whiteCp / 100).toFixed(2)),
        mate: null,
        evalLabel: formatMoveLabEvalLabel({ whiteCp })
    };
}

function evaluateClassLabOppLineForMover(line, activeColor) {
    const score = getMoverScoreFromLocalLine(line, activeColor);
    if (!score) return null;
    return {
        score,
        winPct: getClassLabMoverWinPercent(score),
        effCp: getClassLabEffectiveCp(score)
    };
}

function classLabReasonMessage(reason, depth = 15) {
    if (reason === 'terminal') return 'Position is terminal';
    if (reason === 'only_move') return 'Only 1 legal move in position';
    if (reason === 'already_crushing') return 'Already crushing — no !! needed (BETA)';
    return `No !! / ! / 🎭 found at D${depth} (BETA)`;
}

function enrichClassLabCandidatesWithSan(fen, candidates) {
    return (Array.isArray(candidates) ? candidates : []).map(cand => {
        if (!cand || !cand.move) return cand;
        const afterFen = applyUciMoveToSacFen(fen, cand.move);
        const san = cand.san || getSanForUciOnFen(fen, cand.move);
        const replySan = cand.opponentReply && afterFen
            ? (cand.replySan || getSanForUciOnFen(afterFen, cand.opponentReply))
            : '';
        let punishSan = '';
        if (cand.opponentReply && cand.punishMove && afterFen) {
            const afterOppFen = applyUciMoveToSacFen(afterFen, cand.opponentReply);
            if (afterOppFen) punishSan = getSanForUciOnFen(afterOppFen, cand.punishMove);
        }
        return {
            ...cand,
            san,
            replySan,
            punishSan
        };
    });
}

function buildClassLabChip(cand, state) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const tierClass = cand.classification === 'brilliant'
        ? 'is-brilliant'
        : cand.classification === 'great'
            ? 'is-great'
            : 'is-tricky';
    btn.className = `ch-class-lab-chip ${tierClass}${classLabSelectedMove === cand.move ? ' is-active' : ''}`;

    const badgeText = cand.badge || (cand.classification === 'brilliant' ? '!!' : (cand.classification === 'great' ? '!' : '🎭'));
    const moveLabel = cand.san || fmtMoveArrow(cand.move);
    const replySuffix = cand.opponentReply ? ` vs ${cand.replySan || fmtMoveArrow(cand.opponentReply)}` : '';
    const subLabel = `${cand.evalLabel || '—'}${replySuffix}`;

    const badgeEl = document.createElement('span');
    badgeEl.className = 'ch-cl-badge';
    badgeEl.textContent = badgeText;

    const moveEl = document.createElement('strong');
    moveEl.textContent = moveLabel;

    const subEl = document.createElement('span');
    subEl.className = 'ch-cl-sub';
    subEl.textContent = subLabel;

    btn.append(badgeEl, moveEl, subEl);
    btn.title = `${badgeText} ${moveLabel} · ${cand.evalLabel || ''} (${cand.moverWinPercent ?? '?'}% Win @ D${cand.depth || state.effectiveDepth || 15})${cand.reasonText ? ` · ${cand.reasonText}` : ''} · Click to play`;

    btn.addEventListener('mouseenter', () => {
        classLabSelectedMove = cand.move;
        window.drawArrow?.('classLab', cand.move);
        if (cand.opponentReply) window.drawArrow?.('classLabReply', cand.opponentReply);
        else window.clearArrow?.('classLabReply');
    });
    btn.addEventListener('mouseleave', () => {
        if (classLabSelectedMove === cand.move) {
            classLabSelectedMove = '';
            window.clearArrow?.('classLab');
            window.clearArrow?.('classLabReply');
        }
    });
    btn.addEventListener('click', async () => {
        const liveFen = getFEN();
        const scannedFen = state.fen || classLabCurrentFen;
        if (!liveFen || (scannedFen && liveFen !== scannedFen)) {
            renderClassLabState({ fen: liveFen || '', status: 'Board changed — click Scan again', candidates: [], sourceLabel: '' });
            return;
        }
        if ((liveFen.split(' ')[1] || 'w') !== getMyColor()) {
            window.showCustomModal?.('Wait for your turn', 'You can only play a ClassLab move on your turn.');
            return;
        }
        classLabSelectedMove = '';
        window.clearArrow?.('classLab');
        window.clearArrow?.('classLabReply');
        for (const chip of (window.chessHelperUi?.queryAll?.('.ch-class-lab-chip') || [])) chip.disabled = true;
        try {
            await makeMove(cand.move);
        } finally {
            clearClassLab();
        }
    });
    return btn;
}

function renderClassLabState(state = classLabLastState) {
    classLabLastState = state;
    const uiGet = id => window.chessHelperUi?.getEl?.(id) || null;
    const card = uiGet('ch-class-lab-card');
    const list = uiGet('ch-class-lab-list');
    const depthEl = uiGet('ch-class-lab-depth-label');
    const scanBtn = uiGet('ch-btn-class-lab-scan');

    const dock = uiGet('ch-class-lab-dock');
    const dockList = uiGet('ch-dock-class-lab-list');
    const dockRange = uiGet('ch-dock-class-lab-range');
    const dockScanBtn = uiGet('ch-dock-class-lab-scan');
    const dockClearBtn = uiGet('ch-dock-clear-class-lab');
    if (!card && !dock) return;

    if (isAccessBlocked()) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    const cfg = getClassLabConfig();
    const candidates = Array.isArray(state.candidates) ? state.candidates : [];
    const shownDepth = state.effectiveDepth || cfg.effectiveDepth;

    if (window.chessHelperStreamerState) {
        window.chessHelperStreamerState.classLab = cfg.enabled ? {
            status: state.status || '',
            loading: Boolean(state.loading),
            depth: shownDepth,
            candidates: candidates.slice(0, 4).map(c => ({
                move: c.move,
                san: c.san || '',
                classification: c.classification,
                badge: c.badge,
                evalLabel: c.evalLabel || '',
                opponentReply: c.opponentReply || ''
            }))
        } : null;
        window.syncStreamerCompanion?.();
    }

    if (!cfg.enabled) {
        if (card) card.style.display = 'none';
        if (dock) dock.style.display = 'none';
        return;
    }

    if (card) card.style.display = 'block';
    if (dock) dock.style.display = window.chessHelper?.streamerProof ? 'none' : 'block';

    const presetTag = cfg.depthPreset === 'green' ? `D${shownDepth}` : `D${shownDepth}*`;
    if (depthEl) {
        depthEl.textContent = state.sourceLabel ? `${presetTag} · ${state.sourceLabel}` : presetTag;
    }
    if (dockRange) {
        dockRange.textContent = state.sourceLabel ? `CLASSLAB BETA · ${presetTag} · ${state.sourceLabel}` : `CLASSLAB BETA · ${presetTag}`;
    }

    if (scanBtn) {
        scanBtn.disabled = Boolean(state.loading);
        scanBtn.textContent = state.loading ? 'Scanning…' : 'Scan';
    }
    if (dockScanBtn) {
        dockScanBtn.disabled = Boolean(state.loading);
        dockScanBtn.textContent = state.loading ? 'Scanning…' : 'Scan';
    }

    if (candidates.length && !classLabSelectedMove) {
        classLabSelectedMove = candidates[0].move;
        window.drawArrow?.('classLab', candidates[0].move);
        if (candidates[0].opponentReply) window.drawArrow?.('classLabReply', candidates[0].opponentReply);
        else window.clearArrow?.('classLabReply');
    }

    if (list) {
        list.replaceChildren();
        if (!candidates.length) {
            const item = document.createElement('span');
            item.className = 'ch-soft-mistakes-status';
            item.textContent = state.status || 'Click Scan to find !! / ! / 🎭 moves (BETA)';
            list.appendChild(item);
        } else {
            for (const cand of candidates) list.appendChild(buildClassLabChip(cand, state));
        }
    }

    if (dockList) {
        dockList.replaceChildren();
        const isIdlePrompt = !state.loading && !candidates.length && (!state.status || /^Click Scan/i.test(state.status));
        if (dockClearBtn) {
            dockClearBtn.style.display = (!isIdlePrompt && !state.loading) ? 'inline-block' : 'none';
        }
        if (candidates.length) {
            for (const cand of candidates) dockList.appendChild(buildClassLabChip(cand, state));
        } else if (!isIdlePrompt && state.status) {
            const item = document.createElement('span');
            item.className = 'ch-soft-mistakes-status';
            item.textContent = state.status;
            dockList.appendChild(item);
        }
    }
}

function refreshClassLabCard() {
    renderClassLabState(classLabLastState);
}

function clearClassLab() {
    if (classLabController) {
        classLabController.abort();
        classLabController = null;
    }
    classLabSelectedMove = '';
    window.clearArrow?.('classLab');
    window.clearArrow?.('classLabReply');
    const liveFen = getFEN() || '';
    renderClassLabState({
        fen: liveFen,
        status: liveFen ? 'Click Scan for this turn (BETA)' : 'Click Scan to find !! / ! / 🎭 moves (BETA)',
        candidates: [],
        sourceLabel: ''
    });
}

function syncClassLabForFen(fen) {
    if (!fen) {
        classLabCurrentFen = '';
        classLabSelectedMove = '';
        if (classLabController) classLabController.abort();
        classLabController = null;
        window.clearArrow?.('classLab');
        window.clearArrow?.('classLabReply');
        renderClassLabState({ fen: '', status: 'Click Scan to find !! / ! / 🎭 moves (BETA)', candidates: [], sourceLabel: '' });
        return;
    }
    if (fen === classLabCurrentFen) {
        refreshClassLabCard();
        return;
    }
    classLabCurrentFen = fen;
    classLabSelectedMove = '';
    if (classLabController) classLabController.abort();
    classLabController = null;
    window.clearArrow?.('classLab');
    window.clearArrow?.('classLabReply');
    renderClassLabState({ fen, status: 'Click Scan for this turn (BETA)', candidates: [], sourceLabel: '' });
}

function fetchMujahiClassLab(fen, cfg, signal, scanId = '') {
    const baseUrl = getMujahiBaseUrl();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(localEngineAbortError()); return; }
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            reject(new Error('Extension runtime bridge unavailable.'));
            return;
        }
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            reject(localEngineAbortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        chrome.runtime.sendMessage({
            type: 'MUJAHI_CLASS_LAB',
            baseUrl,
            fen,
            depth: cfg.effectiveDepth,
            maxResults: cfg.maxResults,
            timeoutMs: getCloudRequestTimeoutMs(90000),
            licenseKey: getActiveLicenseKey(),
            installId: getInstallId(),
            ...(scanId ? { scanId } : {})
        }, (res) => {
            signal?.removeEventListener('abort', onAbort);
            if (settled || signal?.aborted) return;
            settled = true;
            const lastErr = chrome.runtime.lastError;
            if (lastErr) { reject(new Error(lastErr.message)); return; }
            if (!res?.ok) {
                const err = new Error(res?.error || 'MUJAHI ClassLab failed');
                err.status = Number(res?.status) || 0;
                err.code = res?.code || '';
                reject(err);
                return;
            }
            if (res.payload?.quota) syncQuotaFromMujahi(res.payload.quota);
            resolve(res.payload);
        });
    });
}

async function runLocalWasmClassLab(fen, cfg, signal) {
    const effectiveDepth = Math.max(6, Math.min(getMaxAllowedLocalDepth(), Number(cfg.effectiveDepth) || 15));
    const shallowDepth = Math.min(6, Math.max(2, effectiveDepth - 6));
    const oppDepth = Math.min(18, Math.max(7, effectiveDepth - 4));
    const maxResults = Number.isInteger(cfg.maxResults) ? cfg.maxResults : 4;

    const legalPos = generateLegalMovesFromFen(fen);
    if (!legalPos || !legalPos.moves.length) {
        return { candidates: [], effectiveDepth, reason: 'terminal', sourceLabel: 'SF19 Local' };
    }
    if (legalPos.moves.length <= 1) {
        return { candidates: [], effectiveDepth, reason: 'only_move', sourceLabel: 'SF19 Local' };
    }

    const activeColor = legalPos.activeColor;
    // Stage 1: Root MultiPV 4 @ effectiveDepth
    const rootRes = await runLocalWasmMultiPv(fen, {
        depth: effectiveDepth,
        multiPv: Math.min(4, legalPos.moves.length),
        signal
    });
    if (rootRes?.terminal) {
        return { candidates: [], effectiveDepth, reason: 'terminal', sourceLabel: 'SF19 Local' };
    }
    const rootLines = (Array.isArray(rootRes?.lines) ? rootRes.lines : [])
        .filter(l => l && l.move)
        .sort((a, b) => (a.multipv || 999) - (b.multipv || 999));
    if (!rootLines.length) {
        return { candidates: [], effectiveDepth, reason: 'no_score', sourceLabel: 'SF19 Local' };
    }

    const bestLine = rootLines[0];
    const bestScore = getMoverScoreFromLocalLine(bestLine, activeColor);
    if (!bestScore) {
        return { candidates: [], effectiveDepth, reason: 'no_score', sourceLabel: 'SF19 Local' };
    }

    const bestWinPct = getClassLabMoverWinPercent(bestScore);
    const bestEffCp = getClassLabEffectiveCp(bestScore);
    const rootByMove = new Map(rootLines.map(l => [l.move, l]));

    // Great (!) check (#1 vs #2 root line)
    let greatCandidate = null;
    if (rootLines.length >= 2) {
        const secondLine = rootLines[1];
        const secondScore = getMoverScoreFromLocalLine(secondLine, activeColor);
        if (secondScore) {
            const secondWinPct = getClassLabMoverWinPercent(secondScore);
            const secondEffCp = getClassLabEffectiveCp(secondScore);
            const winGap = bestWinPct - secondWinPct;
            const cpGap = bestEffCp - secondEffCp;
            const onlyMate = bestScore.type === 'mate' && bestScore.mate > 0 && (secondScore.type !== 'mate' || secondScore.mate <= 0);
            if (((winGap >= 10.0 && cpGap >= 95) || onlyMate) && (bestScore.type === 'mate' || bestScore.cp >= -75)) {
                const pv = Array.isArray(bestLine.pv) && bestLine.pv.length ? bestLine.pv.slice(0, 8) : [bestLine.move];
                greatCandidate = {
                    move: bestLine.move,
                    classification: 'great',
                    badge: '!',
                    ...formatClassLabScoreFields(bestScore),
                    moverWinPercent: Math.round(bestWinPct),
                    winDropPct: 0,
                    depth: Number(bestLine.depth) || effectiveDepth,
                    opponentReply: pv[1] || null,
                    punishMove: '',
                    trapGainCp: 0,
                    pv,
                    reasonText: onlyMate ? 'Only winning move — #2 loses mate' : `Only strong move — #2 drops ${winGap.toFixed(1)}% Win`
                };
            }
        }
    }

    // Stage 2: Board Sac Scan + Shallow (D4) vs Deep Horizon Check -> Brilliant (!!)
    const { sacMoves, sacMap } = findBoardSacrificeCandidates(fen, { limit: 14 });
    const sacTargetMoves = sacMoves.filter(m => !rootByMove.has(m));
    const shallowByMove = new Map();
    if (sacMoves.length && effectiveDepth >= 8) {
        const shallowPool = [bestLine.move, ...sacMoves.filter(m => m !== bestLine.move)].slice(0, 14);
        const shallowRes = await runLocalWasmMultiPv(fen, {
            depth: shallowDepth,
            multiPv: shallowPool.length,
            searchMoves: shallowPool,
            signal
        });
        for (const l of shallowRes?.lines || []) {
            if (l?.move) shallowByMove.set(l.move, l);
        }
    }

    const verifiedSacLines = [];
    for (const m of sacMoves) {
        if (rootByMove.has(m)) verifiedSacLines.push(rootByMove.get(m));
    }
    if (sacTargetMoves.length) {
        const sacRes = await runLocalWasmMultiPv(fen, {
            depth: effectiveDepth,
            multiPv: sacTargetMoves.length,
            searchMoves: sacTargetMoves,
            signal
        });
        for (const l of sacRes?.lines || []) {
            if (l?.move && sacMap.has(l.move)) verifiedSacLines.push(l);
        }
    }

    const brilliantCandidates = [];
    const trapSacPool = [];
    const alreadyTrivialWin = bestScore.type === 'cp' && bestScore.cp > 500;
    const alreadyShortMate = bestScore.type === 'mate' && bestScore.mate > 0 && bestScore.mate <= 3;

    for (const line of verifiedSacLines) {
        const sacInfo = sacMap.get(line.move);
        if (!sacInfo) continue;
        const score = getMoverScoreFromLocalLine(line, activeColor);
        if (!score) continue;

        const moveWinPct = getClassLabMoverWinPercent(score);
        const moveEffCp = getClassLabEffectiveCp(score);
        const winDrop = Math.max(0, bestWinPct - moveWinPct);
        const pv = Array.isArray(line.pv) && line.pv.length ? line.pv.slice(0, 8) : [line.move];
        const tradeoff = analyzeSacPvTradeoff(fen, pv, sacInfo);

        const shallowLine = shallowByMove.get(line.move);
        const shallowScore = shallowLine ? getMoverScoreFromLocalLine(shallowLine, activeColor) : null;
        const shallowEffCp = shallowScore ? getClassLabEffectiveCp(shallowScore) : moveEffCp;
        const horizonGainCp = shallowScore ? moveEffCp - shallowEffCp : 0;

        if (winDrop <= 12.0 && (score.type === 'mate' ? score.mate > 0 : score.cp >= -150)) {
            trapSacPool.push({ move: line.move, line, score, winPct: moveWinPct, winDrop, effCp: moveEffCp, pv, sacInfo });
        }

        if (alreadyShortMate) continue;
        if (alreadyTrivialWin && score.type !== 'mate') continue;
        if (winDrop > 4.5) continue;

        const holdsOrWins = score.type === 'mate'
            ? score.mate > 0
            : bestScore.type === 'cp' && bestScore.cp >= 50
                ? score.cp >= 20
                : score.cp >= -35;
        if (!holdsOrWins) continue;

        const realSac = sacInfo.sacPiece !== 'p' || sacInfo.sacPawns >= 2 || tradeoff.regainedPawns >= 1 || score.type === 'mate' || horizonGainCp >= 40;
        if (!realSac) continue;

        const isHorizonFind = horizonGainCp >= 35 || (shallowScore && shallowScore.type !== 'mate' && score.type === 'mate');
        if (alreadyTrivialWin && !isHorizonFind) continue;

        const pieceTag = String(sacInfo.sacPiece || '').toUpperCase();
        const horizonText = isHorizonFind ? ` · D${effectiveDepth} find` : '';
        const regainText = tradeoff.regainedPawns >= 1 ? ` · wins ${tradeoff.regainedPawns} back` : '';
        brilliantCandidates.push({
            move: line.move,
            classification: 'brilliant',
            badge: '!!',
            ...formatClassLabScoreFields(score),
            moverWinPercent: Math.round(moveWinPct),
            winDropPct: Number(winDrop.toFixed(1)),
            depth: Number(line.depth) || effectiveDepth,
            opponentReply: pv[1] || null,
            punishMove: '',
            trapGainCp: 0,
            sacPawns: sacInfo.sacPawns,
            sacPiece: sacInfo.sacPiece,
            pv,
            reasonText: `Sac ${sacInfo.sacPawns}${pieceTag} · ${winDrop <= 0.6 ? 'Best move' : `-${winDrop.toFixed(1)}% Win`}${regainText}${horizonText}`
        });
    }

    // Stage 3: Opponent Refutation & Trap Check -> Tricky (🎭)
    const trapPoolMap = new Map();
    for (const line of rootLines.slice(0, 3)) {
        const score = getMoverScoreFromLocalLine(line, activeColor);
        if (!score) continue;
        const winPct = getClassLabMoverWinPercent(score);
        const winDrop = Math.max(0, bestWinPct - winPct);
        if (winDrop > 12.0) continue;
        if (score.type === 'cp' && score.cp < -180) continue;
        if (score.type === 'mate' && score.mate <= 0) continue;
        trapPoolMap.set(line.move, {
            move: line.move,
            line,
            score,
            winPct,
            winDrop,
            effCp: getClassLabEffectiveCp(score),
            pv: Array.isArray(line.pv) && line.pv.length ? line.pv.slice(0, 8) : [line.move],
            sacInfo: sacMap.get(line.move) || null
        });
    }
    for (const sacEntry of trapSacPool) {
        if (trapPoolMap.size >= 5) break;
        if (!trapPoolMap.has(sacEntry.move)) trapPoolMap.set(sacEntry.move, sacEntry);
    }

    const trickyCandidates = [];
    for (const cand of trapPoolMap.values()) {
        if (signal?.aborted) throw localEngineAbortError();
        const afterFen = applyUciMoveToSacFen(fen, cand.move);
        if (!afterFen) continue;
        const afterPos = generateLegalMovesFromFen(afterFen);
        if (!afterPos || afterPos.moves.length <= 1) continue;

        const oppRes = await runLocalWasmMultiPv(afterFen, {
            depth: oppDepth,
            multiPv: Math.min(3, afterPos.moves.length),
            signal
        });
        if (!oppRes || oppRes.terminal) continue;
        const oppLines = (Array.isArray(oppRes.lines) ? oppRes.lines : [])
            .filter(l => l && l.move)
            .sort((a, b) => (a.multipv || 999) - (b.multipv || 999));
        if (!oppLines.length) continue;

        const oppBestLine = oppLines[0];
        const oppBestEval = evaluateClassLabOppLineForMover(oppBestLine, activeColor);
        if (!oppBestEval) continue;

        let narrowGapWin = 0;
        let narrowGapCp = 0;
        let narrowAltMove = null;
        let narrowAltPunish = '';
        if (oppLines.length >= 2) {
            const oppSecondEval = evaluateClassLabOppLineForMover(oppLines[1], activeColor);
            if (oppSecondEval) {
                narrowGapWin = oppSecondEval.winPct - oppBestEval.winPct;
                narrowGapCp = oppSecondEval.effCp - oppBestEval.effCp;
                narrowAltMove = oppLines[1].move;
                narrowAltPunish = oppLines[1].pv?.[1] || '';
            }
        }

        const greedyCap = findGreedyOpponentCaptureForSac(afterFen, cand.sacInfo);
        let naturalMove = greedyCap?.uci || null;
        if (!naturalMove || naturalMove === oppBestLine.move) {
            const d3Res = await runLocalWasmMultiPv(afterFen, { depth: 3, multiPv: 1, signal });
            const d3Move = d3Res?.lines?.[0]?.move || d3Res?.bestmove || null;
            if (d3Move && d3Move !== oppBestLine.move) naturalMove = d3Move;
        }

        let trapOppMove = null;
        let trapSwingCp = 0;
        let trapSwingWin = 0;
        let punishMove = '';
        if (naturalMove && naturalMove !== oppBestLine.move) {
            let naturalLine = oppLines.find(l => l.move === naturalMove) || null;
            if (!naturalLine) {
                const verifyRes = await runLocalWasmMultiPv(afterFen, {
                    depth: Math.min(10, oppDepth),
                    multiPv: 1,
                    searchMoves: [naturalMove],
                    signal
                });
                naturalLine = verifyRes?.lines?.[0] || null;
            }
            const natEval = naturalLine ? evaluateClassLabOppLineForMover(naturalLine, activeColor) : null;
            if (natEval) {
                const swingCp = natEval.effCp - oppBestEval.effCp;
                const swingWin = natEval.winPct - oppBestEval.winPct;
                if (swingCp >= 100 && swingWin >= 9.0 && natEval.effCp >= 40) {
                    trapOppMove = naturalMove;
                    trapSwingCp = Math.round(swingCp);
                    trapSwingWin = Number(swingWin.toFixed(1));
                    punishMove = naturalLine.pv?.[1] || '';
                }
            }
        }

        const hasNarrowTrap = narrowGapWin >= 12.0 && narrowGapCp >= 120;
        if (!trapOppMove && !hasNarrowTrap) continue;

        const chosenOppArrow = trapOppMove || oppBestLine.move;
        const chosenSwingCp = trapOppMove ? trapSwingCp : Math.round(narrowGapCp);
        const oppSan = getSanForUciOnFen(afterFen, chosenOppArrow);
        let punishSan = '';
        if (trapOppMove && punishMove) {
            const afterOppFen = applyUciMoveToSacFen(afterFen, trapOppMove);
            if (afterOppFen) punishSan = getSanForUciOnFen(afterOppFen, punishMove);
        }
        const reasonText = trapOppMove
            ? `Trap: if ${oppSan}${punishSan ? ` → ${punishSan}` : ''} (+${(trapSwingCp / 100).toFixed(2)})`
            : `Narrow defense: only ${getSanForUciOnFen(afterFen, oppBestLine.move)} holds (${narrowGapWin.toFixed(0)}% trap vs ${narrowAltMove ? getSanForUciOnFen(afterFen, narrowAltMove) : 'alt'})`;

        trickyCandidates.push({
            move: cand.move,
            classification: 'tricky',
            badge: '🎭',
            ...formatClassLabScoreFields(cand.score),
            moverWinPercent: Math.round(cand.winPct),
            winDropPct: Number(cand.winDrop.toFixed(1)),
            depth: Number(cand.line.depth) || effectiveDepth,
            opponentReply: chosenOppArrow,
            punishMove: trapOppMove ? punishMove : narrowAltPunish,
            trapGainCp: chosenSwingCp,
            trapSwingWin: trapOppMove ? trapSwingWin : Number(narrowGapWin.toFixed(1)),
            pv: cand.pv,
            reasonText
        });
    }

    // Stage 4: Merge, Deduplicate & Rank (Brilliant > Great > Tricky)
    const mergedByMove = new Map();
    const tierPriority = { brilliant: 3, great: 2, tricky: 1 };
    const upsert = item => {
        const existing = mergedByMove.get(item.move);
        if (!existing) { mergedByMove.set(item.move, item); return; }
        const existingTier = tierPriority[existing.classification] || 0;
        const incomingTier = tierPriority[item.classification] || 0;
        if (incomingTier > existingTier) {
            mergedByMove.set(item.move, {
                ...item,
                trapGainCp: Math.max(item.trapGainCp || 0, existing.trapGainCp || 0),
                punishMove: item.punishMove || existing.punishMove || '',
                reasonText: existing.classification === 'tricky' && item.classification === 'brilliant'
                    ? `${item.reasonText} · ${existing.reasonText}`
                    : item.reasonText
            });
        } else if (existing.classification === 'great' && item.classification === 'tricky') {
            existing.trapGainCp = Math.max(existing.trapGainCp || 0, item.trapGainCp || 0);
            existing.opponentReply = item.opponentReply || existing.opponentReply;
            existing.punishMove = item.punishMove || existing.punishMove || '';
            existing.reasonText = `${existing.reasonText} · ${item.reasonText}`;
        }
    };
    for (const b of brilliantCandidates) upsert(b);
    if (greatCandidate) upsert(greatCandidate);
    for (const t of trickyCandidates) upsert(t);

    const finalList = [...mergedByMove.values()].sort((a, b) => {
        const pa = tierPriority[a.classification] || 0;
        const pb = tierPriority[b.classification] || 0;
        if (pa !== pb) return pb - pa;
        if (a.winDropPct !== b.winDropPct) return a.winDropPct - b.winDropPct;
        if ((b.trapGainCp || 0) !== (a.trapGainCp || 0)) return (b.trapGainCp || 0) - (a.trapGainCp || 0);
        return (b.moverWinPercent || 0) - (a.moverWinPercent || 0);
    });

    const candidates = enrichClassLabCandidatesWithSan(fen, finalList.slice(0, maxResults));
    let reason = 'ok';
    if (!candidates.length) {
        reason = (alreadyTrivialWin || alreadyShortMate) ? 'already_crushing' : 'no_classification_match';
    }
    return { candidates, effectiveDepth, reason, sourceLabel: 'SF19 Local' };
}

async function runLocalWasmClassLabWithRetry(fen, cfg, signal) {
    return runLocalWasmTaskWithRecovery(() => runLocalWasmClassLab(fen, cfg, signal), signal);
}

async function findClassLab() {
    if (isAccessBlocked()) { refreshClassLabCard(); return; }
    const cfg = getClassLabConfig();
    if (!cfg.enabled) { refreshClassLabCard(); return; }
    const fen = getFEN();
    if (!fen) {
        renderClassLabState({ fen: '', status: 'Open a live board first', candidates: [], sourceLabel: '' });
        return;
    }

    classLabCurrentFen = fen;
    classLabSelectedMove = '';
    window.clearArrow?.('classLab');
    window.clearArrow?.('classLabReply');

    const provider = getEngineProvider();
    const useCloud = shouldUseCloudFor('classLab');
    const cloudDepth = useCloud ? Math.max(6, Math.min(cfg.effectiveDepth, getAllowedCloudDepthCap())) : cfg.effectiveDepth;
    const cacheKey = `${useCloud ? 'cloud' : provider}|${fen}|${cloudDepth}|${cfg.maxResults}`;
    const cached = classLabCache.get(cacheKey);
    if (cached) {
        renderClassLabState({ fen, ...cached });
        return;
    }

    if (useCloud && !checkFreemiumLimit({ reserveBonus: false })) {
        return;
    }

    if (classLabController) classLabController.abort();
    const controller = new AbortController();
    classLabController = controller;
    renderClassLabState({
        fen,
        loading: true,
        effectiveDepth: useCloud ? cloudDepth : cfg.effectiveDepth,
        status: useCloud ? `Scanning Cloud D${cloudDepth} (1/3)…` : `Scanning D${cfg.effectiveDepth} (BETA)…`,
        candidates: [],
        sourceLabel: ''
    });

    try {
        let result = null;
        if (useCloud) {
            const scanId = createCloudScanId('cl');
            const cloudCfg = { ...cfg, effectiveDepth: cloudDepth };
            try {
                const payload = await runCloudWithRetry(
                    'class-lab',
                    () => fetchMujahiClassLab(fen, cloudCfg, controller.signal, scanId),
                    {
                        maxAttempts: 3,
                        signal: controller.signal,
                        onAttempt: (attempt) => {
                            if (attempt > 1 && getFEN() === fen) {
                                renderClassLabState({
                                    fen,
                                    loading: true,
                                    effectiveDepth: cloudDepth,
                                    status: `Retrying Cloud D${cloudDepth} (${attempt}/3)…`,
                                    candidates: [],
                                    sourceLabel: ''
                                });
                            }
                        }
                    }
                );
                recordCloudToolMoveUsage(payload?.quota);
                result = {
                    candidates: enrichClassLabCandidatesWithSan(fen, payload?.candidates),
                    effectiveDepth: Number(payload?.effectiveDepth) || cloudDepth,
                    reason: payload?.reason || 'ok',
                    sourceLabel: 'Cloud SF19'
                };
            } catch (apiErr) {
                if (apiErr?.name === 'AbortError' || controller.signal.aborted) return;
                if (isTerminalCloudError(apiErr)) {
                    handleMujahiError(apiErr);
                    throw apiErr;
                }
                if (getFEN() === fen) {
                    renderClassLabState({
                        fen,
                        loading: true,
                        effectiveDepth: cfg.effectiveDepth,
                        status: 'Cloud failed (3/3) — falling back to Local WASM…',
                        candidates: [],
                        sourceLabel: ''
                    });
                }
                result = await runLocalWasmClassLabWithRetry(fen, cfg, controller.signal);
            }
        } else {
            result = await runLocalWasmClassLabWithRetry(fen, cfg, controller.signal);
        }

        if (controller.signal.aborted || getFEN() !== fen) return;
        const depthShown = result.effectiveDepth || cfg.effectiveDepth;
        const nextState = result.candidates.length
            ? { fen, loading: false, effectiveDepth: depthShown, candidates: result.candidates, status: '', sourceLabel: result.sourceLabel }
            : { fen, loading: false, effectiveDepth: depthShown, candidates: [], status: classLabReasonMessage(result.reason, depthShown), sourceLabel: result.sourceLabel };

        setBoundedCache(classLabCache, cacheKey, nextState, 120);
        renderClassLabState(nextState);
    } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        if (getFEN() === fen) {
            renderClassLabState({
                fen,
                loading: false,
                effectiveDepth: cfg.effectiveDepth,
                candidates: [],
                status: err?.message || 'Scan failed — try again',
                sourceLabel: ''
            });
        }
    } finally {
        if (classLabController === controller) classLabController = null;
    }
}

async function fetchEngineBestMove(fen, depth, signal = null, { scanId = '' } = {}) {
    if (isAccessBlocked()) return false;
    const provider = getEngineProvider();
    const useCloud = shouldUseCloudFor('arrows');
    const effectiveMode = useCloud ? 'mujahi' : provider;
    const cloudDepth = useCloud ? Math.min(Number(depth) || 10, getAllowedCloudDepthCap()) : depth;
    const cacheKey = `${effectiveMode}|${fen}|${cloudDepth}`;
    if (fenCache.has(cacheKey)) {
        const cachedAnalysis = engineAnalysisCache.get(fen);
        if (cachedAnalysis) handleSuperModeEngineAnalysis(fen, cachedAnalysis);
        return fenCache.get(cacheKey);
    }
    if (engineInFlight.has(cacheKey)) return engineInFlight.get(cacheKey);
    const request = (async () => {
        if (useCloud) {
            const adapter = getMujahiProvider();
            if (!adapter) {
                return handleMujahiError(new Error('MUJAHI provider adapter failed to load. Reload the extension in chrome://extensions.'));
            }
            const turnScanId = scanId || createCloudScanId('arr');
            try {
                const move = await runCloudWithRetry(
                    'arrows',
                    () => adapter.fetchBestMove(fen, cloudDepth, signal, (analysis) => {
                        hasShownMujahiError = false;
                        if (analysis?.quota) syncQuotaFromMujahi(analysis.quota);
                        const prior = engineAnalysisCache.get(fen);
                        if (!prior || analysis.depth >= (prior.depth || 0)) {
                            setBoundedCache(engineAnalysisCache, fen, analysis, 120);
                        }
                        handleSuperModeEngineAnalysis(fen, analysis);
                        if (analysis.move) {
                            setBoundedCache(fenCache, `mujahi|${fen}|${analysis.depth}`, analysis.move);
                        }
                    }, { scanId: turnScanId }),
                    { maxAttempts: 3, signal }
                );
                if (move) {
                    hasShownMujahiError = false;
                    setBoundedCache(fenCache, cacheKey, move);
                }
                return move;
            } catch (err) {
                if (err?.name === 'AbortError' || signal?.aborted) return null;
                if (isTerminalCloudError(err)) {
                    return handleMujahiError(err);
                }
                log(`Cloud arrows failed after 3 attempts; falling back to Local WASM (${err?.message || 'transient'})`);
                try {
                    const fallbackMove = await fetchLocalWasmBestMove(fen, depth, signal, `wasm|${fen}|${depth}`);
                    if (fallbackMove) {
                        setBoundedCache(fenCache, cacheKey, fallbackMove);
                        return fallbackMove;
                    }
                } catch (wasmErr) {
                    if (wasmErr?.name === 'AbortError' || signal?.aborted) return null;
                }
                return handleMujahiError(err);
            }
        }
        if (provider === 'wasm' || provider === 'mujahi') {
            return await fetchLocalWasmBestMove(fen, depth, signal, cacheKey);
        }
        const url = `https://stockfish.online/api/s/v2.php?fen=${encodeURIComponent(fen)}&depth=${depth}`;
        const data = await fetchJsonWithRetry(url, signal ? { signal } : {}, `Stockfish API depth ${depth}`);
        if (data === false) return false;
        if (data?.success && data.bestmove) {
            const move = data.bestmove.split(' ')[1];
            if (move) {
                const rawEval = data.evaluation ?? data.eval ?? data.score;
                const evaluation = rawEval === null || rawEval === undefined || rawEval === '' ? null : Number(rawEval);
                const rawMate = data.mate;
                const mate = rawMate === null || rawMate === undefined || rawMate === '' || rawMate === 'null' ? null : Number(rawMate);
                const continuationStr = typeof data.continuation === 'string' ? data.continuation : '';
                const pvList = continuationStr.trim().split(/\s+/).filter(Boolean);
                const ponder = pvList[1] || (data.bestmove.split(' ')[3] || null);
                const analysis = {
                    move,
                    ponder: ponder && ponder !== '(none)' ? ponder : null,
                    evaluation: Number.isFinite(evaluation) ? evaluation : null,
                    rawCp: Number.isFinite(evaluation) ? Math.round(evaluation * 100) : null,
                    mate: Number.isFinite(mate) ? mate : null,
                    bound: 'exact',
                    pv: pvList,
                    continuation: continuationStr,
                    depth: Number(data.depth) || Number(depth) || 0,
                    version: 'Hosted Stockfish',
                    raw: data
                };
                setBoundedCache(fenCache, cacheKey, move);
                const prior = engineAnalysisCache.get(fen);
                if (!prior || analysis.depth >= prior.depth) {
                    setBoundedCache(engineAnalysisCache, fen, analysis, 120);
                }
                handleSuperModeEngineAnalysis(fen, analysis);
                return move;
            }
        }
        return null;
    })();
    engineInFlight.set(cacheKey, request);
    try { return await request; } finally { if (engineInFlight.get(cacheKey) === request) engineInFlight.delete(cacheKey); }
}

function resetLocalEngineRuntime({ terminate = true, error = localEngineAbortError() } = {}) {
    if (terminate && (localEnginePort || localEngineFrame)) {
        try { localEnginePost({ type: 'terminate' }); } catch (_) {}
    }
    if (localEngineHostTimer) { clearTimeout(localEngineHostTimer); localEngineHostTimer = null; }
    if (localEnginePortTimer) { clearTimeout(localEnginePortTimer); localEnginePortTimer = null; }
    if (localEngineHostReject) {
        const reject = localEngineHostReject;
        localEngineHostResolve = localEngineHostReject = null;
        reject(error);
    }
    if (localEngineActiveSearch) finishLocalWasmSearch(localEngineActiveSearch, null, error);
    for (const job of [...localEngineSearchQueue]) finishLocalWasmSearch(job, null, error);
    localEngineSearchQueue = [];
    localWasmSearches.clear();
    rejectLocalEngineLineWaiters(error);
    if (localEnginePort) {
        try { localEnginePort.disconnect(); } catch (_) {}
        localEnginePort = null;
    }
    localEngineFrame?.remove();
    localEngineFrame = null;
    localEngineHostReady = false;
    localEngineHostPromise = null;
    localEngineUciPromise = null;
    localEngineAppliedHashMb = null;
    localEngineFailure = null;
    updateLocalEngineKeepalive();
}

function setEngineProvider(provider) {
    const next = normalizeEngineProvider(provider);
    if (getEngineProvider() === next) return next;
    if (activeAnalysisController) activeAnalysisController.abort();
    activeAnalysisController = new AbortController();
    mujahiProvider?.cancelAll();
    analysisGeneration++;
    activeAnalysisFen = '';
    lastProcessedFen = '';
    lastObservedFen = '';
    fenCache.clear();
    engineInFlight.clear();
    engineAnalysisCache.clear();
    superModeSnapshotsByFen.clear();
    if (window.chessHelper) window.chessHelper.engineProvider = next;
    localStorage.setItem('ch_engine_provider', next);
    if (next !== 'wasm') {
        resetLocalEngineRuntime({ terminate: true, error: localEngineAbortError() });
    } else if (next === 'wasm' && localEngineFailure) {
        resetLocalEngineRuntime({ terminate: false, error: localEngineAbortError() });
        hasShownLocalEngineError = false;
    }
    if (next === 'mujahi' && getCloudConfig().enabled) {
        hasShownMujahiError = false;
        warmMujahiKey(null, true);
    }
    setTimeout(() => scheduleTurnCheck(), 0);
    const providerLabel = next === 'wasm'
        ? 'local Stockfish 19 WASM'
        : next === 'mujahi'
            ? 'MUJAHI Stockfish 19 API'
            : 'StockfishOnline API';
    log(`Engine provider changed to ${providerLabel}`);
    return next;
}

async function fetchDatabaseBestMove(fen, signal = null) {
    if (isAccessBlocked()) return false;
    if (lichessFenCache.has(fen)) return lichessFenCache.get(fen);
    if (databaseInFlight.has(fen)) return databaseInFlight.get(fen);
    const request = (async () => {
        const url = `https://explorer.lichess.org/lichess?fen=${encodeURIComponent(fen)}&moves=1&topGames=0&recentGames=0`;
        const opts = { headers: { 'Accept': 'application/json', 'Origin': 'https://www.chess.com' } };
        if (signal) opts.signal = signal;
        const data = await fetchJsonWithRetry(url, opts, 'Lichess database');
        if (data === false) return false;
        if (data?.moves?.length) {
            const sorted = [...data.moves].sort((a,b)=>(b.white+b.draws+b.black)-(a.white+b.draws+b.black));
            const move = sorted[0]?.uci;
            if (move) { setBoundedCache(lichessFenCache, fen, move); return move; }
        }
        return null;
    })();
    databaseInFlight.set(fen, request);
    try { return await request; } finally { if (databaseInFlight.get(fen) === request) databaseInFlight.delete(fen); }
}

// --- SUPERMODE: CONFIGURABLE CHESS INTELLIGENCE ---
const SUPER_PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const SUPER_START_COUNTS = { p: 8, n: 2, b: 2, r: 2, q: 1 };
let superModeAuxController = null;
let superModeAuxKey = '';
let superModeCurrentFen = '';
let superModeLatestAnalysis = null;
let superModeLastEval = null;
let superModeMoveQuality = '';
let superModeMoveEvent = null;
let superModeOpponentBestMove = null;
let superModeOpponentRequestFen = '';
let superModeSession = [];
let superModeSessionReview = '';
const superModeApiData = { alternatives: null, opening: null, tablebase: null };
let superModeBoardOverlay = null;
let superModeOverlayBoard = null;
let superModeOverlayRenderKey = '';

function getSuperModeConfig() {
    const cfg = window.chessHelper || {};
    const opts = cfg.superModeOptions || {};
    const pvPlies = Math.max(2, Math.min(5, Number.parseInt(opts.pvPlies, 10) || 3));
    const hudCorner = opts.hudCorner === 'bottom-left' ? 'bottom-left' : 'top-left';
    const hudCompact = Boolean(opts.hudCompact);
    return {
        enabled: !!cfg.superModeEnabled && cfg.masterToggle !== false,
        features: cfg.superModeFeatures || {},
        options: { pvPlies, hudCorner, hudCompact }
    };
}
function fmtMoveArrow(uci) {
    if (!uci || uci.length < 4) return String(uci || '');
    return `${uci.slice(0, 2)}→${uci.slice(2, 4)}${uci[4] ? `=${uci[4].toUpperCase()}` : ''}`;
}
function fmtCompactNum(n) {
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(Math.round(n));
}
function computeWhiteWinPercent(analysis) {
    if (!analysis) return null;
    if (analysis.mate !== null && analysis.mate !== undefined && Number.isFinite(Number(analysis.mate))) {
        const m = Number(analysis.mate);
        if (m > 0) return 100;
        if (m < 0) return 0;
    }
    const cp = Number.isFinite(Number(analysis.rawCp))
        ? Number(analysis.rawCp)
        : Number.isFinite(Number(analysis.evaluation))
            ? Number(analysis.evaluation) * 100
            : null;
    if (cp === null || !Number.isFinite(cp)) return null;
    const clampedCp = Math.max(-4000, Math.min(4000, cp));
    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clampedCp)) - 1);
}
function recordSuperModeDepthSnapshot(fen, analysis) {
    if (!fen || !analysis) return;
    let fenMap = superModeSnapshotsByFen.get(fen);
    if (!fenMap) {
        fenMap = new Map();
        superModeSnapshotsByFen.set(fen, fenMap);
        if (superModeSnapshotsByFen.size > 120) {
            superModeSnapshotsByFen.delete(superModeSnapshotsByFen.keys().next().value);
        }
    }
    if (Array.isArray(analysis.depthSnapshots)) {
        for (const snap of analysis.depthSnapshots) {
            if (snap && snap.depth > 0 && snap.move) fenMap.set(snap.depth, snap);
        }
    }
    if (analysis.depth > 0 && analysis.move) {
        fenMap.set(analysis.depth, analysis);
    }
}
function getConsensusSummary(fen) {
    const fenMap = superModeSnapshotsByFen.get(fen);
    if (!fenMap || fenMap.size < 2) return null;
    const ordered = Array.from(fenMap.values()).sort((a, b) => a.depth - b.depth);
    const shallow = ordered[0];
    const deep = ordered[ordered.length - 1];
    if (!shallow || !deep || deep.depth <= shallow.depth || !shallow.move || !deep.move) return null;
    const agreed = shallow.move === deep.move;
    const evalDelta = Number.isFinite(shallow.evaluation) && Number.isFinite(deep.evaluation)
        ? deep.evaluation - shallow.evaluation
        : null;
    return {
        agreed,
        shallowDepth: shallow.depth,
        shallowMove: shallow.move,
        deepDepth: deep.depth,
        deepMove: deep.move,
        evalDelta
    };
}
function fenToPieceBoard(fen) {
    const placement = (fen || '').split(' ')[0];
    const rows = placement.split('/');
    if (rows.length !== 8) return null;
    const board = Array(64).fill(null); // rank 1 starts at index 0
    for (let row = 0; row < 8; row++) {
        let file = 0;
        for (const ch of rows[row]) {
            if (/^[1-8]$/.test(ch)) { file += Number(ch); continue; }
            if (!/[pnbrqkPNBRQK]/.test(ch) || file > 7) return null;
            const rank = 7 - row;
            board[rank * 8 + file] = { type: ch.toLowerCase(), color: ch === ch.toUpperCase() ? 'w' : 'b', square: `${'abcdefgh'[file]}${rank + 1}` };
            file++;
        }
        if (file !== 8) return null;
    }
    return board;
}
function attackersOf(board, targetIndex, color) {
    const tf = targetIndex % 8, tr = Math.floor(targetIndex / 8), found = [];
    for (let i = 0; i < 64; i++) {
        const piece = board[i];
        if (!piece || piece.color !== color || i === targetIndex) continue;
        const ff = i % 8, fr = Math.floor(i / 8);
        const dx = tf - ff, dy = tr - fr, ax = Math.abs(dx), ay = Math.abs(dy);
        let attacks = false;
        if (piece.type === 'p') attacks = ax === 1 && dy === (color === 'w' ? 1 : -1);
        else if (piece.type === 'n') attacks = (ax === 1 && ay === 2) || (ax === 2 && ay === 1);
        else if (piece.type === 'k') attacks = Math.max(ax, ay) === 1;
        else {
            const diagonal = ax === ay && ax > 0;
            const straight = (dx === 0) !== (dy === 0);
            const canLine = piece.type === 'q' ? (diagonal || straight) : piece.type === 'b' ? diagonal : piece.type === 'r' ? straight : false;
            if (canLine) {
                const sx = Math.sign(dx), sy = Math.sign(dy);
                let x = ff + sx, y = fr + sy, clear = true;
                while (x !== tf || y !== tr) {
                    if (board[y * 8 + x]) { clear = false; break; }
                    x += sx; y += sy;
                }
                attacks = clear;
            }
        }
        if (attacks) found.push(piece);
    }
    return found;
}
function summarizeSuperModePosition(fen) {
    const board = fenToPieceBoard(fen);
    if (!board) return null;
    const counts = { w: { p:0,n:0,b:0,r:0,q:0,k:0 }, b: { p:0,n:0,b:0,r:0,q:0,k:0 } };
    const material = { w:0, b:0 };
    for (const piece of board) if (piece) { counts[piece.color][piece.type]++; material[piece.color] += SUPER_PIECE_VALUES[piece.type]; }
    const captured = { w: {}, b: {}, wValue: 0, bValue: 0 };
    for (const color of ['w','b']) for (const type of Object.keys(SUPER_START_COUNTS)) {
        const missing = Math.max(0, SUPER_START_COUNTS[type] - counts[color][type]);
        captured[color][type] = missing;
        captured[color === 'w' ? 'wValue' : 'bValue'] += missing * SUPER_PIECE_VALUES[type];
    }
    const myColor = getMyColor();
    const enemyColor = myColor === 'w' ? 'b' : 'w';
    const attacked = [], hanging = [];
    for (let i = 0; i < 64; i++) {
        const piece = board[i];
        if (!piece || piece.color !== myColor || piece.type === 'k') continue;
        const attackers = attackersOf(board, i, enemyColor);
        if (!attackers.length) continue;
        const defenders = attackersOf(board, i, myColor);
        const entry = { square: piece.square, type: piece.type, value: SUPER_PIECE_VALUES[piece.type], attackers: attackers.length, defenders: defenders.length };
        attacked.push(entry);
        if (!defenders.length) hanging.push(entry);
    }
    const centerSquares = [3 + 3*8, 4 + 3*8, 3 + 4*8, 4 + 4*8];
    const centerControlledSquares = centerSquares.filter(i => attackersOf(board, i, myColor).length > 0).map(i => `${'abcdefgh'[i % 8]}${Math.floor(i / 8) + 1}`);
    const centerControl = centerControlledSquares.length;
    const originalMinorSquares = myColor === 'w' ? ['b1','g1','c1','f1'] : ['b8','g8','c8','f8'];
    let homeMinorCount = 0;
    for (const sq of originalMinorSquares) {
        const file = 'abcdefgh'.indexOf(sq[0]), rank = Number(sq[1]) - 1;
        const piece = board[rank * 8 + file];
        if (piece && piece.color === myColor && ['n','b'].includes(piece.type)) homeMinorCount++;
    }
    const remainingMinor = board.filter(piece => piece && piece.color === myColor && ['n','b'].includes(piece.type)).length;
    const developedMinor = Math.max(0, remainingMinor - homeMinorCount);
    return { board, counts, material, captured, attacked, hanging, centerControl, centerControlledSquares, developedMinor, myColor };
}
function fmtEval(value) { return `${value > 0 ? '+' : ''}${value.toFixed(2)}`; }
function detectLastMoveSquares(previousFen, currentFen) {
    const before = fenToPieceBoard(previousFen), after = fenToPieceBoard(currentFen);
    if (!before || !after) return null;
    const changed = [];
    for (let i = 0; i < 64; i++) {
        const a = before[i], b = after[i];
        if ((a?.color || '') !== (b?.color || '') || (a?.type || '') !== (b?.type || '')) changed.push(i);
    }
    const kingFrom = changed.find(i => before[i]?.type === 'k' && !after[i]);
    const kingTo = changed.find(i => after[i]?.type === 'k' && !before[i]);
    if (kingFrom !== undefined && kingTo !== undefined) return { from: before[kingFrom].square, to: after[kingTo].square, mover: before[kingFrom].color };
    const destinations = changed.filter(i => after[i] && (!before[i] || before[i].color !== after[i].color || before[i].type !== after[i].type));
    if (!destinations.length) return null;
    const toIndex = destinations[0];
    const mover = after[toIndex].color;
    const sources = changed.filter(i => before[i]?.color === mover && (!after[i] || after[i].color !== mover || after[i].type !== before[i].type));
    const fromIndex = sources.find(i => before[i]?.type === after[toIndex]?.type) ?? sources[0];
    if (fromIndex === undefined) return { from: null, to: after[toIndex].square, mover };
    return { from: before[fromIndex].square, to: after[toIndex].square, mover };
}
function addSuperArrowSvg(parent, uci, flipped, { className, markerId, fill }) {
    if (!uci || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return;
    const from = superModeSquarePosition(uci.slice(0, 2), flipped);
    const to = superModeSquarePosition(uci.slice(2, 4), flipped);
    if (!from || !to) return;
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.classList.add(className);
    const defs = document.createElementNS(svgNS, 'defs');
    const marker = document.createElementNS(svgNS, 'marker');
    marker.setAttribute('id', markerId);
    marker.setAttribute('markerWidth', '5');
    marker.setAttribute('markerHeight', '5');
    marker.setAttribute('refX', '4');
    marker.setAttribute('refY', '2.5');
    marker.setAttribute('orient', 'auto');
    const tip = document.createElementNS(svgNS, 'path');
    tip.setAttribute('d', 'M0,0 L5,2.5 L0,5 Z');
    tip.setAttribute('fill', fill);
    marker.appendChild(tip);
    defs.appendChild(marker);
    svg.appendChild(defs);
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', String((from.x + 0.5) * 12.5));
    line.setAttribute('y1', String((from.y + 0.5) * 12.5));
    line.setAttribute('x2', String((to.x + 0.5) * 12.5));
    line.setAttribute('y2', String((to.y + 0.5) * 12.5));
    line.setAttribute('marker-end', `url(#${markerId})`);
    svg.appendChild(line);
    parent.appendChild(svg);
}
function addSuperOpponentArrow(parent, uci, flipped) {
    addSuperArrowSvg(parent, uci, flipped, {
        className: 'ch-sm-opponent-arrow',
        markerId: 'ch-sm-opponent-arrowhead',
        fill: '#c084fc'
    });
}
function addSuperPonderArrow(parent, uci, flipped) {
    addSuperArrowSvg(parent, uci, flipped, {
        className: 'ch-sm-ponder-arrow',
        markerId: 'ch-sm-ponder-arrowhead',
        fill: '#f59e0b'
    });
}
function addSuperPvLineOverlay(parent, pvList, flipped, myTurn) {
    if (!Array.isArray(pvList) || pvList.length < 2) return;
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.classList.add('ch-sm-pv-svg');

    for (let idx = 1; idx < pvList.length; idx++) {
        const uci = pvList[idx];
        if (!uci || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) continue;
        const from = superModeSquarePosition(uci.slice(0, 2), flipped);
        const to = superModeSquarePosition(uci.slice(2, 4), flipped);
        if (!from || !to) continue;
        const isMyStep = myTurn ? (idx % 2 === 0) : (idx % 2 === 1);
        const stroke = isMyStep ? 'rgba(56, 189, 248, 0.72)' : 'rgba(245, 158, 11, 0.72)';

        const line = document.createElementNS(svgNS, 'line');
        line.setAttribute('x1', String((from.x + 0.5) * 12.5));
        line.setAttribute('y1', String((from.y + 0.5) * 12.5));
        line.setAttribute('x2', String((to.x + 0.5) * 12.5));
        line.setAttribute('y2', String((to.y + 0.5) * 12.5));
        line.setAttribute('stroke', stroke);
        svg.appendChild(line);

        const cell = document.createElement('div');
        cell.className = `ch-sm-board-cell ch-sm-pv-cell ${isMyStep ? 'is-my-ply' : 'is-opp-ply'}`;
        cell.style.left = `${to.x * 12.5}%`;
        cell.style.top = `${to.y * 12.5}%`;
        const badge = document.createElement('span');
        badge.className = 'ch-sm-pv-step';
        badge.textContent = String(idx + 1);
        cell.appendChild(badge);
        parent.appendChild(cell);
    }
    if (svg.childElementCount) parent.appendChild(svg);
}
function addSuperEvalSparkline(hud, sessionItems, myColor) {
    const scored = sessionItems.filter(item => Number.isFinite(item.evaluation) || Number.isFinite(item.mate)).slice(-24);
    if (scored.length < 2) return;
    const vals = scored.map(item => {
        if (item.mate !== null && item.mate !== undefined && Number.isFinite(item.mate)) {
            return item.mate > 0 ? 6 : -6;
        }
        return Math.max(-6, Math.min(6, Number(item.evaluation) || 0));
    });
    const wrap = document.createElement('div');
    wrap.className = 'ch-sm-hud-item ch-sm-hud-sparkline';
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 22');
    svg.setAttribute('width', '96');
    svg.setAttribute('height', '20');

    const mid = document.createElementNS(svgNS, 'line');
    mid.setAttribute('x1', '0');
    mid.setAttribute('y1', '11');
    mid.setAttribute('x2', '100');
    mid.setAttribute('y2', '11');
    mid.setAttribute('stroke', 'rgba(255,255,255,0.18)');
    mid.setAttribute('stroke-width', '0.8');
    mid.setAttribute('stroke-dasharray', '2 2');
    svg.appendChild(mid);

    const points = vals.map((v, i) => {
        const x = (i / Math.max(1, vals.length - 1)) * 96 + 2;
        const y = 11 - (v / 6) * 9;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const lastVal = vals[vals.length - 1];
    const isGoodForMe = myColor === 'w' ? lastVal >= 0 : lastVal <= 0;
    const strokeColor = Math.abs(lastVal) < 0.35 ? '#93c5fd' : (isGoodForMe ? '#4ade80' : '#f87171');

    const poly = document.createElementNS(svgNS, 'polyline');
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', strokeColor);
    poly.setAttribute('stroke-width', '1.6');
    poly.setAttribute('stroke-linecap', 'round');
    poly.setAttribute('stroke-linejoin', 'round');
    poly.setAttribute('points', points);
    svg.appendChild(poly);

    const lastCoords = points.split(' ').pop().split(',');
    const dot = document.createElementNS(svgNS, 'circle');
    dot.setAttribute('cx', lastCoords[0]);
    dot.setAttribute('cy', lastCoords[1]);
    dot.setAttribute('r', '2');
    dot.setAttribute('fill', strokeColor);
    svg.appendChild(dot);

    wrap.appendChild(svg);
    hud.appendChild(wrap);
}
function superModeClearBoardOverlay() {
    window.chessHelperUi?.clearSuperModeLayer?.();
    if (superModeBoardOverlay?.isConnected) superModeBoardOverlay.remove();
    superModeBoardOverlay = null;
    superModeOverlayBoard = null;
    superModeOverlayRenderKey = '';
}
function superModeGetOverlay(board) {
    if (!board) return null;
    const sharedLayer = window.chessHelperUi?.getSuperModeLayer?.(board);
    if (sharedLayer) {
        superModeBoardOverlay = sharedLayer;
        superModeOverlayBoard = board;
        return sharedLayer;
    }
    return null;
}
function superModeSquarePosition(square, flipped) {
    const file = 'abcdefgh'.indexOf(square?.[0]);
    const rank = Number(square?.[1]);
    if (file < 0 || rank < 1 || rank > 8) return null;
    return { x: flipped ? 7 - file : file, y: flipped ? rank - 1 : 8 - rank };
}
function addSuperHud(parent, text, className = '') {
    if (!text) return;
    const item = document.createElement('span');
    item.className = `ch-sm-hud-item ${className}`.trim();
    item.textContent = text;
    parent.appendChild(item);
}
function addSuperSquareMark(parent, square, flipped, className, text = '') {
    const pos = superModeSquarePosition(square, flipped);
    if (!pos) return;
    const cell = document.createElement('div');
    cell.className = `ch-sm-board-cell ${className}`;
    cell.style.left = `${pos.x * 12.5}%`;
    cell.style.top = `${pos.y * 12.5}%`;
    if (text) {
        const mark = document.createElement('span');
        mark.className = 'ch-sm-square-mark';
        mark.textContent = text;
        cell.appendChild(mark);
    }
    parent.appendChild(cell);
}
function renderSuperModeBoard(fen = superModeCurrentFen) {
    if (isAccessBlocked()) {
        superModeClearBoardOverlay();
        return;
    }
    const cfg = getSuperModeConfig();
    if (!cfg.enabled || !fen || !Object.values(cfg.features).some(Boolean)) {
        superModeClearBoardOverlay();
        if (window.chessHelperStreamerState) {
            window.chessHelperStreamerState.superMode = null;
            window.syncStreamerCompanion?.();
        }
        return;
    }
    const boardEl = getBoard();
    if (!boardEl) return;
    const f = cfg.features;
    const opts = cfg.options;
    const flipped = boardEl.classList.contains('flipped');
    const activeAnalysis = superModeLatestAnalysis && superModeLatestAnalysis.fen === fen ? superModeLatestAnalysis : null;
    const displayedAnalysis = activeAnalysis || superModeLatestAnalysis;
    const moveEvent = superModeMoveEvent && superModeMoveEvent.fen === fen ? superModeMoveEvent : null;
    const opponentMove = superModeOpponentBestMove && superModeOpponentBestMove.fen === fen && (fen.split(' ')[1] || 'w') !== getMyColor() ? superModeOpponentBestMove : null;
    const consensus = f.depthConsensus ? getConsensusSummary(fen) : null;
    const pvList = activeAnalysis
        ? (Array.isArray(activeAnalysis.pv) && activeAnalysis.pv.length
            ? activeAnalysis.pv
            : (typeof activeAnalysis.continuation === 'string' ? activeAnalysis.continuation.trim().split(/\s+/).filter(Boolean) : []))
        : [];
    const renderKey = JSON.stringify({
        fen, flipped, features: f, options: opts,
        eval: displayedAnalysis ? [displayedAnalysis.evaluation, displayedAnalysis.rawCp, displayedAnalysis.mate, displayedAnalysis.depth, displayedAnalysis.nps, displayedAnalysis.time, displayedAnalysis.bound, displayedAnalysis.cached, displayedAnalysis.ponder, displayedAnalysis.continuation] : (superModeLastEval ? [superModeLastEval.evaluation, superModeLastEval.depth] : null),
        moveQuality: superModeMoveQuality,
        moveEvent, opponentMove: opponentMove?.move || '',
        consensus,
        pvSlice: f.pvLine ? pvList.slice(0, opts.pvPlies) : null,
        sessionLen: f.evalGraph ? superModeSession.length : 0,
        alternatives: superModeApiData.alternatives?.pvs?.[1]?.moves || superModeApiData.alternatives?.message || '',
        opening: superModeApiData.opening?.moves?.[0]?.uci || superModeApiData.opening?.message || '',
        tablebase: [superModeApiData.tablebase?.category, superModeApiData.tablebase?.dtz, superModeApiData.tablebase?.message],
        review: superModeSessionReview
    });
    if (window.chessHelper?.streamerProof) {
        superModeClearBoardOverlay();
        const local = summarizeSuperModePosition(fen);
        const evalSource = displayedAnalysis && Number.isFinite(displayedAnalysis.evaluation) ? displayedAnalysis : superModeLastEval;
        const winSource = (displayedAnalysis && (Number.isFinite(displayedAnalysis.evaluation) || displayedAnalysis.mate !== null)) ? displayedAnalysis : superModeLastEval;
        const whiteWin = computeWhiteWinPercent(winSource);
        const ponderUci = (f.ponderArrow && activeAnalysis) ? (activeAnalysis.ponder || pvList[1] || '') : '';
        if (window.chessHelperStreamerState && local) {
            window.chessHelperStreamerState.superMode = {
                hudCorner: opts.hudCorner,
                hudCompact: opts.hudCompact,
                evalBar: Boolean(f.evaluation),
                evaluation: Number.isFinite(evalSource?.evaluation) ? evalSource.evaluation : null,
                depth: evalSource?.depth || null,
                mate: (f.mate && activeAnalysis && activeAnalysis.mate !== null) ? activeAnalysis.mate : null,
                winPercent: (f.winChance && whiteWin !== null) ? Math.round(local.myColor === 'w' ? whiteWin : 100 - whiteWin) : null,
                ponder: /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(ponderUci) ? ponderUci : '',
                pv: f.pvLine ? pvList.slice(0, opts.pvPlies) : [],
                hanging: f.hanging ? local.hanging.map(p => p.square) : [],
                attacked: f.threats ? local.attacked.map(p => p.square) : [],
                center: f.activity ? local.centerControlledSquares : [],
                opponentBest: (f.opponentBestMove && opponentMove?.move) ? opponentMove.move : '',
                blunder: (f.blunders && moveEvent?.kind === 'blunder') ? moveEvent : null,
                materialDiff: f.material ? (local.material[local.myColor] - local.material[local.myColor === 'w' ? 'b' : 'w']) : null,
            };
            window.syncStreamerCompanion?.();
        }
        return;
    }
    if (superModeOverlayBoard === boardEl && superModeBoardOverlay?.isConnected && superModeOverlayRenderKey === renderKey) return;
    const local = summarizeSuperModePosition(fen);
    if (!local) return;
    const overlay = superModeGetOverlay(boardEl);
    if (!overlay) return;
    overlay.replaceChildren();
    superModeOverlayRenderKey = renderKey;
    const hud = document.createElement('div');
    hud.className = [
        'ch-sm-board-hud',
        opts.hudCorner === 'bottom-left' ? 'is-bottom-left' : '',
        opts.hudCompact ? 'is-compact' : ''
    ].filter(Boolean).join(' ');

    if (f.hanging) for (const piece of local.hanging) addSuperSquareMark(overlay, piece.square, flipped, 'is-hanging', '!');
    if (f.threats) {
        const already = new Set(f.hanging ? local.hanging.map(piece => piece.square) : []);
        for (const piece of local.attacked) if (!already.has(piece.square)) addSuperSquareMark(overlay, piece.square, flipped, 'is-attacked', '×');
    }
    if (f.activity) for (const square of local.centerControlledSquares) addSuperSquareMark(overlay, square, flipped, 'is-center', '');

    if (f.pvLine && activeAnalysis && pvList.length >= 2) {
        const slicedPv = pvList.slice(0, opts.pvPlies);
        const myTurnNow = (fen.split(' ')[1] || 'w') === local.myColor;
        addSuperPvLineOverlay(overlay, slicedPv, flipped, myTurnNow);
        addSuperHud(hud, `LINE ${slicedPv.join(' ')}`, 'is-pv');
    }

    if (f.ponderArrow && activeAnalysis) {
        const myTurnNow = (fen.split(' ')[1] || 'w') === local.myColor;
        const ponderUci = activeAnalysis.ponder || (pvList[1] || '');
        if (ponderUci && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(ponderUci)) {
            if (myTurnNow) {
                addSuperPonderArrow(overlay, ponderUci, flipped);
                addSuperHud(hud, `REPLY ${fmtMoveArrow(ponderUci)}`, 'is-ponder');
            } else if (!opponentMove) {
                addSuperPonderArrow(overlay, ponderUci, flipped);
                addSuperHud(hud, `NEXT ${fmtMoveArrow(ponderUci)}`, 'is-ponder');
            }
        }
    }

    if (f.material) {
        const diff = local.material[local.myColor] - local.material[local.myColor === 'w' ? 'b' : 'w'];
        if (diff !== 0) addSuperHud(hud, `${diff > 0 ? 'YOU' : 'OPP'} +${Math.abs(diff)} MATERIAL`, diff > 0 ? 'is-positive' : 'is-negative');
    }
    if (f.captured) {
        const w = local.captured.wValue, b = local.captured.bValue;
        if (w + b > 0) addSuperHud(hud, `LOST W${w} · B${b}`, 'is-muted');
    }
    if (f.evaluation) {
        // Keep the evaluation rail mounted while a new position is being analysed.
        // Retain the last known score instead of removing/recreating the bar between FENs.
        const evalSource = displayedAnalysis && Number.isFinite(displayedAnalysis.evaluation)
            ? displayedAnalysis
            : superModeLastEval;
        const evalValue = Number.isFinite(evalSource?.evaluation) ? evalSource.evaluation : null;
        addSuperHud(hud, evalValue === null ? 'EVAL —' : `EVAL ${fmtEval(evalValue)} · D${evalSource?.depth || '—'}`, 'is-eval');
        const whitePct = evalValue === null ? 50 : Math.max(4, Math.min(96, 50 + evalValue * 8));
        const track = document.createElement('div');
        track.className = 'ch-sm-eval-track';
        const fill = document.createElement('div');
        fill.className = 'ch-sm-eval-fill';
        fill.style.height = `${whitePct}%`;
        track.appendChild(fill);
        overlay.appendChild(track);
    }
    if (f.winChance) {
        const winSource = (displayedAnalysis && (Number.isFinite(displayedAnalysis.evaluation) || displayedAnalysis.mate !== null))
            ? displayedAnalysis
            : superModeLastEval;
        const whiteWin = computeWhiteWinPercent(winSource);
        if (whiteWin !== null) {
            const myWin = Math.round(local.myColor === 'w' ? whiteWin : 100 - whiteWin);
            let evalSuffix = '';
            if (winSource?.mate !== null && winSource?.mate !== undefined && Number.isFinite(Number(winSource.mate))) {
                const m = Number(winSource.mate);
                evalSuffix = m > 0 ? ` +M${m}` : ` -M${Math.abs(m)}`;
            } else {
                const rawEval = Number.isFinite(Number(winSource?.evaluation))
                    ? Number(winSource.evaluation)
                    : (Number.isFinite(Number(winSource?.rawCp)) ? Number(winSource.rawCp) / 100 : null);
                if (rawEval !== null && Number.isFinite(rawEval)) {
                    const rounded = Math.abs(rawEval) < 0.05 ? 0 : rawEval;
                    evalSuffix = ` ${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`;
                }
            }
            addSuperHud(hud, `WIN ${myWin}%${evalSuffix}`, myWin >= 58 ? 'is-positive' : myWin <= 42 ? 'is-negative' : 'is-eval');
        }
    }
    if (f.mate) {
        const a = superModeLatestAnalysis;
        if (a && a.fen === fen && a.mate !== null) addSuperHud(hud, `MATE ${Math.abs(a.mate)}`, 'is-mate');
    }
    if (f.depthConsensus && consensus) {
        if (consensus.agreed) {
            addSuperHud(hud, `D${consensus.shallowDepth}=D${consensus.deepDepth} LOCKED · ${fmtMoveArrow(consensus.deepMove)}`, 'is-consensus-locked');
        } else {
            addSuperHud(hud, `TRAP SHIFT · D${consensus.shallowDepth} ${fmtMoveArrow(consensus.shallowMove)} → D${consensus.deepDepth} ${fmtMoveArrow(consensus.deepMove)}`, 'is-warning');
        }
    }
    if (f.moveQuality && superModeMoveQuality) {
        const qualityMatch = superModeMoveQuality.match(/^(Blunder|Mistake|Inaccuracy|Strong move) estimate · eval (loss|gain) ([0-9.]+)/i);
        const shortQuality = qualityMatch ? `${qualityMatch[1].toUpperCase()} · ${qualityMatch[2].toUpperCase()} ${qualityMatch[3]}` : (superModeMoveQuality.startsWith('Small evaluation change') ? `MOVE ${superModeMoveQuality.match(/[+-][0-9.]+/)?.[0] || 'UPDATED'}` : superModeMoveQuality);
        addSuperHud(hud, shortQuality, /blunder|mistake/i.test(shortQuality) ? 'is-warning' : '');
    }

    if (f.blunders && moveEvent?.kind === 'blunder') {
        const moverLabel = moveEvent.mover === getMyColor() ? 'YOUR BLUNDER' : 'OPPONENT BLUNDER';
        addSuperHud(hud, `${moverLabel} · −${moveEvent.loss.toFixed(2)}`, 'is-warning');
        if (moveEvent.from) addSuperSquareMark(overlay, moveEvent.from, flipped, 'is-blunder-from', '');
        if (moveEvent.to) addSuperSquareMark(overlay, moveEvent.to, flipped, 'is-blunder-to', '!');
    }
    if (f.evalDrop && moveEvent?.kind === 'drop') {
        const moverLabel = moveEvent.mover === getMyColor() ? 'YOUR MOVE' : 'OPP MOVE';
        // Deliberately text-only: evaluation drops do not draw an arrow or move line.
        addSuperHud(hud, `${moverLabel} · EVAL DROP −${moveEvent.loss.toFixed(2)}`, 'is-eval-drop');
    }
    if (f.opponentBestMove && opponentMove) {
        addSuperHud(hud, `OPPONENT BEST · ${opponentMove.move.slice(0,2)}→${opponentMove.move.slice(2,4)}`, 'is-opponent-best');
        addSuperOpponentArrow(overlay, opponentMove.move, flipped);
    }

    if (f.engineTelemetry && activeAnalysis) {
        const parts = [];
        const ver = String(activeAnalysis.version || '').includes('19') ? 'SF19' : 'ENG';
        parts.push(`${ver} D${activeAnalysis.depth || '—'}${activeAnalysis.seldepth ? `/${activeAnalysis.seldepth}` : ''}`);
        if (Number.isFinite(activeAnalysis.nps)) parts.push(`${fmtCompactNum(activeAnalysis.nps)} nps`);
        if (Number.isFinite(activeAnalysis.time)) parts.push(activeAnalysis.time >= 1000 ? `${(activeAnalysis.time / 1000).toFixed(1)}s` : `${activeAnalysis.time}ms`);
        if (activeAnalysis.cached) parts.push('CACHED');
        else if (activeAnalysis.deduplicated) parts.push('SHARED');
        if (activeAnalysis.bound === 'lowerbound') parts.push('LOWER');
        else if (activeAnalysis.bound === 'upperbound') parts.push('UPPER');
        if (activeAnalysis.terminal) parts.push('TERMINAL');
        addSuperHud(hud, parts.join(' · '), 'is-telemetry');
    }

    if (f.evalGraph) {
        addSuperEvalSparkline(hud, superModeSession, local.myColor);
    }

    if (f.alternatives) {
        const alt = superModeApiData.alternatives;
        const line = alt?.pvs?.[1]?.moves;
        if (line) addSuperHud(hud, `ALT ${line.split(' ').slice(0, 3).join(' ')}`, 'is-lookup');
    }
    if (f.openingExplorer) {
        const opening = superModeApiData.opening;
        const first = opening?.moves?.[0];
        if (first) {
            const games = (first.white || 0) + (first.draws || 0) + (first.black || 0);
            addSuperHud(hud, `BOOK ${first.san || first.uci || '?'} · ${games.toLocaleString()} games`, 'is-lookup');
        }
    }
    if (f.tablebase) {
        const tb = superModeApiData.tablebase;
        if (tb?.category) addSuperHud(hud, `TABLEBASE ${String(tb.category).toUpperCase()} · DTZ ${tb.dtz ?? '—'}`, 'is-lookup');
    }
    if (f.review && superModeSessionReview) addSuperHud(hud, superModeSessionReview, 'is-review');
    if (hud.childElementCount) overlay.appendChild(hud);
}
function updateSuperModeLocal(fen) {
    superModeCurrentFen = fen;
    const cfg = getSuperModeConfig();
    if (!cfg.enabled) { superModeClearBoardOverlay(); if (superModeAuxController) superModeAuxController.abort(); superModeAuxKey = ''; return; }
    renderSuperModeBoard(fen);
    // Run optional network lookups only on the user's turn to limit API traffic.
    if ((fen.split(' ')[1] || 'w') !== getMyColor()) {
        if (superModeAuxController) superModeAuxController.abort();
        superModeAuxController = null;
        superModeAuxKey = '';
        return;
    }
    loadSuperModeApis(fen);
}
function handleSuperModeEngineAnalysis(fen, analysis) {
    if (getFEN() !== fen) return;
    recordSuperModeDepthSnapshot(fen, analysis);

    // Keep a tiny in-memory evaluation trail from normal engine results. This adds no API calls
    // and allows Post-game review to be enabled after a game has started.
    const priorSessionIndex = superModeSession.findIndex(item => item.fen === fen);
    const sessionItem = {
        fen,
        evaluation: analysis.evaluation,
        rawCp: analysis.rawCp ?? null,
        mate: analysis.mate,
        depth: analysis.depth,
        at: Date.now()
    };
    if (priorSessionIndex >= 0) {
        if ((analysis.depth || 0) >= (superModeSession[priorSessionIndex].depth || 0)) superModeSession[priorSessionIndex] = sessionItem;
    } else {
        superModeSession.push(sessionItem);
        if (superModeSession.length > 120) superModeSession.shift();
    }
    const cfg = getSuperModeConfig();
    if (!cfg.enabled) return;

    const currentDepthOnFen = superModeLatestAnalysis?.fen === fen ? (superModeLatestAnalysis.depth || 0) : 0;
    if (analysis.evaluation !== null && Number.isFinite(analysis.evaluation)) {
        const previous = superModeLastEval;
        if (previous && previous.fen !== fen && Number.isFinite(previous.evaluation)) {
            const active = (fen.split(' ')[1] || 'w');
            const lastMover = active === 'w' ? 'b' : 'w';
            const gain = lastMover === 'w' ? analysis.evaluation - previous.evaluation : previous.evaluation - analysis.evaluation;
            const loss = -gain;
            const moveSquares = detectLastMoveSquares(previous.fen, fen);
            superModeMoveEvent = loss >= 0.35 ? {
                fen, kind: loss >= 1.5 ? 'blunder' : 'drop', loss, mover: moveSquares?.mover || lastMover,
                from: moveSquares?.from || null, to: moveSquares?.to || null
            } : null;
            if (loss >= 1.5) superModeMoveQuality = `Blunder estimate · eval loss ${loss.toFixed(2)}`;
            else if (loss >= 0.8) superModeMoveQuality = `Mistake estimate · eval loss ${loss.toFixed(2)}`;
            else if (loss >= 0.35) superModeMoveQuality = `Inaccuracy estimate · eval loss ${loss.toFixed(2)}`;
            else if (gain >= 0.35) superModeMoveQuality = `Strong move estimate · eval gain ${gain.toFixed(2)}`;
            else superModeMoveQuality = `Small evaluation change · ${gain >= 0 ? '+' : ''}${gain.toFixed(2)} from the last observed position`;
        }
        if ((analysis.depth || 0) >= currentDepthOnFen) {
            superModeLastEval = { fen, evaluation: analysis.evaluation, rawCp: analysis.rawCp ?? null, mate: analysis.mate ?? null, depth: analysis.depth };
        }
    }
    if ((analysis.depth || 0) >= currentDepthOnFen) {
        superModeLatestAnalysis = { ...analysis, fen };
    }
    renderSuperModeBoard(fen);
}
function requestSuperModeOpponentBestMove(fen) {
    const cfg = getSuperModeConfig();
    const features = cfg.features || {};
    const needsOpponentAnalysis = !!(
        features.opponentBestMove || features.evaluation || features.mate || features.moveQuality ||
        features.blunders || features.evalDrop || features.ponderArrow || features.pvLine ||
        features.depthConsensus || features.winChance || features.engineTelemetry || features.evalGraph
    );
    if (!cfg.enabled || !needsOpponentAnalysis || (fen.split(' ')[1] || 'w') === getMyColor()) return;
    if (superModeOpponentBestMove?.fen === fen || superModeOpponentRequestFen === fen) return;
    superModeOpponentRequestFen = fen;
    const controller = activeAnalysisController || (activeAnalysisController = new AbortController());
    const arrows = window.chessHelper?.arrows || {};
    const visibleDepths = ['d5','d10','d15'].filter(key => arrows[key]?.show).map(key => Number(arrows[key]?.depth) || 0);
    const fallbackDepth = Number(arrows.d10?.depth) || 10;
    const depth = Math.max(1, Math.min(getMaxAllowedLocalDepth(), Math.max(0, ...visibleDepths) || fallbackDepth));
    fetchEngineBestMove(fen, depth, controller.signal).then(move => {
        const currentFeatures = getSuperModeConfig().features || {};
        const stillNeeded = currentFeatures.opponentBestMove || currentFeatures.evaluation || currentFeatures.mate || currentFeatures.moveQuality || currentFeatures.blunders || currentFeatures.evalDrop || currentFeatures.ponderArrow || currentFeatures.pvLine || currentFeatures.depthConsensus || currentFeatures.winChance || currentFeatures.engineTelemetry || currentFeatures.evalGraph;
        if (!move || controller.signal.aborted || getFEN() !== fen || !stillNeeded) return;
        superModeOpponentBestMove = { fen, move, depth: engineAnalysisCache.get(fen)?.depth || depth };
        renderSuperModeBoard(fen);
    }).catch(error => {
        if (error?.name !== 'AbortError') console.warn('[ChessHelper] Opponent best-move analysis failed', error);
    }).finally(() => {
        if (superModeOpponentRequestFen === fen) superModeOpponentRequestFen = '';
    });
}
function countFenPieces(fen) { return (fen.split(' ')[0].match(/[pnbrqk]/gi) || []).length; }
async function loadSuperModeApis(fen) {
    const cfg = getSuperModeConfig(), f = cfg.features;
    if (!cfg.enabled) return;
    const wants = ['openingExplorer','alternatives','tablebase'].filter(key => f[key]);
    if (!wants.length) { if (superModeAuxController) superModeAuxController.abort(); superModeAuxController = null; superModeAuxKey = ''; return; }
    const key = `${fen}|${wants.join(',')}`;
    if (key === superModeAuxKey) return;
    if (superModeAuxController) superModeAuxController.abort();
    superModeAuxController = new AbortController();
    const signal = superModeAuxController.signal;
    superModeAuxKey = key;
    for (const feature of wants) {
        const target = feature === 'openingExplorer' ? 'opening' : feature === 'tablebase' ? 'tablebase' : 'alternatives';
        superModeApiData[target] = superModeAuxCache.has(`${feature}|${fen}`)
            ? superModeAuxCache.get(`${feature}|${fen}`)
            : { message: 'Loading…' };
    }
    renderSuperModeBoard(fen);
    const current = () => !signal.aborted && getFEN() === fen && getSuperModeConfig().enabled;
    const tasks = [];
    const lookupFen = getCloudLookupFens(fen)[0] || fen;
    if (f.openingExplorer && !superModeAuxCache.has(`openingExplorer|${fen}`)) tasks.push((async () => {
        const url = `https://explorer.lichess.org/lichess?fen=${encodeURIComponent(lookupFen)}&moves=5&topGames=0&recentGames=0`;
        const data = await fetchJsonWithRetry(url, { signal, headers: { 'Accept':'application/json' } }, 'SuperMode Opening Explorer');
        if (!current()) return;
        const value = data && data !== false ? data : { message: data === false ? 'API access denied or unavailable.' : 'No opening data found for this position.' };
        setBoundedCache(superModeAuxCache, `openingExplorer|${fen}`, value, 300); superModeApiData.opening = value; renderSuperModeBoard(fen);
    })());
    if (f.alternatives && !superModeAuxCache.has(`alternatives|${fen}`)) tasks.push((async () => {
        const url = `https://lichess.org/api/cloud-eval?fen=${encodeURIComponent(lookupFen)}&multiPv=3`;
        const data = await fetchJsonWithRetry(url, { signal, headers: { 'Accept':'application/json' } }, 'SuperMode Alternative Lines');
        if (!current()) return;
        const value = data && data !== false && Array.isArray(data.pvs) ? data : { message: data === false ? 'Cloud evaluation unavailable or not cached.' : 'No cached alternative lines for this position.' };
        setBoundedCache(superModeAuxCache, `alternatives|${fen}`, value, 300); superModeApiData.alternatives = value; renderSuperModeBoard(fen);
    })());
    if (f.tablebase && !superModeAuxCache.has(`tablebase|${fen}`)) tasks.push((async () => {
        if (countFenPieces(fen) > 7) {
            const value = { message: 'Not eligible yet: tablebase supports positions with seven or fewer pieces.' };
            setBoundedCache(superModeAuxCache, `tablebase|${fen}`, value, 300); superModeApiData.tablebase = value; renderSuperModeBoard(fen); return;
        }
        const url = `https://tablebase.lichess.ovh/standard?fen=${encodeURIComponent(fen)}`;
        const data = await fetchJsonWithRetry(url, { signal, headers: { 'Accept':'application/json' } }, 'SuperMode Endgame Tablebase');
        if (!current()) return;
        const value = data && data !== false ? data : { message: data === false ? 'Tablebase lookup unavailable.' : 'No tablebase result found.' };
        setBoundedCache(superModeAuxCache, `tablebase|${fen}`, value, 300); superModeApiData.tablebase = value; renderSuperModeBoard(fen);
    })());
    Promise.allSettled(tasks).then(() => { if (current()) renderSuperModeBoard(fen); });
}
function reviewSuperModeSession() {
    if (!superModeSession.length) { superModeSessionReview = 'No engine-evaluated positions have been recorded yet.'; renderSuperModeBoard(superModeCurrentFen); return; }
    const scored = superModeSession.filter(x => Number.isFinite(x.evaluation));
    if (scored.length < 2) { superModeSessionReview = `${superModeSession.length} positions recorded, but at least two evaluations are needed for a review.`; renderSuperModeBoard(superModeCurrentFen); return; }
    let largest = { swing: 0, from: null, to: null };
    let totalCpLoss = 0;
    let transitions = 0;
    let mistakes = 0;
    let blunders = 0;
    for (let i = 1; i < scored.length; i++) {
        const swing = Math.abs(scored[i].evaluation - scored[i-1].evaluation);
        if (swing > largest.swing) largest = { swing, from: scored[i-1], to: scored[i] };
        const prevTurn = (scored[i-1].fen.split(' ')[1] || 'w');
        const moverLoss = prevTurn === 'w'
            ? (scored[i-1].evaluation - scored[i].evaluation)
            : (scored[i].evaluation - scored[i-1].evaluation);
        const clampedLossCp = Math.max(0, Math.round(moverLoss * 100));
        totalCpLoss += Math.min(1000, clampedLossCp);
        transitions++;
        if (moverLoss >= 1.5) blunders++;
        else if (moverLoss >= 0.8) mistakes++;
    }
    const acpl = transitions ? Math.round(totalCpLoss / transitions) : 0;
    superModeSessionReview = `${scored.length} pos · ACPL ${acpl} · ${blunders} blunders / ${mistakes} mistakes · Max swing ${largest.swing.toFixed(2)} (${fmtEval(largest.from.evaluation)} → ${fmtEval(largest.to.evaluation)})`;
    renderSuperModeBoard(superModeCurrentFen);
}
function refreshSuperMode() {
    if (isAccessBlocked()) {
        superModeClearBoardOverlay();
        if (superModeAuxController) superModeAuxController.abort();
        superModeAuxController = null; superModeAuxKey = '';
        return;
    }
    const cfg = getSuperModeConfig();
    if (!cfg.enabled) {
        superModeClearBoardOverlay();
        if (superModeAuxController) superModeAuxController.abort();
        superModeAuxController = null; superModeAuxKey = '';
    } else {
        superModeAuxKey = '';
        const fen = getFEN();
        if (fen) {
            updateSuperModeLocal(fen);
            const cached = engineAnalysisCache.get(fen);
            if (cached) handleSuperModeEngineAnalysis(fen, cached);
            const features = cfg.features || {};
            const needsOpponentAnalysis = features.opponentBestMove || features.evaluation || features.mate || features.moveQuality || features.blunders || features.evalDrop || features.ponderArrow || features.pvLine || features.depthConsensus || features.winChance || features.engineTelemetry || features.evalGraph;
            if (needsOpponentAnalysis && (fen.split(' ')[1] || 'w') !== getMyColor() && window.chessHelper?.useEngine !== false) requestSuperModeOpponentBestMove(fen);
            else if (needsOpponentAnalysis && (fen.split(' ')[1] || 'w') === getMyColor() && !cached && window.chessHelper?.useEngine !== false) {
                lastProcessedFen = '';
                scheduleTurnCheck();
            }
        }
    }
    renderSuperModeBoard(superModeCurrentFen);
}

// --- MOVE EXECUTION ---
function dispatchPointer(type, elem, coords) { elem.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, view: window, clientX: coords.x, clientY: coords.y, buttons: 1, pointerId: 1, isPrimary: true, width: 1, height: 1, pressure: 0.5 })); }

async function makeMove(move) {
    if (!move || isAccessBlocked()) return;
    const board = getBoard();
    if (!board) return;
    const fromSq = move.substring(0, 2);
    if (!isMyPieceOnSquare(fromSq)) return;
    const toSq = move.substring(2, 4);
    const isPromotion = move.length === 5;
    const promotionPiece = isPromotion ? move[4] : null;
    const fromRect = getSquareRect(fromSq);
    const toRect = getSquareRect(toSq);
    if (!fromRect || !toRect) return;
    const startCoords = { x: fromRect.centerX, y: fromRect.centerY };
    const endCoords = { x: toRect.centerX, y: toRect.centerY };
    const hitEl = document.elementFromPoint(startCoords.x, startCoords.y);
    const targetEl = (hitEl && !window.chessHelperUi?.isUiHost?.(hitEl))
        ? hitEl
        : (getPieceElementOnSquare(fromSq) || board);
    dispatchPointer('pointerdown', targetEl, startCoords);
    await sleep(20);
    dispatchPointer('pointermove', document.body, endCoords);
    await sleep(20);
    dispatchPointer('pointerup', document.body, endCoords);
    if (isPromotion) await handlePromotion(promotionPiece);
}

async function handlePromotion(piece) { const deadline = Date.now() + 2500; let promotionWindow = null; while (Date.now() < deadline) { promotionWindow = document.querySelector('.promotion-window'); if (promotionWindow) break; await sleep(50); } if (!promotionWindow) return; await sleep(80); const p = piece.toLowerCase(); const myColor = getMyColor(); const candidates = [`.promotion-piece.${myColor}${p}`, `.promotion-piece.w${p}`, `.promotion-piece.b${p}`, `.promotion-window .promotion-piece.${myColor}${p}`, `.promotion-window .promotion-piece.w${p}`, `.promotion-window .promotion-piece.b${p}`]; const allPromo = promotionWindow.querySelectorAll('.promotion-piece'); let btn = null; for (const sel of candidates) { btn = document.querySelector(sel); if (btn) break; } if (!btn) { const order = { 'b': 0, 'n': 1, 'q': 2, 'r': 3 }; btn = allPromo[order[p] ?? 2] || null; } if (!btn) return; btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); btn.click(); }

// --- LOOP & LOGIC ---
let lastProcessedFen = "";
let activeAnalysisFen = "";
let retryTimer = null;
let analysisGeneration = 0;
let autoPlayEpoch = 0;
let checkmateShown = false;

function checkForGameEnd() {
    const gameOverModal = document.querySelector('.game-over-modal, .board-dialog-component, .game-result');
    if (gameOverModal && !checkmateShown) {
        checkmateShown = true;
        localEngineNeedsNewGame = true;
        clearFenCache();
        const isPremium = hasPremiumAccess();
        if (!isPremium && window.showCustomModal) {
            window.showCustomModal("Game Over! 🎯", "Great match! Did you know Premium users get Human Style AI and unlimited moves? Dominate the board.", "View Premium", () => {
                window.open(KEY_SERVER_URL, '_blank');
            });
        }
    }
    if (!gameOverModal && checkmateShown) checkmateShown = false;
}

let turnCheckTimeout = null;
let scheduledFrame = 0;
let observer = null;
let observedBoard = null;
let watchdogInterval = null;
let lastObservedFen = '';
let lastUsageRecordedFen = '';
let extensionMutationPending = false;

function scheduleTurnCheck() {
    if (document.hidden || isAccessBlocked() || !window.chessHelper?.masterToggle) return;
    if (scheduledFrame) return;
    scheduledFrame = requestAnimationFrame(() => {
        scheduledFrame = 0;
        if (turnCheckTimeout) clearTimeout(turnCheckTimeout);
        turnCheckTimeout = setTimeout(() => { turnCheckTimeout = null; checkTurnAndPlay(); }, 90);
    });
}
function isOwnExtensionNode(node) {
    if (!node || node.nodeType !== 1) return false;
    return Boolean(
        window.chessHelperUi?.isUiHost?.(node) ||
        window.chessHelperUi?.isBoardOverlayHost?.(node) ||
        node === localEngineFrame
    );
}
function isExtensionMutation(record) {
    const nodes = [...record.addedNodes, ...record.removedNodes];
    if (nodes.length && nodes.every(isOwnExtensionNode)) return true;
    return isOwnExtensionNode(record.target);
}
function attachBoardObserver() {
    const board = getBoard();
    if (!board) { setTimeout(attachBoardObserver, 1200); return; }
    if (observer) observer.disconnect();
    observedBoard = board;
    observer = new MutationObserver(records => {
        if (document.hidden) return;
        let relevant = false;
        for (const record of records) {
            if (isExtensionMutation(record)) continue;
            if (record.type === 'childList') {
                const changed = [...record.addedNodes, ...record.removedNodes];
                if (!changed.length || changed.some(n => n.nodeType === 1 && (n.matches?.('.piece, .highlight') || n.querySelector?.('.piece, .highlight')))) relevant = true;
            } else if (record.type === 'attributes' && (record.attributeName === 'class' || record.attributeName === 'style')) relevant = true;
            if (relevant) break;
        }
        if (relevant) scheduleTurnCheck();
    });
    observer.observe(board, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
}

async function checkTurnAndPlay() {
    if (document.hidden) return;
    if (isAccessBlocked() || (window.chessHelper && window.chessHelper.masterToggle === false)) {
        if (activeAnalysisController) activeAnalysisController.abort();
        if (softMistakesController) softMistakesController.abort();
        if (sacFinderController) sacFinderController.abort();
        if (moveLabController) moveLabController.abort();
        if (classLabController) classLabController.abort();
        softMistakesController = null;
        sacFinderController = null;
        moveLabController = null;
        classLabController = null;
        mujahiProvider?.cancelAll();
        lastObservedFen = '';
        activeAnalysisFen = '';
        if (window.clearAllArrows) window.clearAllArrows();
        superModeClearBoardOverlay();
        refreshSoftMistakesCard();
        refreshSacFinderCard();
        refreshMoveLabCard();
        refreshClassLabCard();
        return;
    }
    checkForGameEnd();
    const fen = getFEN();
    if (!fen) return;
    updateSuperModeLocal(fen);
    syncSoftMistakesForFen(fen);
    syncSacFinderForFen(fen);
    syncMoveLabForFen(fen);
    syncClassLabForFen(fen);

    // Always read the current FEN, even while older requests are still running.
    if (fen !== lastObservedFen) {
        lastObservedFen = fen;
        if (activeAnalysisController) activeAnalysisController.abort();
        activeAnalysisController = new AbortController();
        mujahiProvider?.setActivePosition(fen);
        activeAnalysisFen = '';
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        window.syncStreamerCompanion?.(true);
    }

    const activeColor = fen.split(' ')[1], myColor = getMyColor();
    if (activeColor !== myColor) {
        lastProcessedFen = '';
        activeAnalysisFen = '';
        if (window.clearAllArrows) window.clearAllArrows();
        const turnCfg = window.chessHelper || {};
        const turnFeatures = turnCfg.superModeFeatures || {};
        const needsOpponentAnalysis = turnFeatures.opponentBestMove || turnFeatures.evaluation || turnFeatures.mate || turnFeatures.moveQuality || turnFeatures.blunders || turnFeatures.evalDrop || turnFeatures.ponderArrow || turnFeatures.pvLine || turnFeatures.depthConsensus || turnFeatures.winChance || turnFeatures.engineTelemetry || turnFeatures.evalGraph;
        if (turnCfg.superModeEnabled && needsOpponentAnalysis && turnCfg.useEngine !== false) requestSuperModeOpponentBestMove(fen);
        return;
    }
    if (fen === lastProcessedFen || fen === activeAnalysisFen) return;
    if (lastUsageRecordedFen !== fen && !checkFreemiumLimit()) return;

    const cfg = window.chessHelper || {};
    const arrows = cfg.arrows || {};
    const engineEnabled = cfg.useEngine !== false;
    const engineKeys = engineEnabled ? ['d5','d10','d15'].filter(key => arrows[key]?.show) : [];
    const superFeatures = cfg.superModeFeatures || {};
    const superNeedsEngineEval = !!cfg.superModeEnabled && !!(
        superFeatures.evaluation || superFeatures.mate || superFeatures.moveQuality ||
        superFeatures.blunders || superFeatures.evalDrop || superFeatures.ponderArrow ||
        superFeatures.pvLine || superFeatures.depthConsensus || superFeatures.winChance ||
        superFeatures.engineTelemetry || superFeatures.evalGraph
    );
    const addSuperEvalJob = engineEnabled && superNeedsEngineEval && engineKeys.length === 0;
    if (!engineKeys.length && !addSuperEvalJob) return;

    const controller = activeAnalysisController || (activeAnalysisController = new AbortController());
    const generation = ++analysisGeneration;
    activeAnalysisFen = fen;
    let autoplayKey = null;
    if (cfg.autoPlay) {
        const autoplaySource = cfg.autoplayArrow || 'd15';
        if (autoplaySource === 'random-blue-teal') {
            // Randomly choose from the Blue (D5) and Teal (D10) arrows that are enabled.
            // If only one is enabled, use that one; if neither is enabled, do not auto-play.
            const availableRandomSources = ['d5', 'd10'].filter(key => engineKeys.includes(key));
            if (availableRandomSources.length) {
                autoplayKey = availableRandomSources[randomIntInclusive(0, availableRandomSources.length - 1)];
            }
        } else if (['d5', 'd10', 'd15'].includes(autoplaySource)) {
            autoplayKey = autoplaySource;
        } else {
            autoplayKey = 'd15';
        }
    }
    const autoplayEpochAtStart = autoPlayEpoch;
    if (window.clearAllArrows) window.clearAllArrows();
    if (lastUsageRecordedFen !== fen) {
        lastUsageRecordedFen = fen;
        recordMoveUsage();
    }

    // Launch each enabled source independently. A slow depth never blocks a newer FEN.
    const turnArrowScanId = shouldUseCloudFor('arrows') ? createCloudScanId('arr') : '';
    const jobs = engineKeys.map(key => ({ key, run: () => fetchEngineBestMove(fen, arrows[key].depth, controller.signal, { scanId: turnArrowScanId }) }));
    if (addSuperEvalJob) jobs.push({ key: 'superEval', run: () => fetchEngineBestMove(fen, arrows.d10?.depth || 10, controller.signal, { scanId: turnArrowScanId }) });

    // On MUJAHI Cloud, if depthConsensus is enabled without a shallow depth arrow, request D5 in the same batched search at zero extra search cost
    if (engineEnabled && cfg.superModeEnabled && superFeatures.depthConsensus && shouldUseCloudFor('arrows')) {
        const hasShallow = jobs.some(j => j.key !== 'superEval' && Number(arrows[j.key]?.depth) <= 7);
        const hasDeep = jobs.some(j => j.key === 'superEval' ? (arrows.d10?.depth || 10) >= 8 : Number(arrows[j.key]?.depth) >= 8);
        if (!hasShallow && jobs.length) {
            jobs.push({ key: 'superConsensus', run: () => fetchEngineBestMove(fen, 5, controller.signal, { scanId: turnArrowScanId }) });
        }
        if (!hasDeep && jobs.length) {
            jobs.push({ key: 'superConsensusDeep', run: () => fetchEngineBestMove(fen, arrows.d15?.depth || 15, controller.signal, { scanId: turnArrowScanId }) });
        }
    }

    let remaining = jobs.length;
    let anyFailed = false;
    let autoPlayed = false;

    const finishJob = () => {
        remaining--;
        if (remaining !== 0) return;
        if (generation !== analysisGeneration || controller.signal.aborted || document.hidden || getFEN() !== fen) return;
        activeAnalysisFen = '';
        if (!anyFailed) {
            // If auto-play was enabled/disabled while analysis was running, refresh this
            // position once so the current auto-play preference is honoured.
            if (window.chessHelper?.autoPlay && autoplayEpochAtStart !== autoPlayEpoch) {
                lastProcessedFen = '';
                scheduleTurnCheck();
            } else {
                lastProcessedFen = fen;
            }
        } else if (getEngineProvider() === 'wasm' && localEngineFailure) {
            // A missing/broken local build is a persistent setup error, not a transient
            // network failure. Avoid retrying every 900 ms until the user changes mode.
            lastProcessedFen = fen;
        } else {
            // Transient hosted API failures remain eligible for a short retry.
            lastProcessedFen = '';
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
                retryTimer = null;
                if (!document.hidden && getFEN() === fen) scheduleTurnCheck();
            }, 900);
        }
    };

    for (const job of jobs) {
        job.run().then(async move => {
            if (!move) { if (move !== false) anyFailed = true; return; }
            if (generation !== analysisGeneration || controller.signal.aborted || document.hidden || getFEN() !== fen) return;
            const arrowCfg = (window.chessHelper?.arrows || {})[job.key];
            if (!arrowCfg?.show || window.chessHelper?.useEngine === false) return;
            if (window.drawArrow) window.drawArrow(job.key, move);
            if (autoplayKey === job.key && !autoPlayed && window.chessHelper?.autoPlay) {
                autoPlayed = true;
                const randomizer = window.chessHelper?.autoplayRandomizer || {};
                const minDelay = Math.max(0, Math.min(10000, Number.isFinite(Number(randomizer.minMs)) ? Math.floor(Number(randomizer.minMs)) : 350));
                const maxDelay = Math.max(minDelay, Math.min(10000, Number.isFinite(Number(randomizer.maxMs)) ? Math.floor(Number(randomizer.maxMs)) : 1400));
                const delayMs = randomizer.enabled ? randomIntInclusive(minDelay, maxDelay) : 0;
                const delayCompleted = await waitForAutoPlayDelay(delayMs, controller.signal);
                const currentConfig = window.chessHelper || {};
                if (!delayCompleted || generation !== analysisGeneration || controller.signal.aborted || document.hidden || getFEN() !== fen || !currentConfig.autoPlay || currentConfig.masterToggle === false || autoplayEpochAtStart !== autoPlayEpoch) return;
                await makeMove(move);
            }
        }).catch(e => {
            if (e?.name !== 'AbortError') console.error('[ChessEngine] Analysis task failed', e);
            anyFailed = true;
        }).finally(finishJob);
    }
}

function onVisibilityChange() {
    window.chessHelperUi?.setTabHidden?.(document.hidden);
    if (document.hidden) {
        if (turnCheckTimeout) { clearTimeout(turnCheckTimeout); turnCheckTimeout = null; }
        if (scheduledFrame) { cancelAnimationFrame(scheduledFrame); scheduledFrame = 0; }
        if (activeAnalysisController) activeAnalysisController.abort();
        if (softMistakesController) softMistakesController.abort();
        if (sacFinderController) sacFinderController.abort();
        if (moveLabController) moveLabController.abort();
        if (classLabController) classLabController.abort();
        softMistakesController = null;
        sacFinderController = null;
        moveLabController = null;
        classLabController = null;
        mujahiProvider?.cancelAll();
        analysisGeneration++;
        activeAnalysisFen = '';
        lastProcessedFen = '';
        lastObservedFen = '';
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        window.syncStreamerCompanion?.(true);
        if (pendingProfileMoveDelta > 0) syncInstallProfile(0, true);
    } else {
        window.syncStreamerCompanion?.(true);
        scheduleTurnCheck();
    }
}
document.addEventListener('visibilitychange', onVisibilityChange);
getInstallId();
hasPremiumAccess();
syncInstallProfile(0, true);
setInterval(() => { syncInstallProfile(0, false); }, 5 * 60 * 1000);
attachBoardObserver();
// Low-frequency recovery check handles Chess.com board replacement without polling every 2 seconds.
watchdogInterval = setInterval(() => { if (document.hidden || isAccessBlocked()) return; const board = getBoard(); if (board && board !== observedBoard) attachBoardObserver(); scheduleTurnCheck(); }, 5000);

window.chessHelperEngine = {
    triggerAutoPlay: () => { if (isAccessBlocked()) return; lastProcessedFen = ""; scheduleTurnCheck(); },
    setAutoPlay: enabled => {
        autoPlayEpoch++;
        window.chessHelper.autoPlay = !!enabled;
        if (!enabled && pendingAutoPlayDelayCancel) pendingAutoPlayDelayCancel();
        if (enabled && !isAccessBlocked()) { lastProcessedFen = ''; scheduleTurnCheck(); }
    },
    updateMoveUI: updateMoveUI,
    getFEN: getFEN,
    getInstallId: getInstallId,
    setAccessBlocked: setAccessBlocked,
    syncInstallProfile: syncInstallProfile,
    fetchEngineBestMove: fetchEngineBestMove,
    fetchDatabaseBestMove: fetchDatabaseBestMove,
    setEngineProvider: setEngineProvider,
    getEngineProvider: getEngineProvider,
    testMujahiHealth: testMujahiHealth,
    testMujahiCloudCapabilities: testMujahiCloudCapabilities,
    onCloudConfigChanged: onCloudConfigChanged,
    onMaxPotentialConfigChanged: onMaxPotentialConfigChanged,
    getMaxPotentialConfig: getMaxPotentialConfig,
    getCloudConfig: getCloudConfig,
    shouldUseCloudFor: shouldUseCloudFor,
    warmMujahiKey: warmMujahiKey,
    getMyColor: getMyColor,
    refreshSuperMode: refreshSuperMode,
    findSoftMistakes: findSoftMistakes,
    clearSoftMistakes: clearSoftMistakes,
    refreshSoftMistakesCard: refreshSoftMistakesCard,
    findSacFinder: findSacFinder,
    clearSacFinder: clearSacFinder,
    refreshSacFinderCard: refreshSacFinderCard,
    analyzeMoveLab: analyzeMoveLab,
    clearMoveLab: clearMoveLab,
    refreshMoveLabCard: refreshMoveLabCard,
    findClassLab: findClassLab,
    clearClassLab: clearClassLab,
    refreshClassLabCard: refreshClassLabCard,
    reviewSuperModeSession: reviewSuperModeSession,
    getSuperModeSession: () => superModeSession.slice()
};
