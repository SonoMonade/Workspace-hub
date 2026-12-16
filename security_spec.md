# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Bootstrapped Super Admin & RBAC Isolation**: Only `glr.angelini@gmail.com` (with `email_verified == true`) or explicitly registered admins in `/admins/{uid}` may create, edit, suspend, or list all `/workspaces/{workspaceId}` records. Regular users cannot self-register as admins.
2. **Strict PII & Multi-Tenant Isolation**: Each `/workspaces/{workspaceId}` contains `clientEmail`. A non-admin user can `get` or `list` ONLY workspaces where `resource.data.clientEmail == request.auth.token.email.lower()` and `request.auth.token.email_verified == true`.
3. **Master Gate Synchronous Revocation**: Every operation on `/workspaces/{workspaceId}/boardItems/{itemId}` fetches the parent `/workspaces/{workspaceId}` document. If the parent workspace does not exist or its `status` is `'suspended'` or `'archived'`, client access to all board items is instantaneously revoked.
4. **Validation Blueprints & Temporal Integrity**: Every `create` and `update` validates exact field keys (`hasAll` / `hasOnly`), string `.size()` boundaries, regex patterns, bounded allowlisted arrays, immutable `createdAt`/`ownerUid`/`createdByUid`/`workspaceId`, and server timestamp equality (`request.time`).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unverified Admin Email Spoof**: Signed-in user with `email: "glr.angelini@gmail.com"`, `email_verified: false` attempts to list `/workspaces`. -> **PERMISSION_DENIED**.
2. **Self-Assigned Admin Escalation**: Regular verified user attempts to create `/admins/{theirUid}`. -> **PERMISSION_DENIED**.
3. **Cross-Tenant PII Read**: Client A (`a@example.com`) attempts `get` on Client B's `/workspaces/ws_client_b`. -> **PERMISSION_DENIED**.
4. **Unscoped Workspace List Scraping**: Client A runs `collection('workspaces')` without filtering by `clientEmail == 'a@example.com'`. -> **PERMISSION_DENIED**.
5. **Shadow Field Injection on Workspace Create**: Admin attempts to create a workspace with an extra ghost key `isSuperTenant: true`. -> **PERMISSION_DENIED**.
6. **Unbounded/Unauthorized Module Injection**: Admin attempts to create a workspace with `enabledModules: ['evil_module']` or 20 entries. -> **PERMISSION_DENIED**.
7. **ID Poisoning Attack**: User attempts to create `/workspaces/ws_a/boardItems/invalid$id!with*spaces` or a 200-char ID. -> **PERMISSION_DENIED**.
8. **Suspended Workspace Board Write**: Client whose workspace was set to `status: 'suspended'` tries to create or update a `boardItem`. -> **PERMISSION_DENIED**.
9. **Client Timestamp Forgery**: Client tries to create a `boardItem` with backdated `createdAt` instead of `request.time`. -> **PERMISSION_DENIED**.
10. **Identity Spoofing on Board Item Create**: Client tries to set `createdByUid: 'someone_else_uid'`. -> **PERMISSION_DENIED**.
11. **Value Poisoning on Board Item Update**: Client updates `title` with a 5000-character string or invalid `status: 'hacked'`. -> **PERMISSION_DENIED**.
12. **Immutable Field Tampering on Update**: Client updates a `boardItem` attempting to alter `workspaceId`, `createdByUid`, or `createdAt`. -> **PERMISSION_DENIED**.
