import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export type KeyTier = 'temporary' | 'premium';
export type KeyStatus = 'active' | 'revoked' | 'exhausted';

export interface LicenseKeyRecord {
  key: string;
  tier: KeyTier;
  movesTotal: number | null;
  movesRemain: number | null;
  status: KeyStatus;
  note: string;
  createdAt: string;
  lastUsedAt: string | null;
  usageCount: number;
}

export interface UserProfileRecord {
  installId: string;
  allowed: boolean;
  note: string;
  activeKey: string;
  tier: 'free' | 'temporary' | 'premium' | 'unlimited';
  engineProvider: string;
  extensionVersion: string;
  userAgent: string;
  firstSeenAt: string;
  lastSeenAt: string;
  moveCount: number;
  movesRemain: number;
  freeCloudWindowStartAt?: string;
  freeCloudWindowMoves?: number;
  adminUpdatedAt?: string;
}

export interface DownloadConfig {
  url: string;
  label: string;
  version: string;
  fileSize: string;
  notes: string;
  updatedAt: string;
}

export interface StoreData {
  downloadConfig: DownloadConfig;
  keys: LicenseKeyRecord[];
  users: UserProfileRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), '.mujahi-data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const TMP_DATA_DIR = '/tmp/.mujahi-data';
const TMP_STORE_PATH = path.join(TMP_DATA_DIR, 'store.json');
const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KEY_REGEX = /^M[A-Z0-9]{7}$/;
const INSTALL_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const MASTER_UNLIMITED_KEY = 'UNLIMITED';

const DEFAULT_STORE: StoreData = {
  downloadConfig: {
    url: '',
    label: 'Download Mujahi Chess',
    version: 'v2.1.0',
    fileSize: 'Chrome & Lemur MV3',
    notes:
      'Unzip the archive and load it in Developer Mode on Chromium desktop browsers or Lemur Browser on Android.',
    updatedAt: new Date(0).toISOString(),
  },
  keys: [],
  users: [],
};

const ENGINE_DEDUP_TTL_MS = 60_000;
const TEMPORARY_MAX_DEPTH = 7;
const FREE_CLOUD_MAX_DEPTH = 15;
const FREE_CLOUD_WINDOW_MOVES = 200;
const FREE_CLOUD_WINDOW_MS = 6 * 60 * 60 * 1000;
const PREMIUM_MAX_DEPTH = 24;

export type EngineFeature = 'analyze' | 'soft-mistakes' | 'sac-finder' | 'move-lab' | 'class-lab';

export interface EngineAuthorizationResult {
  authorized: boolean;
  status: number;
  code?: string;
  error?: string;
  tier?: KeyTier | 'free';
  isPremium?: boolean;
  moves_remain?: number | null;
  maxAllowedDepth?: number;
  charged?: boolean;
  unlimited?: boolean;
}

const globalForStore = globalThis as unknown as {
  __mujahiStoreCache?: StoreData;
  __mujahiStoreLock?: Promise<void>;
  __mujahiEngineDedup?: Map<string, number>;
};

function getEngineDedupMap(): Map<string, number> {
  if (!globalForStore.__mujahiEngineDedup) {
    globalForStore.__mujahiEngineDedup = new Map();
  }
  return globalForStore.__mujahiEngineDedup;
}

function clearEngineDedupForKey(normalizedKey: string): void {
  const dedup = getEngineDedupMap();
  const prefix = `${normalizedKey}|`;
  for (const k of dedup.keys()) {
    if (k.startsWith(prefix)) dedup.delete(k);
  }
}

function cloneStore(data: StoreData): StoreData {
  return {
    downloadConfig: { ...data.downloadConfig },
    keys: data.keys.map((k) => ({ ...k })),
    users: (data.users || []).map((u) => ({ ...u })),
  };
}

async function withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = globalForStore.__mujahiStoreLock ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalForStore.__mujahiStoreLock = prev.then(() => next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function readStoreFileIfExists(filePath: string): Promise<Partial<StoreData> | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as Partial<StoreData>;
  } catch {
    return null;
  }
}

async function loadStoreUnlocked(): Promise<StoreData> {
  if (globalForStore.__mujahiStoreCache) {
    return cloneStore(globalForStore.__mujahiStoreCache);
  }

  const parsed =
    (await readStoreFileIfExists(STORE_PATH)) ||
    (await readStoreFileIfExists(TMP_STORE_PATH));

  if (parsed) {
    const normalized: StoreData = {
      downloadConfig: {
        ...DEFAULT_STORE.downloadConfig,
        ...(parsed.downloadConfig || {}),
      },
      keys: Array.isArray(parsed.keys) ? parsed.keys : [],
      users: Array.isArray(parsed.users) ? parsed.users : [],
    };
    globalForStore.__mujahiStoreCache = normalized;
    return cloneStore(normalized);
  }

  const seeded = cloneStore(DEFAULT_STORE);
  seeded.downloadConfig.updatedAt = new Date().toISOString();
  globalForStore.__mujahiStoreCache = seeded;
  await persistStoreUnlocked(seeded);
  return cloneStore(seeded);
}

async function writeAtomicJson(dir: string, targetPath: string, data: StoreData): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, targetPath);
}

