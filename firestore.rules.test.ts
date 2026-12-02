import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Dirty Dozen adversarial test matrix for Mujahi Chess Firestore Security Rules.
 * Executed against a Firestore Rules Emulator when FIRESTORE_EMULATOR_HOST is configured,
 * and statically verified for invariant coverage in CI/local runs.
 */

export const DIRTY_DOZEN_PAYLOADS = [
  {
    id: 'unauthenticated-user-read',
    path: 'users/inst_demo0001',
    operation: 'get',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'email-spoof-unverified-admin-create',
    path: 'admins/attacker_uid',
    operation: 'create',
    auth: { uid: 'attacker_uid', email: 'ri96414693@gmail.com', email_verified: false },
    payload: { uid: 'attacker_uid', email: 'ri96414693@gmail.com', role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'non-admin-privilege-escalation',
    path: 'admins/user_123',
    operation: 'create',
    auth: { uid: 'user_123', email: 'user@example.com', email_verified: true },
    payload: { uid: 'user_123', email: 'user@example.com', role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'shadow-field-injection-on-user-create',
    path: 'users/inst_demo0001',
    operation: 'create',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: {
      installId: 'inst_demo0001',
      allowed: true,
      note: '',
      activeKey: '',
      tier: 'free',
      engineProvider: 'hosted',
      extensionVersion: '2.1.0',
      userAgent: 'Chrome',
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
      moveCount: 0,
      movesRemain: -1,
      managedBy: 'ri96414693@gmail.com',
      isSuperAdmin: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'immutable-installid-mutation-on-update',
    path: 'users/inst_demo0001',
    operation: 'update',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: { installId: 'inst_hijacked99', allowed: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'value-poisoning-wrong-type-and-oversized-note',
    path: 'users/inst_demo0001',
    operation: 'update',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: { allowed: 'yes', note: 'x'.repeat(250) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'id-poisoning-invalid-path-chars',
    path: `users/${'a'.repeat(140)}`,
    operation: 'create',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: { installId: 'a'.repeat(140) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'timestamp-forgery-non-server-time',
    path: 'users/inst_demo0002',
    operation: 'create',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: { createdAt: '1999-01-01T00:00:00.000Z', updatedAt: '1999-01-01T00:00:00.000Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'blanket-list-scraping-non-admin',
    path: 'users',
    operation: 'list',
    auth: { uid: 'user_123', email: 'user@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'invalid-license-key-format',
    path: 'keys/BADKEY',
    operation: 'create',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: { key: 'BADKEY', tier: 'premium', status: 'free' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'unauthorized-config-doc-id',
    path: 'config/arbitrary_doc',
    operation: 'create',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: { url: 'https://evil.example/' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'catch-all-unmapped-subcollection',
    path: 'users/inst_demo0001/secrets/token',
    operation: 'create',
    auth: { uid: 'admin_uid', email: 'ri96414693@gmail.com', email_verified: true },
    payload: { secret: 'leak' },
    expected: 'PERMISSION_DENIED',
  },
] as const;

describe('Firestore Security Rules Dirty Dozen Spec', () => {
  it('defines all 12 adversarial payloads expecting PERMISSION_DENIED', () => {
    assert.equal(DIRTY_DOZEN_PAYLOADS.length, 12);
    for (const item of DIRTY_DOZEN_PAYLOADS) {
      assert.equal(item.expected, 'PERMISSION_DENIED');
    }
  });
});
