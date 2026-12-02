'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { motion } from 'motion/react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  ArrowLeft,
  Cloud,
  CloudOff,
  Crown,
  Download,
  Eye,
  EyeOff,
  FolderGit2,
  KeyRound,
  Lock,
  LogOut,
  Menu,
  RefreshCw,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { getFirebaseAuth, testConnection } from '@/lib/firebase';
import {
  ADMIN_EMAIL,
  ensureAdminDoc,
  fetchAllFromFirestore,
  signInGoogleAdmin,
  signOutGoogleAdmin,
  upsertDownloadConfigInFirestore,
  upsertLicenseKeyInFirestore,
  upsertUserProfileInFirestore,
} from '@/lib/firestore-sync';
import type { StoreData } from '@/lib/store';
import AdminDownloadEditor from './AdminDownloadEditor';
import AdminKeyManager from './AdminKeyManager';
import AdminUserManager from './AdminUserManager';
import LiveApiConsole from './LiveApiConsole';
import RepoExplorer, { RepoFileEntry } from './RepoExplorer';

type AdminTab = 'users' | 'keys' | 'download' | 'console' | 'repo';

const TAB_ITEMS: { id: AdminTab; label: string; icon: typeof KeyRound }[] = [
  { id: 'users', label: 'User Profiles', icon: Users },
  { id: 'keys', label: 'License Keys', icon: KeyRound },
  { id: 'download', label: 'Download Link', icon: Download },
  { id: 'console', label: 'Live API Console', icon: Terminal },
  { id: 'repo', label: 'Repository Viewer', icon: FolderGit2 },
];