async function persistStoreUnlocked(data: StoreData): Promise<void> {
  globalForStore.__mujahiStoreCache = cloneStore(data);
  try {
    await writeAtomicJson(DATA_DIR, STORE_PATH, data);
  } catch {
    try {
      await writeAtomicJson(TMP_DATA_DIR, TMP_STORE_PATH, data);
    } catch {
      // Keep in-memory state intact even if both locations are read-only.
    }
  }
}

const TEMP_MOVE_PRESETS = [
  5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 75, 80, 90, 100, 120,
  150, 200, 250, 300, 400, 500, 600, 750, 1000, 1500, 2000, 2500, 3000, 5000, 10000,
] as const;

function getKeySigningSecret(): string {
  const configured =
    process.env.ENGINE_AUTH_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_PASSWORD?.trim();
  if (configured) {
    return `mujahi-mkey:${configured}`;
  }
  return 'mujahi-chess-mkey-v1-2026-default';
}

function computeMKeyMac20(payload15: number): number {
  const hmac = crypto
    .createHmac('sha256', getKeySigningSecret())
    .update(`mkey-v1:${payload15.toString(16)}`)
    .digest();
  return ((hmac[0] << 12) | (hmac[1] << 4) | (hmac[2] >>> 4)) & 0xfffff;
}

function resolveMovesPresetCode(tier: KeyTier, movesTotal: number | null): number {
  if (tier === 'premium') return 0;
  const target = Math.max(1, Math.floor(Number(movesTotal) || 60));
  let bestIdx = 10; // default 60
  let bestDiff = Infinity;
  for (let i = 0; i < TEMP_MOVE_PRESETS.length; i += 1) {
    const diff = Math.abs(TEMP_MOVE_PRESETS[i] - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx + 1;
}

function generateSingleMKey(
  existingSet: Set<string>,
  tier: KeyTier = 'temporary',
  movesTotal: number | null = 60
): string {
  const presetCode = resolveMovesPresetCode(tier, movesTotal);
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const nonce10 = crypto.randomInt(0, 1024);
    const payload15 = ((presetCode & 0x1f) << 10) | nonce10;
    const mac20 = computeMKeyMac20(payload15);
    let value35 = (BigInt(payload15) << BigInt(20)) | BigInt(mac20);

    const chars = new Array<string>(7);
    for (let i = 6; i >= 0; i -= 1) {
      chars[i] = KEY_ALPHABET[Number(value35 & BigInt(31))];
      value35 >>= BigInt(5);
    }
    const candidate = `M${chars.join('')}`;
    if (!existingSet.has(candidate)) {
      existingSet.add(candidate);
      return candidate;
    }
  }
  throw new Error('Unable to generate unique key.');
}

function decodeSignedMKey(key: string): { tier: KeyTier; movesTotal: number | null } | null {
  if (!KEY_REGEX.test(key)) return null;
  let value35 = BigInt(0);
  for (let i = 1; i < 8; i += 1) {
    const idx = KEY_ALPHABET.indexOf(key[i]);
    if (idx === -1) return null;
    value35 = (value35 << BigInt(5)) | BigInt(idx);
  }
  const payload15 = Number(value35 >> BigInt(20));
  const providedMac = Number(value35 & BigInt(0xfffff));
  const expectedMac = computeMKeyMac20(payload15);
  if (providedMac !== expectedMac) return null;

  const presetCode = (payload15 >> 10) & 0x1f;
  if (presetCode === 0) {
    return { tier: 'premium', movesTotal: null };
  }
  const presetMoves = TEMP_MOVE_PRESETS[presetCode - 1] ?? 60;
  return { tier: 'temporary', movesTotal: presetMoves };
}

function hydrateSignedMKeyUnlocked(store: StoreData, key: string): number {
  const decoded = decodeSignedMKey(key);
  if (!decoded) return -1;
  const record: LicenseKeyRecord = {
    key,
    tier: decoded.tier,
    movesTotal: decoded.movesTotal,
    movesRemain: decoded.movesTotal,
    status: 'active',
    note: '',
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    usageCount: 0,
  };
  store.keys.unshift(record);
  return 0;
}

export function isValidDownloadUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed === '') return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function getPublicDownloadConfig(): Promise<DownloadConfig> {
  const store = await withStoreLock(() => loadStoreUnlocked());
  return store.downloadConfig;
}

export async function updateDownloadConfig(
  input: Partial<Omit<DownloadConfig, 'updatedAt'>>
): Promise<DownloadConfig> {
  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    const nextUrl = typeof input.url === 'string' ? input.url.trim() : store.downloadConfig.url;
    if (!isValidDownloadUrl(nextUrl)) {
      throw new Error('Download URL must begin with https:// or http:// (or be left empty).');
    }

    const updated: DownloadConfig = {
      url: nextUrl,
      label:
        typeof input.label === 'string' && input.label.trim()
          ? input.label.trim().slice(0, 60)
          : 'Download Mujahi Chess',
      version:
        typeof input.version === 'string' && input.version.trim()
          ? input.version.trim().slice(0, 24)
          : 'v2.1.0',
      fileSize:
        typeof input.fileSize === 'string' && input.fileSize.trim()
          ? input.fileSize.trim().slice(0, 40)
          : 'Chrome & Lemur MV3',
      notes:
        typeof input.notes === 'string'
          ? input.notes.trim().slice(0, 280)
          : store.downloadConfig.notes,
      updatedAt: new Date().toISOString(),
    };

    store.downloadConfig = updated;
    await persistStoreUnlocked(store);
    return updated;
  });
}

