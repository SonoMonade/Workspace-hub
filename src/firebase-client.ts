import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
  type FirestoreSettings,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const SUPER_ADMIN_EMAIL = 'glr.angelini@gmail.com';

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/documents',
];

export const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);

function initDb(): Firestore {
  try {
    // Force classic XHR long-polling (disabling Fetch streaming) so proxies,
    // mobile carriers, Safari, and iframes never buffer WebChannel indefinitely.
    const settings = {
      experimentalForceLongPolling: true,
      useFetchStreams: false,
    } as FirestoreSettings;
    return initializeFirestore(app, settings, firebaseConfig.firestoreDatabaseId);
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = initDb();

export function formatFirebaseAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Finestra di accesso chiusa prima del completamento. Riprova.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Il browser ha bloccato il popup di accesso Google. Consenti i popup per questo sito e riprova.';
  }
  if (code === 'auth/unauthorized-domain') {
    return `Dominio non autorizzato in Firebase Authentication (${window.location.hostname}). Aggiungi questo dominio tra i domini autorizzati nella console Firebase.`;
  }
  if (code === 'auth/network-request-failed') {
    return 'Errore di rete durante l’accesso Google. Verifica la connessione e riprova.';
  }
  return err instanceof Error ? err.message : 'Accesso Google non riuscito. Riprova.';
}

// Startup connection check (mandatory per Firebase skill)
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// In-memory Google Workspace OAuth access token cache ONLY (never persisted to storage)
let inMemoryWorkspaceToken: string | null = null;

export function getWorkspaceAccessToken(): string | null {
  return inMemoryWorkspaceToken;
}

export function clearWorkspaceAccessToken(): void {
  inMemoryWorkspaceToken = null;
}

export function isSuperAdminEmail(email?: string | null): boolean {
  return Boolean(email && email.trim().toLowerCase() === SUPER_ADMIN_EMAIL);
}

export async function signInWithGoogle(withWorkspaceScopes = true): Promise<{ user: User; accessToken: string | null }> {
  const provider = new GoogleAuthProvider();
  if (withWorkspaceScopes) {
    WORKSPACE_SCOPES.forEach((s) => provider.addScope(s));
  }
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, provider);
  const cred = GoogleAuthProvider.credentialFromResult(result);
  if (cred?.accessToken) {
    inMemoryWorkspaceToken = cred.accessToken;
  }
  return { user: result.user, accessToken: inMemoryWorkspaceToken };
}

export async function signOutAccount(): Promise<void> {
  inMemoryWorkspaceToken = null;
  await signOut(auth);
}

export async function workspaceApiFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!inMemoryWorkspaceToken) {
    throw new Error('TOKEN_MISSING');
  }
  const headers = new Headers(init?.headers || {});
  headers.set('Authorization', `Bearer ${inMemoryWorkspaceToken}`);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    inMemoryWorkspaceToken = null;
    throw new Error('TOKEN_EXPIRED');
  }
  return res;
}

// --- Catalog Metadata synchronized with firestore.rules ---
export interface HubModuleDef {
  id: string;
  label: string;
  category: string;
  url: string;
  shortDesc: string;
}

