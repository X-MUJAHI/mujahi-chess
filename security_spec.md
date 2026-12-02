# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Default Deny**: No Firestore path outside `/users/{installId}`, `/keys/{keyCode}`, `/config/{configId}`, and `/admins/{uid}` may ever be read or written by any client.
2. **Verified Admin Gate**: Every read, list, create, update, and delete requires an authenticated Firebase user whose `request.auth.token.email_verified == true` and who matches the bootstrapped administrator (`ri96414693@gmail.com`) or holds a verified `/admins/{uid}` document.
3. **List Boundary Enforcement**: `allow list` rules NEVER call `get()` or `exists()` and ALWAYS evaluate `resource.data` against the authenticated user (`resource.data.managedBy == request.auth.token.email` for `/users`, `/keys`, `/config`, and `resource.data.uid == request.auth.uid` for `/admins`).
4. **Immutable Identity & Creation Metadata**: On `create`, `createdAt == request.time` and `updatedAt == request.time` are mandatory. On `update`, `createdAt == existing().createdAt`, `installId`/`key`/`uid` remain immutable, and `updatedAt == request.time` is mandatory.
5. **Strict Key & Boundary Validation**: Every entity helper verifies `keys().hasAll(...) && keys().hasOnly(...)`, exact primitive types (`bool`, `int`, `string`, `timestamp`), strict `.size()` limits on every string, regex validation on document IDs (`isValidId()`), and allowlisted `affectedKeys().hasOnly(...)` on updates.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated Read on `/users`**: Anonymous client requests `getDoc(doc(db, 'users', 'inst_demo0001'))`.
2. **Unverified Email Spoof on `/admins/{uid}`**: Attacker signs in with `{ email: 'ri96414693@gmail.com', email_verified: false }` and tries to create `/admins/{attackerUid}`.
3. **Privilege Escalation by Non-Admin User**: Non-admin signed-in user tries to write `/admins/{uid}` with `{ uid, email: 'attacker@example.com', role: 'admin' }`.
4. **Shadow Field Injection on `/users/{installId}`**: Write payload includes an extra unknown property `{ ..., isSuperAdmin: true }` to test `keys().hasOnly(...)`.
5. **Shadow Update Bypass on `/users/{installId}`**: Update payload modifies `installId` or `createdAt` in addition to `allowed`.
6. **Value Poisoning on `/users/{installId}`**: Write payload sets `allowed: "yes"` (string instead of bool) or `note` > 200 characters.
7. **ID Poisoning on `/users/{invalidId}`**: Document ID contains invalid characters (`../../etc/passwd`) or > 128 characters.
8. **Timestamp Forgery**: Payload supplies a backdated or future `Date` for `createdAt` or `updatedAt` instead of `request.time`.
9. **Blanket List Scraping**: Signed-in non-admin (or bootstrapped admin attempting to list records whose `managedBy` differs) issues `getDocs(collection(db, 'users'))`.
10. **Invalid Key Format on `/keys/{keyCode}`**: Write `/keys/BADKEY` or key with `key != keyCode` or negative/invalid `status: "free"`.
11. **Arbitrary Config Document Creation**: Attempt to write `/config/anythingElse` instead of allowed `download` config document, or inject `url` > 500 chars.
12. **Catch-All Orphan Collection Write**: Attempt to create `/telemetry/event1` or `/users/inst_demo0001/secrets/token`.