export async function listAllKeys(): Promise<LicenseKeyRecord[]> {
  const store = await withStoreLock(() => loadStoreUnlocked());
  return store.keys;
}

export async function createLicenseKeys(params: {
  tier: KeyTier;
  count?: number;
  movesTotal?: number;
  note?: string;
}): Promise<LicenseKeyRecord[]> {
  const tier: KeyTier = params.tier === 'premium' ? 'premium' : 'temporary';
  const count = Math.min(25, Math.max(1, Math.floor(Number(params.count) || 1)));
  const movesTotal =
    tier === 'premium'
      ? null
      : Math.min(10000, Math.max(1, Math.floor(Number(params.movesTotal) || 60)));
  const note = typeof params.note === 'string' ? params.note.trim().slice(0, 120) : '';

  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    const existingSet = new Set(store.keys.map((k) => k.key));
    const createdAt = new Date().toISOString();
    const created: LicenseKeyRecord[] = [];

    for (let i = 0; i < count; i += 1) {
      const record: LicenseKeyRecord = {
        key: generateSingleMKey(existingSet, tier, movesTotal),
        tier,
        movesTotal,
        movesRemain: movesTotal,
        status: 'active',
        note,
        createdAt,
        lastUsedAt: null,
        usageCount: 0,
      };
      created.push(record);
    }

    store.keys = [...created, ...store.keys];
    await persistStoreUnlocked(store);
    return created;
  });
}

export async function updateLicenseKey(
  keyCode: string,
  updates: { status?: 'active' | 'revoked'; note?: string; resetMoves?: boolean }
): Promise<LicenseKeyRecord | null> {
  const normalized = keyCode.trim().toUpperCase();
  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    const idx = store.keys.findIndex((k) => k.key === normalized);
    if (idx === -1) return null;

    const current = store.keys[idx];
    const next: LicenseKeyRecord = { ...current };

    if (typeof updates.note === 'string') {
      next.note = updates.note.trim().slice(0, 120);
    }

    if (updates.resetMoves && next.tier === 'temporary') {
      next.movesRemain = next.movesTotal ?? 60;
      if (next.status === 'exhausted') {
        next.status = 'active';
      }
    }

    if (updates.status === 'revoked') {
      next.status = 'revoked';
    } else if (updates.status === 'active') {
      if (next.tier === 'temporary' && (next.movesRemain ?? 0) <= 0) {
        next.movesRemain = next.movesTotal ?? 60;
      }
      next.status = 'active';
    }

    store.keys[idx] = next;
    if (next.status === 'revoked' || updates.resetMoves) {
      clearEngineDedupForKey(normalized);
    }
    await persistStoreUnlocked(store);
    return next;
  });
}

export async function deleteLicenseKey(keyCode: string): Promise<boolean> {
  const normalized = keyCode.trim().toUpperCase();
  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    const before = store.keys.length;
    store.keys = store.keys.filter((k) => k.key !== normalized);
    if (store.keys.length === before) return false;
    clearEngineDedupForKey(normalized);
    await persistStoreUnlocked(store);
    return true;
  });
}

export function isValidInstallId(id: string): boolean {
  return typeof id === 'string' && INSTALL_ID_REGEX.test(id.trim());
}

function isUserBlockedInStore(store: StoreData, installId: string | undefined): boolean {
  if (!installId || !isValidInstallId(installId)) return false;
  const cleanId = installId.trim();
  const profile = store.users.find((u) => u.installId === cleanId);
  return Boolean(profile && profile.allowed === false);
}

function touchUserInStore(
  store: StoreData,
  installId: string | undefined,
  opts: {
    activeKey?: string;
    tier?: UserProfileRecord['tier'];
    movesRemain?: number;
    incrementMoves?: number;
    freeCloudWindowStartAt?: string;
    freeCloudWindowMoves?: number;
  }
): void {
  if (!installId || !isValidInstallId(installId)) return;
  const cleanId = installId.trim();
  const now = new Date().toISOString();
  const idx = store.users.findIndex((u) => u.installId === cleanId);
  const inc = Math.max(0, Math.floor(opts.incrementMoves || 0));
  if (idx === -1) {
    store.users.unshift({
      installId: cleanId,
      allowed: true,
      note: '',
      activeKey: opts.activeKey || '',
      tier: opts.tier || 'free',
      engineProvider: 'hosted',
      extensionVersion: '2.1.0',
      userAgent: '',
      firstSeenAt: now,
      lastSeenAt: now,
      moveCount: inc,
      movesRemain: typeof opts.movesRemain === 'number' ? opts.movesRemain : -1,
      ...(opts.freeCloudWindowStartAt ? { freeCloudWindowStartAt: opts.freeCloudWindowStartAt } : {}),
      ...(typeof opts.freeCloudWindowMoves === 'number'
        ? { freeCloudWindowMoves: opts.freeCloudWindowMoves }
        : {}),
    });
  } else {
    const cur = store.users[idx];
    store.users[idx] = {
      ...cur,
      activeKey: opts.activeKey !== undefined ? opts.activeKey : cur.activeKey,
      tier: opts.tier || cur.tier,
      movesRemain: typeof opts.movesRemain === 'number' ? opts.movesRemain : cur.movesRemain,
      lastSeenAt: now,
      moveCount: cur.moveCount + inc,
      ...(opts.freeCloudWindowStartAt !== undefined
        ? { freeCloudWindowStartAt: opts.freeCloudWindowStartAt }
        : {}),
      ...(typeof opts.freeCloudWindowMoves === 'number'
        ? { freeCloudWindowMoves: opts.freeCloudWindowMoves }
        : {}),
    };
  }
}