export const HUB_MODULES: HubModuleDef[] = [
  { id: 'lavagna', label: 'Lavagna Operativa Giornaliera', category: 'Operatività', url: './lavagna.html', shortDesc: 'Task, eventi, promemoria e strumenti Google del giorno' },
  { id: 'calendario', label: 'Calendario Impegni & Life Hub', category: 'Operatività', url: './calendario.html', shortDesc: 'Agenda mensile, Google Calendar, Tasks e Drive' },
  { id: 'finanza', label: 'Finanza Personale & Utenze', category: 'Operatività', url: './finanza.html', shortDesc: 'Spese rapide, grafici mensili, bollette e budget' },
  { id: 'preventivi', label: 'Attività & Preventivi', category: 'Operatività', url: './preventivi.html', shortDesc: 'Calcolatore tariffe, consegne e preventivi' },
  { id: 'prompt-builder', label: 'Prompt & XML Builder', category: 'AI & Flow', url: './prompt-builder.html', shortDesc: 'Prompt strutturati XML e archivio Skill' },
  { id: 'botanica', label: 'Archivio Botanico', category: 'Archivi', url: './botanica.html', shortDesc: 'Schede colturali ed etichette piante' },
  { id: 'note-viaggio', label: 'Note di Viaggio & Foto', category: 'Archivi', url: './note-viaggio.html', shortDesc: 'Itinerari, luce e checklist fotografica' },
  { id: 'knowledge-base', label: 'Knowledge Base & Guide', category: 'Archivi', url: './knowledge-base.html', shortDesc: 'Dispense, link utili e manuali rapidi' },
  { id: 'tipografia', label: 'Strumento Tipografico', category: 'Archivi', url: './tipografia.html', shortDesc: 'Scale in pt, margini e impaginazione' },
  { id: 'accessibilita', label: 'Accessibilità & DSA', category: 'Didattica', url: './accessibilita.html', shortDesc: 'Testi semplificati, Easy-to-Read e CAA' },
];

export const GOOGLE_INTEGRATIONS = [
  { id: 'calendar', label: 'Google Calendar' },
  { id: 'tasks', label: 'Google Tasks' },
  { id: 'drive', label: 'Google Drive' },
  { id: 'gmail', label: 'Gmail' },
  { id: 'sheets', label: 'Google Sheets' },
  { id: 'docs', label: 'Google Docs' },
] as const;

export type WorkspaceStatus = 'active' | 'suspended' | 'archived';

export interface ClientWorkspaceDoc {
  id: string;
  clientName: string;
  clientEmail: string;
  workspaceTitle: string;
  welcomeMessage: string;
  brandPrimaryColor: string;
  brandSecondaryColor: string;
  enabledModules: string[];
  googleIntegrations: string[];
  status: WorkspaceStatus;
  adminNotes: string;
  ownerUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export type BoardItemKind = 'task' | 'event' | 'reminder';
export type BoardItemStatus = 'todo' | 'doing' | 'done';
export type BoardItemPriority = 'low' | 'medium' | 'high';

export interface BoardItemDoc {
  id: string;
  workspaceId: string;
  kind: BoardItemKind;
  title: string;
  notes: string;
  dateIso: string;
  startTime: string;
  endTime: string;
  status: BoardItemStatus;
  priority: BoardItemPriority;
  area: string;
  sourceRef: string;
  createdByUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export type RegistrationPreset = 'essential' | 'business' | 'full';
export type RegistrationStatus = 'pending' | 'approved' | 'rejected';

export interface RegistrationRequestDoc {
  uid: string;
  fullName: string;
  email: string;
  organization: string;
  requestedPreset: RegistrationPreset;
  notes: string;
  status: RegistrationStatus;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export function generateSafeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'id';
  const rand = Math.random().toString(36).slice(2, 10);
  return `${cleanPrefix}_${Date.now()}_${rand}`;
}

export function normalizeHexColor(val: string, fallback: string): string {
  const trimmed = (val || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback;
}

export function sanitizeTime(val: string): string {
  const trimmed = (val || '').trim();
  return /^[0-2][0-9]:[0-5][0-9]$/.test(trimmed) ? trimmed : '';
}

export function toIsoDate(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysIso(iso: string, delta: number): string {
  const base = new Date(`${iso}T12:00:00`);
  base.setDate(base.getDate() + delta);
  return toIsoDate(base);
}

export function formatItalianDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function applyWorkspaceBranding(ws: Pick<ClientWorkspaceDoc, 'brandPrimaryColor' | 'brandSecondaryColor'> | null) {
  if (!ws) return;
  const root = document.documentElement;
  if (/^#[0-9a-fA-F]{6}$/.test(ws.brandPrimaryColor)) {
    root.style.setProperty('--color-primary', ws.brandPrimaryColor);
  }
  if (/^#[0-9a-fA-F]{6}$/.test(ws.brandSecondaryColor)) {
    root.style.setProperty('--color-secondary', ws.brandSecondaryColor);
  }
}

// --- Google Workspace Real API Helpers (Gmail, Sheets, Docs, Calendar, Tasks) ---

function encodeBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sendGmailEmail(to: string, subject: string, bodyText: string): Promise<void> {
  const encodedSubject = `=?UTF-8?B?${btoa(unescape(encodeURIComponent(subject)))}?=`;
  const mime = [
    `To: ${to}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    bodyText,
  ].join('\r\n');

  const res = await workspaceApiFetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    body: JSON.stringify({ raw: encodeBase64UrlUtf8(mime) }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Invio Gmail non riuscito (${res.status})`);
  }
}

export interface GmailSummaryItem {
  id: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
}

export async function fetchRecentGmailSummaries(maxResults = 6): Promise<GmailSummaryItem[]> {
  const listRes = await workspaceApiFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}&q=in:inbox`
  );
  if (!listRes.ok) {
    const err = await listRes.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Errore lettura Gmail (${listRes.status})`);
  }
  const listData = await listRes.json();
  const ids: string[] = Array.isArray(listData.messages)
    ? listData.messages.map((m: { id: string }) => m.id).slice(0, maxResults)
    : [];
  if (ids.length === 0) return [];

