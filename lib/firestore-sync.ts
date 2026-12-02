'use client';

import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  getFirebaseAuth,
  getFirebaseDb,
  handleFirestoreError,
  OperationType,
} from './firebase';
import type { DownloadConfig, LicenseKeyRecord, UserProfileRecord } from './store';

export const ADMIN_EMAIL = 'ri96414693@gmail.com';
const INSTALL_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const KEY_REGEX = /^M[A-Z0-9]{7}$/;

function sanitizeStr(val: unknown, maxLen: number): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function toUserProfileDoc(profile: UserProfileRecord, isCreate: boolean) {
  const tier =
    profile.tier === 'temporary' ||
    profile.tier === 'premium' ||
    profile.tier === 'unlimited'
      ? profile.tier
      : 'free';

  const base = {
    installId: sanitizeStr(profile.installId, 64),
    allowed: Boolean(profile.allowed),
    note: sanitizeStr(profile.note, 200),
    activeKey: sanitizeStr(profile.activeKey, 32),
    tier,
    engineProvider: sanitizeStr(profile.engineProvider, 40) || 'hosted',
    extensionVersion: sanitizeStr(profile.extensionVersion, 24) || '2.1.0',
    userAgent: sanitizeStr(profile.userAgent, 240),
    firstSeenAt: sanitizeStr(profile.firstSeenAt, 40) || new Date().toISOString(),
    lastSeenAt: sanitizeStr(profile.lastSeenAt, 40) || new Date().toISOString(),
    moveCount: Math.max(0, Math.floor(Number(profile.moveCount) || 0)),
    movesRemain: Math.max(-1, Math.floor(Number(profile.movesRemain ?? -1))),
    managedBy: ADMIN_EMAIL,
    updatedAt: serverTimestamp(),
  };

  if (isCreate) {
    return { ...base, createdAt: serverTimestamp() };
  }
  return base;
}

function fromUserDoc(data: Record<string, unknown>): UserProfileRecord | null {
  const installId = sanitizeStr(data.installId, 64);
  if (!INSTALL_ID_REGEX.test(installId)) return null;
  const updatedAtField = data.updatedAt;
  const updatedAtIso =
    updatedAtField instanceof Timestamp
      ? updatedAtField.toDate().toISOString()
      : sanitizeStr(data.lastSeenAt, 40) || new Date().toISOString();

  return {
    installId,
    allowed: data.allowed !== false,
    note: sanitizeStr(data.note, 200),
    activeKey: sanitizeStr(data.activeKey, 32),
    tier:
      data.tier === 'temporary' || data.tier === 'premium' || data.tier === 'unlimited'
        ? data.tier
        : 'free',
    engineProvider: sanitizeStr(data.engineProvider, 40) || 'hosted',
    extensionVersion: sanitizeStr(data.extensionVersion, 24) || '2.1.0',
    userAgent: sanitizeStr(data.userAgent, 240),
    firstSeenAt: sanitizeStr(data.firstSeenAt, 40) || updatedAtIso,
    lastSeenAt: sanitizeStr(data.lastSeenAt, 40) || updatedAtIso,
    moveCount: Math.max(0, Math.floor(Number(data.moveCount) || 0)),
    movesRemain: Math.max(-1, Math.floor(Number(data.movesRemain ?? -1))),
    adminUpdatedAt: updatedAtIso,
  };
}

function toLicenseKeyDoc(record: LicenseKeyRecord, isCreate: boolean) {
  const tier = record.tier === 'premium' ? 'premium' : 'temporary';
  const status =
    record.status === 'revoked' || record.status === 'exhausted' ? record.status : 'active';
  const movesTotal =
    tier === 'premium' ? -1 : Math.max(-1, Math.floor(Number(record.movesTotal ?? 60)));
  const movesRemain =
    tier === 'premium' ? -1 : Math.max(-1, Math.floor(Number(record.movesRemain ?? 0)));

  const base = {
    key: sanitizeStr(record.key, 8).toUpperCase(),
    tier,
    movesTotal,
    movesRemain,
    status,
    note: sanitizeStr(record.note, 120),
    createdAtIso: sanitizeStr(record.createdAt, 40) || new Date().toISOString(),
    lastUsedAtIso: sanitizeStr(record.lastUsedAt ?? '', 40),
    usageCount: Math.max(0, Math.floor(Number(record.usageCount) || 0)),
    managedBy: ADMIN_EMAIL,
    updatedAt: serverTimestamp(),
  };

  if (isCreate) {
    return { ...base, createdAt: serverTimestamp() };
  }
  return base;
}

function fromKeyDoc(data: Record<string, unknown>): LicenseKeyRecord | null {
  const key = sanitizeStr(data.key, 8).toUpperCase();
  if (!KEY_REGEX.test(key)) return null;
  const tier = data.tier === 'premium' ? 'premium' : 'temporary';
  const status =
    data.status === 'revoked' || data.status === 'exhausted' ? data.status : 'active';
  const movesTotalNum = Number(data.movesTotal);
  const movesRemainNum = Number(data.movesRemain);

  return {
    key,
    tier,
    movesTotal: tier === 'premium' || movesTotalNum < 0 ? null : Math.floor(movesTotalNum || 60),
    movesRemain: tier === 'premium' || movesRemainNum < 0 ? null : Math.floor(movesRemainNum || 0),
    status,
    note: sanitizeStr(data.note, 120),
    createdAt: sanitizeStr(data.createdAtIso, 40) || new Date().toISOString(),
    lastUsedAt: sanitizeStr(data.lastUsedAtIso, 40) || null,
    usageCount: Math.max(0, Math.floor(Number(data.usageCount) || 0)),
  };
}