export async function verifyKeyForExtension(
  rawKey: string,
  rawInstallId?: string
): Promise<{
  valid: boolean;
  isPremium?: boolean;
  moves_remain?: number;
  max_depth?: number;
  unlimited?: boolean;
  accessBlocked?: boolean;
  error?: string;
}> {
  const key = typeof rawKey === 'string' ? rawKey.trim().toUpperCase() : '';
  const installId = typeof rawInstallId === 'string' ? rawInstallId.trim() : '';

  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    if (isUserBlockedInStore(store, installId)) {
      return {
        valid: false,
        accessBlocked: true,
        error: 'Extension access has been disabled by the administrator.',
      };
    }

    if (key === MASTER_UNLIMITED_KEY) {
      if (isValidInstallId(installId)) {
        touchUserInStore(store, installId, { activeKey: key, tier: 'unlimited', movesRemain: -1 });
        await persistStoreUnlocked(store);
      }
      return {
        valid: true,
        isPremium: true,
        moves_remain: 0,
        max_depth: PREMIUM_MAX_DEPTH,
        unlimited: true,
      };
    }
    if (!KEY_REGEX.test(key)) {
      return { valid: false, error: 'Key must be 8 characters starting with M.' };
    }

    let idx = store.keys.findIndex((k) => k.key === key);
    if (idx === -1) {
      idx = hydrateSignedMKeyUnlocked(store, key);
    }
    if (idx === -1) {
      return { valid: false, error: 'The key you entered is not valid or has expired.' };
    }

    const record = store.keys[idx];
    if (record.status === 'revoked') {
      return { valid: false, error: 'This license key has been revoked.' };
    }
    if (record.tier === 'temporary' && (record.status === 'exhausted' || (record.movesRemain ?? 0) <= 0)) {
      return { valid: false, error: 'This temporary key has 0 moves remaining.' };
    }

    store.keys[idx] = {
      ...record,
      lastUsedAt: new Date().toISOString(),
    };
    if (isValidInstallId(installId)) {
      touchUserInStore(store, installId, {
        activeKey: key,
        tier: record.tier,
        movesRemain: record.tier === 'premium' ? -1 : (record.movesRemain ?? 0),
      });
    }
    await persistStoreUnlocked(store);

    if (record.tier === 'premium') {
      return { valid: true, isPremium: true, moves_remain: 0, max_depth: PREMIUM_MAX_DEPTH };
    }
    return {
      valid: true,
      isPremium: false,
      moves_remain: record.movesRemain ?? 0,
      max_depth: TEMPORARY_MAX_DEPTH,
    };
  });
}

export async function consumeMoveForExtension(
  rawKey: string,
  rawInstallId?: string
): Promise<{
  ok: boolean;
  isPremium?: boolean;
  moves_remain?: number;
  unlimited?: boolean;
  accessBlocked?: boolean;
  error?: string;
}> {
  const key = typeof rawKey === 'string' ? rawKey.trim().toUpperCase() : '';
  const installId = typeof rawInstallId === 'string' ? rawInstallId.trim() : '';

  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    if (isUserBlockedInStore(store, installId)) {
      return {
        ok: false,
        accessBlocked: true,
        error: 'Extension access has been disabled by the administrator.',
      };
    }

    if (key === MASTER_UNLIMITED_KEY) {
      if (isValidInstallId(installId)) {
        touchUserInStore(store, installId, {
          activeKey: key,
          tier: 'unlimited',
          movesRemain: -1,
          incrementMoves: 1,
        });
        await persistStoreUnlocked(store);
      }
      return { ok: true, isPremium: true, unlimited: true };
    }
    if (!KEY_REGEX.test(key)) {
      return { ok: false, error: 'Invalid key format.' };
    }

    let idx = store.keys.findIndex((k) => k.key === key);
    if (idx === -1) {
      idx = hydrateSignedMKeyUnlocked(store, key);
    }
    if (idx === -1) {
      return { ok: false, error: 'Key not found.' };
    }

    const record = store.keys[idx];
    if (record.status === 'revoked') {
      return { ok: false, error: 'Key has been revoked.' };
    }

    const now = new Date().toISOString();
    if (record.tier === 'premium') {
      store.keys[idx] = {
        ...record,
        usageCount: record.usageCount + 1,
        lastUsedAt: now,
      };
      if (isValidInstallId(installId)) {
        touchUserInStore(store, installId, {
          activeKey: key,
          tier: 'premium',
          movesRemain: -1,
          incrementMoves: 1,
        });
      }
      await persistStoreUnlocked(store);
      return { ok: true, isPremium: true };
    }

    const remaining = record.movesRemain ?? 0;
    if (remaining <= 0 || record.status === 'exhausted') {
      return { ok: false, moves_remain: 0, error: 'Key has no remaining moves.' };
    }

    const nextRemain = remaining - 1;
    store.keys[idx] = {
      ...record,
      movesRemain: nextRemain,
      status: nextRemain === 0 ? 'exhausted' : 'active',
      usageCount: record.usageCount + 1,
      lastUsedAt: now,
    };
    if (isValidInstallId(installId)) {
      touchUserInStore(store, installId, {
        activeKey: key,
        tier: 'temporary',
        movesRemain: nextRemain,
        incrementMoves: 1,
      });
    }
    await persistStoreUnlocked(store);
    return { ok: true, isPremium: false, moves_remain: nextRemain };
  });
}

