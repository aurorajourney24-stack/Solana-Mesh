# SOL-MESH Firestore Security Specification

## Data Invariants
1. Default-deny catch-all at `/databases/{database}/documents/{document=**}`.
2. Only verified operator admin (`aurora.journey24@gmail.com` with `email_verified == true` or UID present in `/admins/{uid}`) may read, list, create, update, or delete operator-synced records (`solmesh_tenants`, `solmesh_router_config`, `solmesh_assets`, `solmesh_overrides`, `admins`).
3. Every `create` verifies exact required + allowed keys (`keys().hasAll` + `keys().hasOnly`), `ownerUid == request.auth.uid`, strict types, string `.size()` bounds, enum allowlists, and `createdAt == request.time`.
4. Every `update` wraps `isValid[Entity](incoming())`, uses `affectedKeys().hasOnly(...)` action allowlists, preserves immutable `ownerUid` and `createdAt`, and enforces `updatedAt == request.time`.
5. Zero raw secrets, RPC URLs, API keys, webhook signing secrets, or private keys are ever stored in Firestore.

## Dirty Dozen Adversarial Payloads (all MUST return PERMISSION_DENIED)
1. Unauthenticated read of `/solmesh_tenants/ten_1`.
2. Signed-in non-admin user read of `/solmesh_tenants/ten_1`.
3. Spoofed email (`email: 'aurora.journey24@gmail.com'`, `email_verified: false`) attempting write to `/solmesh_router_config/default`.
4. Non-admin self-registration write to `/admins/attackerUid`.
5. Admin creating tenant with ghost shadow field (`isSuperAdmin: true`).
6. Admin creating tenant with forged `ownerUid` (`'other-uid'`).
7. Admin creating tenant with junk 200-char document ID (`'a'.repeat(200)`).
8. Admin creating tenant with client-forged `createdAt` timestamp instead of `request.time`.
9. Admin updating tenant with immutable `createdAt` changed.
10. Admin updating router config with invalid policy enum (`'HACK_POLICY'`).
11. Admin updating asset override with oversized `note` (>500 chars).
12. Unauthenticated `list` query on `/solmesh_assets`.