  const details = await Promise.all(
    ids.map(async (id) => {
      const r = await workspaceApiFetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`
      );
      if (!r.ok) return null;
      const d = await r.json();
      const headers: { name: string; value: string }[] = d?.payload?.headers || [];
      const getH = (n: string) => headers.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value || '';
      return {
        id,
        subject: getH('Subject') || '(Senza oggetto)',
        from: getH('From').replace(/<[^>]+>/g, '').trim() || 'Mittente',
        date: getH('Date'),
        snippet: d.snippet || '',
      } as GmailSummaryItem;
    })
  );
  return details.filter((x): x is GmailSummaryItem => x !== null);
}

export async function createGoogleSheetReport(
  spreadsheetTitle: string,
  tabTitle: string,
  rows: string[][]
): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
  const createRes = await workspaceApiFetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    body: JSON.stringify({
      properties: { title: spreadsheetTitle },
      sheets: [{ properties: { title: tabTitle } }],
    }),
  });
  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Creazione Google Sheet non riuscita (${createRes.status})`);
  }
  const created = await createRes.json();
  const spreadsheetId: string = created.spreadsheetId;
  const actualTabTitle: string = created.sheets?.[0]?.properties?.title || tabTitle;

  const range = `'${actualTabTitle.replace(/'/g, "''")}'!A1`;
  const updateRes = await workspaceApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: rows }),
    }
  );
  if (!updateRes.ok) {
    const err = await updateRes.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Scrittura dati nel Google Sheet non riuscita (${updateRes.status})`);
  }

  return {
    spreadsheetId,
    spreadsheetUrl: created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
  };
}

export async function createGoogleDocBrief(
  docTitle: string,
  contentText: string
): Promise<{ documentId: string; documentUrl: string }> {
  const createRes = await workspaceApiFetch('https://docs.googleapis.com/v1/documents', {
    method: 'POST',
    body: JSON.stringify({ title: docTitle }),
  });
  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Creazione Google Docs non riuscita (${createRes.status})`);
  }
  const created = await createRes.json();
  const documentId: string = created.documentId;

  const batchRes = await workspaceApiFetch(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            insertText: {
              location: { index: 1 },
              text: contentText,
            },
          },
        ],
      }),
    }
  );
  if (!batchRes.ok) {
    const err = await batchRes.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Scrittura documento Google Docs non riuscita (${batchRes.status})`);
  }

  return {
    documentId,
    documentUrl: `https://docs.google.com/document/d/${documentId}/edit`,
  };
}