export async function authorizeEngineForKey(params: {
  key: string;
  fen?: string;
  requestedMaxDepth?: number;
  feature?: EngineFeature;
  charge?: boolean;
  installId?: string;
  scanId?: string;
}): Promise<EngineAuthorizationResult> {
  const normalizedKey = typeof params.key === 'string' ? params.key.trim().toUpperCase() : '';
  const installId = typeof params.installId === 'string' ? params.installId.trim() : '';
  const shouldCharge = params.charge !== false;
  const feature: EngineFeature =
    params.feature === 'soft-mistakes'
      ? 'soft-mistakes'
      : params.feature === 'sac-finder'
        ? 'sac-finder'
        : params.feature === 'move-lab'
          ? 'move-lab'
          : params.feature === 'class-lab'
            ? 'class-lab'
            : 'analyze';
  const cleanFen = typeof params.fen === 'string' ? params.fen.trim().slice(0, 128) : '';
  const cleanScanId = typeof params.scanId === 'string' ? params.scanId.trim().slice(0, 64) : '';
  const requestedDepth =
    typeof params.requestedMaxDepth === 'number' && Number.isFinite(params.requestedMaxDepth)
      ? params.requestedMaxDepth
      : undefined;

  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();

    // Enforce user access block BEFORE unlimited master key, free Cloud, or license key checks
    if (isUserBlockedInStore(store, installId)) {
      return {
        authorized: false,
        status: 403,
        code: 'ACCESS_DISABLED',
        error: 'Extension access has been disabled by the administrator.',
      };
    }

    // Keyless free 200-move Cloud quota path (authenticated by valid extension installId)
    if (!normalizedKey) {
      if (!isValidInstallId(installId)) {
        return {
          authorized: false,
          status: 401,
          code: 'LICENSE_KEY_REQUIRED',
          error: 'A valid license key or install ID is required for Cloud analysis.',
        };
      }

      const nowMs = Date.now();
      const profile = store.users.find((u) => u.installId === installId);
      const windowStartMs = profile?.freeCloudWindowStartAt
        ? Date.parse(profile.freeCloudWindowStartAt) || 0
        : 0;
      const windowExpired = !windowStartMs || nowMs - windowStartMs >= FREE_CLOUD_WINDOW_MS;
      const usedInWindow = windowExpired ? 0 : Math.max(0, profile?.freeCloudWindowMoves || 0);
      const remainBefore = Math.max(0, FREE_CLOUD_WINDOW_MOVES - usedInWindow);

      if (!shouldCharge) {
        touchUserInStore(store, installId, {
          activeKey: '',
          tier: 'free',
          movesRemain: remainBefore,
          ...(windowExpired
            ? { freeCloudWindowStartAt: new Date(nowMs).toISOString(), freeCloudWindowMoves: 0 }
            : {}),
        });
        await persistStoreUnlocked(store);
        return {
          authorized: true,
          status: 200,
          tier: 'free',
          isPremium: false,
          moves_remain: remainBefore,
          maxAllowedDepth: FREE_CLOUD_MAX_DEPTH,
          charged: false,
        };
      }

      const dedupMap = getEngineDedupMap();
      if (dedupMap.size > 500) {
        for (const [entryKey, expiresAt] of dedupMap.entries()) {
          if (expiresAt <= nowMs) dedupMap.delete(entryKey);
        }
      }

      const dedupKey = cleanScanId
        ? `FREE:${installId}|scan|${cleanScanId}|${feature}`
        : cleanFen
          ? `FREE:${installId}|${cleanFen}|${feature}`
          : '';
      if (dedupKey) {
        const expiresAt = dedupMap.get(dedupKey);
        if (expiresAt && expiresAt > nowMs) {
          return {
            authorized: true,
            status: 200,
            tier: 'free',
            isPremium: false,
            moves_remain: remainBefore,
            maxAllowedDepth: FREE_CLOUD_MAX_DEPTH,
            charged: false,
          };
        }
      }

      if (remainBefore <= 0) {
        return {
          authorized: false,
          status: 403,
          code: 'MOVES_EXHAUSTED',
          error: 'Free 200-move Cloud quota exhausted. Wait for cooldown or activate a license key.',
          tier: 'free',
          isPremium: false,
          moves_remain: 0,
          maxAllowedDepth: FREE_CLOUD_MAX_DEPTH,
        };
      }

      const nextUsed = usedInWindow + 1;
      const nextRemain = Math.max(0, FREE_CLOUD_WINDOW_MOVES - nextUsed);
      const nextWindowStart = windowExpired
        ? new Date(nowMs).toISOString()
        : profile?.freeCloudWindowStartAt || new Date(nowMs).toISOString();

      touchUserInStore(store, installId, {
        activeKey: '',
        tier: 'free',
        movesRemain: nextRemain,
        incrementMoves: 1,
        freeCloudWindowStartAt: nextWindowStart,
        freeCloudWindowMoves: nextUsed,
      });
      await persistStoreUnlocked(store);

      if (dedupKey) {
        dedupMap.set(dedupKey, nowMs + ENGINE_DEDUP_TTL_MS);
      }

      return {
        authorized: true,
        status: 200,
        tier: 'free',
        isPremium: false,
        moves_remain: nextRemain,
        maxAllowedDepth: FREE_CLOUD_MAX_DEPTH,
        charged: true,
      };
    }

    if (normalizedKey === MASTER_UNLIMITED_KEY) {
      if (isValidInstallId(installId)) {
        touchUserInStore(store, installId, {
          activeKey: MASTER_UNLIMITED_KEY,
          tier: 'unlimited',
          movesRemain: -1,
          incrementMoves: shouldCharge ? 1 : 0,
        });
        await persistStoreUnlocked(store);
      }
      return {
        authorized: true,
        status: 200,
        tier: 'premium',
        isPremium: true,
        moves_remain: null,
        maxAllowedDepth: PREMIUM_MAX_DEPTH,
        charged: false,
        unlimited: true,
      };
    }
    if (!KEY_REGEX.test(normalizedKey)) {
      return {
        authorized: false,
        status: 403,
        code: 'INVALID_KEY',
        error: 'License key must be an 8-character code starting with M.',
      };
    }

    let idx = store.keys.findIndex((k) => k.key === normalizedKey);
    if (idx === -1) {
      idx = hydrateSignedMKeyUnlocked(store, normalizedKey);
    }
    if (idx === -1) {
      return {
        authorized: false,
        status: 403,
        code: 'INVALID_KEY',
        error: 'The provided license key is invalid or expired.',
      };
    }

    const record = store.keys[idx];
    if (record.status === 'revoked') {
      return {
        authorized: false,
        status: 403,
        code: 'INVALID_KEY',
        error: 'This license key has been revoked.',
      };
    }

    const maxAllowedDepth = record.tier === 'premium' ? PREMIUM_MAX_DEPTH : TEMPORARY_MAX_DEPTH;

    if (feature === 'analyze' && requestedDepth !== undefined && requestedDepth > maxAllowedDepth) {
      return {
        authorized: false,
        status: 403,
        code: 'DEPTH_LOCKED',
        error: `Temporary keys are limited to depth ${maxAllowedDepth}. Use depth <= ${maxAllowedDepth} or activate a Premium key.`,
        tier: record.tier,
        isPremium: false,
        moves_remain: record.movesRemain ?? 0,
        maxAllowedDepth,
      };
    }

    if (
      record.tier === 'temporary' &&
      (record.status === 'exhausted' || (record.movesRemain ?? 0) <= 0)
    ) {
      return {
        authorized: false,
        status: 403,
        code: 'MOVES_EXHAUSTED',
        error: 'This temporary key has 0 moves remaining.',
        tier: 'temporary',
        isPremium: false,
        moves_remain: 0,
        maxAllowedDepth,
      };
    }

    if (!shouldCharge) {
      return {
        authorized: true,
        status: 200,
        tier: record.tier,
        isPremium: record.tier === 'premium',
        moves_remain: record.tier === 'premium' ? null : (record.movesRemain ?? 0),
        maxAllowedDepth,
        charged: false,
      };
    }

    const nowMs = Date.now();
    const dedupMap = getEngineDedupMap();
    if (dedupMap.size > 500) {
      for (const [entryKey, expiresAt] of dedupMap.entries()) {
        if (expiresAt <= nowMs) dedupMap.delete(entryKey);
      }
    }

    const dedupKey = cleanScanId
      ? `${normalizedKey}|scan|${cleanScanId}|${feature}`
      : cleanFen
        ? `${normalizedKey}|${cleanFen}|${feature}`
        : '';
    if (dedupKey) {
      const expiresAt = dedupMap.get(dedupKey);
      if (expiresAt && expiresAt > nowMs) {
        return {
          authorized: true,
          status: 200,
          tier: record.tier,
          isPremium: record.tier === 'premium',
          moves_remain: record.tier === 'premium' ? null : (record.movesRemain ?? 0),
          maxAllowedDepth,
          charged: false,
        };
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    let nextRemain: number | null = null;
    let nextStatus: KeyStatus = record.status;

    if (record.tier === 'temporary') {
      nextRemain = Math.max(0, (record.movesRemain ?? 0) - 1);
      nextStatus = nextRemain === 0 ? 'exhausted' : 'active';
    }

    store.keys[idx] = {
      ...record,
      movesRemain: nextRemain,
      status: nextStatus,
      usageCount: record.usageCount + 1,
      lastUsedAt: nowIso,
    };
    if (isValidInstallId(installId)) {
      touchUserInStore(store, installId, {
        activeKey: normalizedKey,
        tier: record.tier,
        movesRemain: record.tier === 'premium' ? -1 : (nextRemain ?? 0),
        incrementMoves: 1,
      });
    }
    await persistStoreUnlocked(store);

    if (dedupKey) {
      dedupMap.set(dedupKey, nowMs + ENGINE_DEDUP_TTL_MS);
    }

    return {
      authorized: true,
      status: 200,
      tier: record.tier,
      isPremium: record.tier === 'premium',
      moves_remain: nextRemain,
      maxAllowedDepth,
      charged: true,
    };
  });
}