export default function AdminPortal({ initialAuthenticated }: { initialAuthenticated: boolean }) {
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>('users');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [repoFiles, setRepoFiles] = useState<RepoFileEntry[]>([]);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [repoLoadedOnce, setRepoLoadedOnce] = useState(false);
  const repoLoading = authenticated && activeTab === 'repo' && !repoLoadedOnce && !repoError;

  const cloudConnected = Boolean(
    firebaseUser && firebaseUser.email === ADMIN_EMAIL && firebaseUser.emailVerified
  );

  const handleUnauthorized = useCallback(() => {
    setAuthenticated(false);
    setRepoLoadedOnce(false);
    setRepoFiles([]);
    setAuthError('Your admin session expired. Sign in again to continue.');
  }, []);

  const syncWithFirestoreAndServer = useCallback(async () => {
    const user = getFirebaseAuth().currentUser;
    if (!user || user.email !== ADMIN_EMAIL || !user.emailVerified) return;
    setSyncingCloud(true);
    setCloudError(null);
    try {
      await ensureAdminDoc(user);
      const remoteSnapshot = await fetchAllFromFirestore();
      const res = await fetch('/api/admin/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'MujahiAdmin',
        },
        body: JSON.stringify(remoteSnapshot),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error('Failed to reconcile server store with Firestore');
      }
      const merged = (await res.json()) as StoreData;

      for (const u of merged.users || []) {
        await upsertUserProfileInFirestore(u);
      }
      for (const k of merged.keys || []) {
        await upsertLicenseKeyInFirestore(k);
      }
      if (merged.downloadConfig) {
        await upsertDownloadConfigInFirestore(merged.downloadConfig);
      }
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Cloud sync warning');
    } finally {
      setSyncingCloud(false);
    }
  }, [handleUnauthorized]);

  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(getFirebaseAuth(), (user) => {
      if (user && user.email === ADMIN_EMAIL && user.emailVerified) {
        setFirebaseUser(user);
        setCloudError(null);
      } else {
        setFirebaseUser(null);
      }
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!authenticated || !cloudConnected) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void syncWithFirestoreAndServer();
    });
    return () => {
      active = false;
    };
  }, [authenticated, cloudConnected, syncWithFirestoreAndServer]);

  useEffect(() => {
    if (!authenticated || activeTab !== 'repo' || repoLoadedOnce) return;
    let active = true;

    fetch('/api/repo', { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) {
          if (active) handleUnauthorized();
          return null;
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load repository files');
        return data;
      })
      .then((data) => {
        if (!active || !data) return;
        setRepoError(null);
        setRepoFiles(data.files || []);
        setRepoLoadedOnce(true);
      })
      .catch((err) => {
        if (active) setRepoError(err instanceof Error ? err.message : 'Unable to read repository');
      });

    return () => {
      active = false;
    };
  }, [authenticated, activeTab, repoLoadedOnce, handleUnauthorized]);

  const handleConnectGoogleCloud = async () => {
    setCloudError(null);
    setSyncingCloud(true);
    try {
      const user = await signInGoogleAdmin();
      setFirebaseUser(user);
      await syncWithFirestoreAndServer();
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setSyncingCloud(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSigningIn(true);
    setAuthError(null);

    try {
      const res = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'MujahiAdmin',
        },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setAuthError(data?.error || 'Authentication failed.');
        return;
      }
      setPassword('');
      setAuthenticated(true);
    } catch {
      setAuthError('Network error reaching authentication endpoint.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await fetch('/api/admin/auth', {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'MujahiAdmin' },
      });
    } catch {
      // Clear local UI state regardless
    }
    try {
      await signOutGoogleAdmin();
    } catch {
      // Ignore firebase signout failures
    }
    setAuthenticated(false);
    setFirebaseUser(null);
    setRepoLoadedOnce(false);
    setRepoFiles([]);
    setPassword('');
    setAuthError(null);
  };

  if (!authenticated) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#0C0C0F] px-4 py-12 text-white">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22 }}
          className="w-full max-w-md rounded-[20px] border border-white/10 bg-[#141417]/90 p-7 shadow-[0_20px_60px_rgba(0,0,0,0.6)] backdrop-blur-md sm:p-8"
        >
          <div className="mb-6 flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-[#81B64C]/15 text-[#81B64C]">
              <Lock className="h-4 w-4" />
            </span>
            <div>
              <div
                className="text-base font-bold text-white"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                Mujahi Chess Admin
              </div>
              <div className="text-xs text-[#A1A1AA]">Restricted management portal</div>
            </div>
          </div>

          <form onSubmit={handleSignIn} className="space-y-4">
            <div>
              <label htmlFor="admin-password" className="mb-1.5 block text-xs font-semibold text-[#E4E4E7]">
                Admin Password
              </label>
              <div className="relative">
                <input
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  placeholder="Enter admin password"
                  className="h-10 w-full rounded-lg border border-white/10 bg-white/5 pl-3 pr-10 text-sm text-white placeholder-[#71717A] focus:border-[#81B64C] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-[#A1A1AA] hover:text-white"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {authError && (
              <div className="rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#FECACA]">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={signingIn}
              className="inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#81B64C] px-4 text-sm font-bold text-[#121212] shadow-[0_4px_15px_rgba(129,182,76,0.35)] transition-colors hover:bg-[#A3D160] disabled:opacity-50"
            >
              <span>{signingIn ? 'Verifying...' : 'Unlock Admin Panel'}</span>
            </button>
          </form>

          <div className="mt-6 border-t border-white/10 pt-4 text-center">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1A1AA] hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Return to Mujahi Chess</span>
            </Link>
          </div>
        </motion.div>
      </div>
    );
  }

  const activeMeta = TAB_ITEMS.find((t) => t.id === activeTab) || TAB_ITEMS[0];

  return (
    <div className="min-h-screen flex flex-col bg-[#0C0C0F] text-white">
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#121215]/90 backdrop-blur-md">
        <div className="flex h-14 items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-white/5 text-white lg:hidden"
              aria-label="Toggle admin sidebar"
            >
              {mobileNavOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>

            <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#81B64C]/15 text-[#81B64C]">
                <Crown className="h-3.5 w-3.5" />
              </span>
              <span className="font-bold text-white whitespace-nowrap" style={{ fontFamily: 'var(--font-display)' }}>
                Mujahi Chess
              </span>
              <span className="text-[#52525B]">/</span>
              <span className="hidden text-[#A1A1AA] sm:inline whitespace-nowrap">Admin Panel</span>
              <span className="hidden text-[#52525B] sm:inline">/</span>
              <span className="truncate font-semibold text-[#81B64C]">{activeMeta.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {cloudConnected ? (
              <button
                type="button"
                onClick={syncWithFirestoreAndServer}
                disabled={syncingCloud}
                title={`Cloud Sync active (${ADMIN_EMAIL})`}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#81B64C]/35 bg-[#81B64C]/12 px-2.5 text-xs font-medium text-[#A3D160] hover:bg-[#81B64C]/20 disabled:opacity-60 whitespace-nowrap"
              >
                {syncingCloud ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Cloud className="h-3.5 w-3.5" />
                )}
                <span className="hidden md:inline">
                  {syncingCloud ? 'Syncing…' : 'Cloud Synced'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleConnectGoogleCloud}
                disabled={syncingCloud}
                title="Connect Google account for persistent Firestore cloud storage"
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/12 px-2.5 text-xs font-medium text-[#FDE68A] hover:bg-[#F59E0B]/20 disabled:opacity-60 whitespace-nowrap"
              >
                <CloudOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">
                  {syncingCloud ? 'Connecting…' : 'Connect Cloud DB'}
                </span>
              </button>
            )}
            <Link
              href="/"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-[#E4E4E7] hover:bg-white/10 hover:text-white whitespace-nowrap"
            >
              <span>Public Site</span>
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3 text-xs font-medium text-[#FCA5A5] hover:bg-[#F87171]/20 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <div className="flex flex-1">
        <aside
          className={`${
            mobileNavOpen ? 'fixed inset-y-14 left-0 z-30 block' : 'hidden'
          } w-60 shrink-0 border-r border-white/10 bg-[#121215] p-4 lg:static lg:block`}
        >
          <div className="mb-3 px-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Operations
          </div>
          <nav className="space-y-1" aria-label="Admin sections">
            {TAB_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition-colors ${
                    isActive
                      ? 'bg-[#81B64C] text-[#121212]'
                      : 'text-[#A1A1AA] hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {cloudError && (
            <div className="mt-4 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 p-3 text-[11px] text-[#FECACA]">
              {cloudError}
            </div>
          )}
        </aside>

        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8">
          <div className="mx-auto max-w-6xl">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16 }}
            >
              {activeTab === 'users' && (
                <AdminUserManager
                  onUnauthorized={handleUnauthorized}
                  cloudConnected={cloudConnected}
                />
              )}
              {activeTab === 'keys' && (
                <AdminKeyManager
                  onUnauthorized={handleUnauthorized}
                  cloudConnected={cloudConnected}
                />
              )}
              {activeTab === 'download' && (
                <AdminDownloadEditor
                  onUnauthorized={handleUnauthorized}
                  cloudConnected={cloudConnected}
                />
              )}
              {activeTab === 'console' && <LiveApiConsole />}
              {activeTab === 'repo' && (
                <RepoExplorer
                  files={repoFiles}
                  loadingList={repoLoading}
                  listError={repoError}
                />
              )}
            </motion.div>
          </div>
        </main>
      </div>
    </div>
  );
}
