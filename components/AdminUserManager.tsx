'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Pencil,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  deleteUserProfileInFirestore,
  subscribeFirestoreUsers,
  upsertUserProfileInFirestore,
} from '@/lib/firestore-sync';
import type { UserProfileRecord } from '@/lib/store';

interface UserStats {
  total: number;
  allowed: number;
  blocked: number;
  activeToday: number;
}

const ADMIN_HEADERS = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'MujahiAdmin',
};

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function summarizeBrowser(ua: string): string {
  if (!ua) return 'Browser';
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/OPR\//i.test(ua)) return 'Opera';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/Chrome\//i.test(ua)) return 'Chrome';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  return ua.slice(0, 22);
}

export default function AdminUserManager({
  onUnauthorized,
  cloudConnected,
}: {
  onUnauthorized: () => void;
  cloudConnected: boolean;
}) {
  const [users, setUsers] = useState<UserProfileRecord[]>([]);
  const [stats, setStats] = useState<UserStats>({
    total: 0,
    allowed: 0,
    blocked: 0,
    activeToday: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [accessFilter, setAccessFilter] = useState<'all' | 'allowed' | 'blocked'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const recomputeStats = useCallback((list: UserProfileRecord[]): UserStats => {
    const now = Date.now();
    return {
      total: list.length,
      allowed: list.filter((u) => u.allowed !== false).length,
      blocked: list.filter((u) => u.allowed === false).length,
      activeToday: list.filter((u) => {
        const ts = Date.parse(u.lastSeenAt || '');
        return Number.isFinite(ts) && now - ts <= 86_400_000;
      }).length,
    };
  }, []);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/users', { cache: 'no-store' });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load user profiles');
      const list: UserProfileRecord[] = data.users || [];
      setUsers(list);
      setStats(data.stats || recomputeStats(list));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch user profiles');
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized, recomputeStats]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadUsers();
    });
    return () => {
      active = false;
    };
  }, [loadUsers]);

  useEffect(() => {
    if (!cloudConnected) return;
    const unsub = subscribeFirestoreUsers(
      (cloudList) => {
        setUsers((prev) => {
          const merged = new Map<string, UserProfileRecord>();
          for (const item of prev) merged.set(item.installId, item);
          for (const item of cloudList) {
            const existing = merged.get(item.installId);
            if (!existing) {
              merged.set(item.installId, item);
            } else {
              const existingAdmin = Date.parse(existing.adminUpdatedAt || '') || 0;
              const cloudAdmin = Date.parse(item.adminUpdatedAt || '') || 0;
              const pickCloudAdmin = cloudAdmin >= existingAdmin;
              merged.set(item.installId, {
                ...existing,
                allowed: pickCloudAdmin ? item.allowed : existing.allowed,
                note: pickCloudAdmin ? item.note : existing.note,
                moveCount: Math.max(existing.moveCount || 0, item.moveCount || 0),
                lastSeenAt:
                  (item.lastSeenAt || '') > (existing.lastSeenAt || '')
                    ? item.lastSeenAt
                    : existing.lastSeenAt,
              });
            }
          }
          const sorted = Array.from(merged.values()).sort((a, b) =>
            b.lastSeenAt.localeCompare(a.lastSeenAt)
          );
          setStats(recomputeStats(sorted));
          return sorted;
        });
      },
      () => {
        // Keep API-backed state usable even if Firestore listener hits quota/offline
      }
    );
    return () => unsub();
  }, [cloudConnected, recomputeStats]);

  const handleToggleAccess = async (user: UserProfileRecord) => {
    setBusyId(user.installId);
    setError(null);
    const nextAllowed = !user.allowed;
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ installId: user.installId, allowed: nextAllowed }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update access state');
      const updatedUser: UserProfileRecord = data.user;
      if (cloudConnected && updatedUser) {
        await upsertUserProfileInFirestore(updatedUser);
      }
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update user access');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveNote = async (user: UserProfileRecord) => {
    setBusyId(user.installId);
    setError(null);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ installId: user.installId, note: noteDraft }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save user note');
      const updatedUser: UserProfileRecord = data.user;
      if (cloudConnected && updatedUser) {
        await upsertUserProfileInFirestore(updatedUser);
      }
      setEditingNoteId(null);
      setNoteDraft('');
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save note');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteUser = async (installId: string) => {
    setBusyId(installId);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users?installId=${encodeURIComponent(installId)}`, {
        method: 'DELETE',
        headers: ADMIN_HEADERS,
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete user profile');
      if (cloudConnected) {
        await deleteUserProfileInFirestore(installId);
      }
      setPendingDelete(null);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete user');
    } finally {
      setBusyId(null);
    }
  };

  const copyInstallId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (accessFilter === 'allowed' && !u.allowed) return false;
      if (accessFilter === 'blocked' && u.allowed) return false;
      if (!q) return true;
      return (
        u.installId.toLowerCase().includes(q) ||
        u.note.toLowerCase().includes(q) ||
        u.activeKey.toLowerCase().includes(q) ||
        u.engineProvider.toLowerCase().includes(q) ||
        u.userAgent.toLowerCase().includes(q)
      );
    });
  }, [users, search, accessFilter]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-white/10 bg-[#141417]/85 p-4">
          <div className="text-xs font-medium text-[#A1A1AA]">Total Installs</div>
          <div className="mt-1 font-mono text-2xl font-bold text-white">{stats.total}</div>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#141417]/85 p-4">
          <div className="text-xs font-medium text-[#A1A1AA]">Allowed</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#81B64C]">{stats.allowed}</div>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#141417]/85 p-4">
          <div className="text-xs font-medium text-[#A1A1AA]">Blocked</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#F87171]">{stats.blocked}</div>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#141417]/85 p-4">
          <div className="text-xs font-medium text-[#A1A1AA]">Active (24h)</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#A5C7FF]">
            {stats.activeToday}
          </div>
        </div>
      </div>

      <section className="rounded-[20px] border border-white/10 bg-[#141417]/90 overflow-hidden backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div>
            <h2
              className="text-base font-bold text-white"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Extension User Profiles & Access Control
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              Every browser install checks in automatically. Turning access OFF immediately locks
              the extension UI, board overlays, auto-play, and all engine providers.
            </p>
          </div>
          <button
            type="button"
            onClick={loadUsers}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-[#E4E4E7] hover:bg-white/10"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-3">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#71717A]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search install ID, note, key, browser..."
              className="h-8 w-full rounded-lg border border-white/10 bg-white/5 pl-8 pr-3 text-xs text-white placeholder-[#71717A] focus:border-[#81B64C] focus:outline-none"
            />
          </div>

          <div className="inline-flex rounded-lg border border-white/10 bg-[#1C1C21] p-0.5 text-xs">
            {(['all', 'allowed', 'blocked'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setAccessFilter(tab)}
                className={`cursor-pointer rounded-md px-3 py-1 font-medium capitalize transition-colors ${
                  accessFilter === tab
                    ? 'bg-[#81B64C] text-[#121212] font-semibold'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="mx-5 mt-4 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#FECACA]">
            {error}
          </div>
        )}

        {loading ? (
          <div className="space-y-2 p-5">
            <div className="h-10 rounded-lg bg-white/5" />
            <div className="h-10 rounded-lg bg-white/5" />
            <div className="h-10 rounded-lg bg-white/5" />
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <Users className="h-7 w-7 text-[#71717A]" />
            <div className="text-sm font-semibold text-white">
              {users.length === 0 ? 'No extension installs recorded yet' : 'No users match filters'}
            </div>
            <p className="max-w-sm text-xs text-[#A1A1AA]">
              {users.length === 0
                ? 'Install profiles appear here automatically as soon as an extension opens Chess.com.'
                : 'Clear search or switch status tabs to see all recorded installs.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 bg-black/25 font-mono uppercase text-[11px] text-[#A1A1AA]">
                <tr>
                  <th className="px-4 py-2.5">Install ID</th>
                  <th className="px-4 py-2.5">User Note</th>
                  <th className="px-4 py-2.5">Key / Tier</th>
                  <th className="px-4 py-2.5">Engine / Client</th>
                  <th className="px-4 py-2.5 text-right">Moves</th>
                  <th className="px-4 py-2.5">Last Seen</th>
                  <th className="px-4 py-2.5 text-right">Access</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredUsers.map((user) => {
                  const isBusy = busyId === user.installId;
                  const isEditing = editingNoteId === user.installId;
                  return (
                    <tr key={user.installId} className="hover:bg-white/[0.03]">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-white">
                            {user.installId.slice(0, 16)}
                            {user.installId.length > 16 ? '…' : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyInstallId(user.installId)}
                            title={user.installId}
                            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-white/10 bg-white/5 text-[#A1A1AA] hover:border-[#81B64C] hover:text-white"
                          >
                            {copiedId === user.installId ? (
                              <Check className="h-3 w-3 text-[#81B64C]" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </td>

                      <td className="px-4 py-2.5">
                        {isEditing ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              maxLength={200}
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              placeholder="Add note..."
                              className="h-7 w-36 rounded border border-white/15 bg-black/40 px-2 text-xs text-white focus:border-[#81B64C] focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleSaveNote(user)}
                              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded bg-[#81B64C] text-[#121212]"
                              title="Save note"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNoteId(null);
                                setNoteDraft('');
                              }}
                              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-white/10 bg-white/5 text-[#A1A1AA]"
                              title="Cancel"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 max-w-[180px]">
                            <span className="truncate text-[#E4E4E7]">
                              {user.note || <span className="text-[#71717A]">—</span>}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNoteId(user.installId);
                                setNoteDraft(user.note || '');
                              }}
                              title="Edit note"
                              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded border border-white/10 bg-white/5 text-[#A1A1AA] hover:text-white"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-2.5">
                        <div className="font-mono text-xs text-white">
                          {user.activeKey || <span className="text-[#71717A]">FREE</span>}
                        </div>
                        <div className="text-[11px] uppercase text-[#A1A1AA]">
                          {user.tier}
                          {user.tier === 'temporary' && user.movesRemain >= 0
                            ? ` · ${user.movesRemain} left`
                            : ''}
                        </div>
                      </td>

                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[#E4E4E7]">
                          {user.engineProvider || 'hosted'} · v{user.extensionVersion || '2.1.0'}
                        </div>
                        <div className="text-[11px] text-[#A1A1AA]">
                          {summarizeBrowser(user.userAgent)}
                        </div>
                      </td>

                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-white">
                        {user.moveCount ?? 0}
                      </td>

                      <td className="px-4 py-2.5 font-mono text-[#A1A1AA] whitespace-nowrap">
                        {formatShortDate(user.lastSeenAt)}
                      </td>

                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleAccess(user)}
                            className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-[11px] font-bold transition-colors disabled:opacity-50 ${
                              user.allowed
                                ? 'border-[#81B64C]/45 bg-[#81B64C]/15 text-[#A3D160] hover:bg-[#81B64C]/25'
                                : 'border-[#F87171]/45 bg-[#F87171]/15 text-[#FCA5A5] hover:bg-[#F87171]/25'
                            }`}
                          >
                            {user.allowed ? (
                              <>
                                <ShieldCheck className="h-3.5 w-3.5" />
                                <span>ON · Allowed</span>
                              </>
                            ) : (
                              <>
                                <ShieldAlert className="h-3.5 w-3.5" />
                                <span>OFF · Blocked</span>
                              </>
                            )}
                          </button>

                          {pendingDelete === user.installId ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteUser(user.installId)}
                              className="inline-flex h-7 cursor-pointer items-center rounded bg-[#DC2626] px-2 text-[11px] font-semibold text-white hover:bg-[#B91C1C]"
                            >
                              Confirm
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setPendingDelete(user.installId)}
                              title="Remove profile record"
                              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-white/10 bg-white/5 text-[#A1A1AA] hover:border-[#F87171] hover:text-[#F87171]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