export async function upsertExtensionProfile(input: {
  installId: string;
  activeKey?: string;
  engineProvider?: string;
  extensionVersion?: string;
  userAgent?: string;
  moveDelta?: number;
}): Promise<{ allowed: boolean; profile: UserProfileRecord }> {
  const installId = input.installId.trim();
  if (!isValidInstallId(installId)) {
    throw new Error('Invalid installId.');
  }

  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    const now = new Date().toISOString();
    const idx = store.users.findIndex((u) => u.installId === installId);

    const activeKey = typeof input.activeKey === 'string'
      ? input.activeKey.trim().toUpperCase().slice(0, 32)
      : idx >= 0 ? store.users[idx].activeKey : '';

    let tier: UserProfileRecord['tier'] = 'free';
    let movesRemain = -1;
    if (activeKey === MASTER_UNLIMITED_KEY) {
      tier = 'unlimited';
      movesRemain = -1;
    } else if (KEY_REGEX.test(activeKey)) {
      const matched = store.keys.find((k) => k.key === activeKey);
      if (matched) {
        tier = matched.tier;
        movesRemain = matched.tier === 'premium' ? -1 : (matched.movesRemain ?? 0);
      } else {
        tier = 'temporary';
      }
    }

    const moveDelta = Math.max(0, Math.min(50, Math.floor(Number(input.moveDelta) || 0)));
    const engineProvider =
      typeof input.engineProvider === 'string' && input.engineProvider.trim()
        ? input.engineProvider.trim().slice(0, 40)
        : idx >= 0 ? store.users[idx].engineProvider : 'hosted';
    const extensionVersion =
      typeof input.extensionVersion === 'string' && input.extensionVersion.trim()
        ? input.extensionVersion.trim().slice(0, 24)
        : idx >= 0 ? store.users[idx].extensionVersion : '2.1.0';
    const userAgent =
      typeof input.userAgent === 'string' && input.userAgent.trim()
        ? input.userAgent.trim().slice(0, 240)
        : idx >= 0 ? store.users[idx].userAgent : '';

    if (idx === -1) {
      const created: UserProfileRecord = {
        installId,
        allowed: true,
        note: '',
        activeKey,
        tier,
        engineProvider,
        extensionVersion,
        userAgent,
        firstSeenAt: now,
        lastSeenAt: now,
        moveCount: moveDelta,
        movesRemain,
      };
      store.users.unshift(created);
      await persistStoreUnlocked(store);
      return { allowed: true, profile: created };
    }

    const current = store.users[idx];
    const updated: UserProfileRecord = {
      ...current,
      activeKey,
      tier,
      engineProvider,
      extensionVersion,
      userAgent,
      lastSeenAt: now,
      moveCount: current.moveCount + moveDelta,
      movesRemain,
    };
    store.users[idx] = updated;
    await persistStoreUnlocked(store);
    return { allowed: updated.allowed, profile: updated };
  });
}