export async function signInGoogleAdmin(): Promise<User> {
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account', login_hint: ADMIN_EMAIL });
  const cred = await signInWithPopup(auth, provider);
  if (cred.user.email !== ADMIN_EMAIL || !cred.user.emailVerified) {
    await firebaseSignOut(auth);
    throw new Error(`Please sign in with the verified admin account (${ADMIN_EMAIL}).`);
  }
  await ensureAdminDoc(cred.user);
  return cred.user;
}

export async function signOutGoogleAdmin(): Promise<void> {
  await firebaseSignOut(getFirebaseAuth());
}

export async function ensureAdminDoc(user: User): Promise<void> {
  if (!user.emailVerified || user.email !== ADMIN_EMAIL) return;
  const db = getFirebaseDb();
  const ref = doc(db, 'admins', user.uid);
  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email: user.email,
        role: 'admin',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeFirestoreUsers(
  onData: (users: UserProfileRecord[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const db = getFirebaseDb();
  const q = query(collection(db, 'users'), where('managedBy', '==', ADMIN_EMAIL));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: UserProfileRecord[] = [];
      snapshot.forEach((docSnap) => {
        const parsed = fromUserDoc(docSnap.data());
        if (parsed) list.push(parsed);
      });
      list.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, 'users');
      } catch {
        // Error already formatted and logged
      }
    }
  );
}

export async function upsertUserProfileInFirestore(profile: UserProfileRecord): Promise<void> {
  if (!INSTALL_ID_REGEX.test(profile.installId)) return;
  const db = getFirebaseDb();
  const path = `users/${profile.installId}`;
  const ref = doc(db, 'users', profile.installId);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const updatePayload = toUserProfileDoc(profile, false);
      const { installId: _i, managedBy: _m, ...mutableFields } = updatePayload;
      void _i;
      void _m;
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, toUserProfileDoc(profile, true));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteUserProfileInFirestore(installId: string): Promise<void> {
  if (!INSTALL_ID_REGEX.test(installId)) return;
  const db = getFirebaseDb();
  const path = `users/${installId}`;
  try {
    await deleteDoc(doc(db, 'users', installId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertLicenseKeyInFirestore(record: LicenseKeyRecord): Promise<void> {
  if (!KEY_REGEX.test(record.key.trim().toUpperCase())) return;
  const db = getFirebaseDb();
  const normalized = record.key.trim().toUpperCase();
  const path = `keys/${normalized}`;
  const ref = doc(db, 'keys', normalized);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const payload = toLicenseKeyDoc(record, false);
      await updateDoc(ref, {
        movesTotal: payload.movesTotal,
        movesRemain: payload.movesRemain,
        status: payload.status,
        note: payload.note,
        lastUsedAtIso: payload.lastUsedAtIso,
        usageCount: payload.usageCount,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, toLicenseKeyDoc(record, true));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteLicenseKeyInFirestore(keyCode: string): Promise<void> {
  const normalized = keyCode.trim().toUpperCase();
  if (!KEY_REGEX.test(normalized)) return;
  const db = getFirebaseDb();
  const path = `keys/${normalized}`;
  try {
    await deleteDoc(doc(db, 'keys', normalized));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertDownloadConfigInFirestore(config: DownloadConfig): Promise<void> {
  const db = getFirebaseDb();
  const path = 'config/download';
  const ref = doc(db, 'config', 'download');
  const base = {
    url: sanitizeStr(config.url, 500),
    label: sanitizeStr(config.label, 60) || 'Download Mujahi Chess',
    version: sanitizeStr(config.version, 24) || 'v2.1.0',
    fileSize: sanitizeStr(config.fileSize, 40) || 'Chrome & Lemur MV3',
    notes: sanitizeStr(config.notes, 280),
    updatedAtIso: sanitizeStr(config.updatedAt, 40) || new Date().toISOString(),
    managedBy: ADMIN_EMAIL,
    updatedAt: serverTimestamp(),
  };
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const { managedBy: _m, ...mutableFields } = base;
      void _m;
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, { ...base, createdAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchAllFromFirestore(): Promise<{
  users: UserProfileRecord[];
  keys: LicenseKeyRecord[];
  downloadConfig: DownloadConfig | null;
}> {
  const db = getFirebaseDb();
  const users: UserProfileRecord[] = [];
  const keys: LicenseKeyRecord[] = [];
  let downloadConfig: DownloadConfig | null = null;

  try {
    const usersSnap = await getDocs(
      query(collection(db, 'users'), where('managedBy', '==', ADMIN_EMAIL))
    );
    usersSnap.forEach((d) => {
      const parsed = fromUserDoc(d.data());
      if (parsed) users.push(parsed);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }

  try {
    const keysSnap = await getDocs(
      query(collection(db, 'keys'), where('managedBy', '==', ADMIN_EMAIL))
    );
    keysSnap.forEach((d) => {
      const parsed = fromKeyDoc(d.data());
      if (parsed) keys.push(parsed);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'keys');
  }

  try {
    const cfgSnap = await getDoc(doc(db, 'config', 'download'));
    if (cfgSnap.exists()) {
      const d = cfgSnap.data();
      downloadConfig = {
        url: sanitizeStr(d.url, 500),
        label: sanitizeStr(d.label, 60) || 'Download Mujahi Chess',
        version: sanitizeStr(d.version, 24) || 'v2.1.0',
        fileSize: sanitizeStr(d.fileSize, 40) || 'Chrome & Lemur MV3',
        notes: sanitizeStr(d.notes, 280),
        updatedAt: sanitizeStr(d.updatedAtIso, 40) || new Date().toISOString(),
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'config/download');
  }

  return { users, keys, downloadConfig };
}
