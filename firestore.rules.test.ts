/**
 * Phase 0 TDD Specification Harness for Firestore Security Rules.
 * Verifies all 12 adversarial "Dirty Dozen" payloads against firestore.rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: { uid: string; email: string; email_verified: boolean };
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unverified Admin Email Spoof',
    actor: { uid: 'spoof_1', email: 'glr.angelini@gmail.com', email_verified: false },
    operation: 'list',
    path: '/workspaces',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Self-Assigned Admin Escalation',
    actor: { uid: 'user_a', email: 'client@example.com', email_verified: true },
    operation: 'create',
    path: '/admins/user_a',
    payload: { uid: 'user_a', email: 'client@example.com', displayName: 'Attacker', createdAt: 'SERVER_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Cross-Tenant PII Read',
    actor: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    operation: 'get',
    path: '/workspaces/ws_client_b',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Unscoped Workspace List Scraping',
    actor: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    operation: 'list',
    path: '/workspaces',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow Field Injection on Workspace Create',
    actor: { uid: 'admin_1', email: 'glr.angelini@gmail.com', email_verified: true },
    operation: 'create',
    path: '/workspaces/ws_shadow',
    payload: { clientName: 'Test', isSuperTenant: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Unauthorized Module Injection',
    actor: { uid: 'admin_1', email: 'glr.angelini@gmail.com', email_verified: true },
    operation: 'create',
    path: '/workspaces/ws_bad_mod',
    payload: { enabledModules: ['evil_module'] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'ID Poisoning Attack',
    actor: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    operation: 'create',
    path: '/workspaces/ws_a/boardItems/invalid$id!with*spaces',
    payload: { title: 'Poison ID' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Suspended Workspace Board Write',
    actor: { uid: 'user_suspended', email: 'suspended@example.com', email_verified: true },
    operation: 'create',
    path: '/workspaces/ws_suspended/boardItems/item_1',
    payload: { title: 'Should fail because parent is suspended' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Client Timestamp Forgery',
    actor: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    operation: 'create',
    path: '/workspaces/ws_a/boardItems/item_fake_time',
    payload: { createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Identity Spoofing on Board Item Create',
    actor: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    operation: 'create',
    path: '/workspaces/ws_a/boardItems/item_spoof_uid',
    payload: { createdByUid: 'victim_uid' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value Poisoning on Board Item Update',
    actor: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    operation: 'update',
    path: '/workspaces/ws_a/boardItems/item_1',
    payload: { status: 'hacked', title: 'x'.repeat(5000) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Immutable Field Tampering on Update',
    actor: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    operation: 'update',
    path: '/workspaces/ws_a/boardItems/item_1',
    payload: { workspaceId: 'ws_other', createdByUid: 'other_uid' },
    expected: 'PERMISSION_DENIED',
  },
];