export async function listUserProfiles(): Promise<UserProfileRecord[]> {
  const store = await withStoreLock(() => loadStoreUnlocked());
  return [...store.users].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function updateUserProfile(
  installId: string,
  updates: { allowed?: boolean; note?: string }
): Promise<UserProfileRecord | null> {
  const cleanId = installId.trim();
  if (!isValidInstallId(cleanId)) return null;

  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    const idx = store.users.findIndex((u) => u.installId === cleanId);
    if (idx === -1) return null;

    const current = store.users[idx];
    const next: UserProfileRecord = {
      ...current,
      allowed: typeof updates.allowed === 'boolean' ? updates.allowed : current.allowed,
      note: typeof updates.note === 'string' ? updates.note.trim().slice(0, 200) : current.note,
      adminUpdatedAt: new Date().toISOString(),
    };
    store.users[idx] = next;
    await persistStoreUnlocked(store);
    return next;
  });
}

export async function deleteUserProfile(installId: string): Promise<boolean> {
  const cleanId = installId.trim();
  if (!isValidInstallId(cleanId)) return false;

  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();
    const before = store.users.length;
    store.users = store.users.filter((u) => u.installId !== cleanId);
    if (store.users.length === before) return false;
    await persistStoreUnlocked(store);
    return true;
  });
}

export async function mergeStoreSnapshot(incoming: {
  users?: UserProfileRecord[];
  keys?: LicenseKeyRecord[];
  downloadConfig?: DownloadConfig | null;
}): Promise<StoreData> {
  return withStoreLock(async () => {
    const store = await loadStoreUnlocked();

    // 1. Merge downloadConfig by newest updatedAt
    if (incoming.downloadConfig && isValidDownloadUrl(incoming.downloadConfig.url || '')) {
      const localTs = Date.parse(store.downloadConfig.updatedAt || '') || 0;
      const remoteTs = Date.parse(incoming.downloadConfig.updatedAt || '') || 0;
      if (remoteTs > localTs && (incoming.downloadConfig.url || incoming.downloadConfig.label)) {
        store.downloadConfig = {
          url: String(incoming.downloadConfig.url || '').trim().slice(0, 500),
          label: String(incoming.downloadConfig.label || 'Download Mujahi Chess').trim().slice(0, 60),
          version: String(incoming.downloadConfig.version || 'v2.1.0').trim().slice(0, 24),
          fileSize: String(incoming.downloadConfig.fileSize || 'Chrome & Lemur MV3').trim().slice(0, 40),
          notes: String(incoming.downloadConfig.notes || '').trim().slice(0, 280),
          updatedAt: incoming.downloadConfig.updatedAt,
        };
      }
    }

    // 2. Merge license keys
    const keyMap = new Map<string, LicenseKeyRecord>();
    for (const k of store.keys) {
      keyMap.set(k.key, k);
    }
    if (Array.isArray(incoming.keys)) {
      for (const remoteKey of incoming.keys) {
        if (!remoteKey || !KEY_REGEX.test(String(remoteKey.key || '').trim().toUpperCase())) {
          continue;
        }
        const normalizedKey = remoteKey.key.trim().toUpperCase();
        const localKey = keyMap.get(normalizedKey);
        if (!localKey) {
          keyMap.set(normalizedKey, { ...remoteKey, key: normalizedKey });
        } else {
          const preferServer = (localKey.usageCount || 0) >= (remoteKey.usageCount || 0);
          keyMap.set(normalizedKey, {
            ...localKey,
            note: localKey.note || remoteKey.note || '',
            status: preferServer ? localKey.status : remoteKey.status,
            movesRemain:
              localKey.tier === 'premium'
                ? null
                : Math.min(localKey.movesRemain ?? 0, remoteKey.movesRemain ?? 0),
            usageCount: Math.max(localKey.usageCount || 0, remoteKey.usageCount || 0),
            lastUsedAt:
              (localKey.lastUsedAt || '') >= (remoteKey.lastUsedAt || '')
                ? localKey.lastUsedAt
                : remoteKey.lastUsedAt,
          });
        }
      }
    }
    store.keys = Array.from(keyMap.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );

    // 3. Merge user profiles
    const userMap = new Map<string, UserProfileRecord>();
    for (const u of store.users) {
      userMap.set(u.installId, u);
    }
    if (Array.isArray(incoming.users)) {
      for (const remoteUser of incoming.users) {
        if (!remoteUser || !isValidInstallId(remoteUser.installId)) continue;
        const localUser = userMap.get(remoteUser.installId);
        if (!localUser) {
          userMap.set(remoteUser.installId, {
            ...remoteUser,
            allowed: remoteUser.allowed !== false,
          });
        } else {
          const localAdminTs = Date.parse(localUser.adminUpdatedAt || '') || 0;
          const remoteAdminTs = Date.parse(remoteUser.adminUpdatedAt || '') || 0;
          const useRemoteAdminFields = remoteAdminTs >= localAdminTs;
          const useRemoteTelemetry =
            (remoteUser.lastSeenAt || '') > (localUser.lastSeenAt || '');
          userMap.set(remoteUser.installId, {
            ...localUser,
            allowed: useRemoteAdminFields ? remoteUser.allowed !== false : localUser.allowed,
            note: useRemoteAdminFields
              ? (remoteUser.note || localUser.note || '')
              : (localUser.note || remoteUser.note || ''),
            adminUpdatedAt: useRemoteAdminFields
              ? remoteUser.adminUpdatedAt
              : localUser.adminUpdatedAt,
            activeKey: useRemoteTelemetry
              ? remoteUser.activeKey
              : (localUser.activeKey || remoteUser.activeKey),
            tier: useRemoteTelemetry ? remoteUser.tier : localUser.tier,
            engineProvider: useRemoteTelemetry
              ? remoteUser.engineProvider
              : localUser.engineProvider,
            extensionVersion: useRemoteTelemetry
              ? remoteUser.extensionVersion
              : localUser.extensionVersion,
            userAgent: localUser.userAgent || remoteUser.userAgent || '',
            firstSeenAt:
              localUser.firstSeenAt && remoteUser.firstSeenAt
                ? localUser.firstSeenAt < remoteUser.firstSeenAt
                  ? localUser.firstSeenAt
                  : remoteUser.firstSeenAt
                : localUser.firstSeenAt || remoteUser.firstSeenAt,
            lastSeenAt: useRemoteTelemetry ? remoteUser.lastSeenAt : localUser.lastSeenAt,
            moveCount: Math.max(localUser.moveCount || 0, remoteUser.moveCount || 0),
            movesRemain: useRemoteTelemetry ? remoteUser.movesRemain : localUser.movesRemain,
          });
        }
      }
    }
    store.users = Array.from(userMap.values()).sort((a, b) =>
      b.lastSeenAt.localeCompare(a.lastSeenAt)
    );

    await persistStoreUnlocked(store);
    return cloneStore(store);
  });
}
