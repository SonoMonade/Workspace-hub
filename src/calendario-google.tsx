import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/drive.readonly',
];

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

// In-memory access token cache ONLY (never stored in localStorage/sessionStorage)
let inMemoryAccessToken: string | null = null;

interface LocalCalendarItem {
  id: number | string;
  type: 'event' | 'task';
  title: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  context?: string;
  notes?: string;
  done?: boolean;
  extRef?: string;
}

interface WorkspaceCalendarBridge {
  getSelectedDateIso: () => string;
  getLocalItems: () => LocalCalendarItem[];
  importItemToLocal: (item: {
    extRef: string;
    type: 'event' | 'task';
    title: string;
    date: string;
    startTime?: string;
    endTime?: string;
    notes?: string;
    context?: string;
  }) => boolean;
  openLocalDrawerWithDriveFile: (fileName: string, webViewLink: string) => void;
  attachDriveToLocalItem: (itemId: string | number, fileName: string, webViewLink: string) => boolean;
  showToast: (msg: string) => void;
}

declare global {
  interface Window {
    WorkspaceCalendarBridge?: WorkspaceCalendarBridge;
  }
}

interface GoogleCalendarEvent {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

interface GoogleTaskList {
  id: string;
  title: string;
}

interface GoogleTaskItem {
  id: string;
  title?: string;
  notes?: string;
  due?: string;
  status?: 'needsAction' | 'completed';
  completed?: string;
}

interface GoogleDriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  webViewLink?: string;
  size?: string;
}

interface ConfirmActionState {
  title: string;
  description: string;
  details: string[];
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
}

type ActiveTab = 'calendar' | 'tasks' | 'drive';

function toTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysToIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatReadableDate(isoStr: string): string {
  if (!isoStr) return '';
  const d = new Date(`${isoStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
}

function formatEventTime(ev: GoogleCalendarEvent): { dateIso: string; timeLabel: string; startTime: string; endTime: string } {
  if (ev.start?.dateTime) {
    const startDate = new Date(ev.start.dateTime);
    const endDate = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
    const dateIso = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-${String(startDate.getDate()).padStart(2, '0')}`;
    const startTime = `${String(startDate.getHours()).padStart(2, '0')}:${String(startDate.getMinutes()).padStart(2, '0')}`;
    const endTime = endDate
      ? `${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}`
      : '';
    return {
      dateIso,
      timeLabel: endTime ? `${startTime} – ${endTime}` : startTime,
      startTime,
      endTime,
    };
  }
  const dateIso = ev.start?.date || toTodayIso();
  return {
    dateIso,
    timeLabel: 'Tutto il giorno',
    startTime: '',
    endTime: '',
  };
}

function formatDriveMimeLabel(mimeType: string): string {
  if (mimeType === 'application/vnd.google-apps.folder') return 'Cartella';
  if (mimeType === 'application/vnd.google-apps.document') return 'Google Docs';
  if (mimeType === 'application/vnd.google-apps.spreadsheet') return 'Google Sheets';
  if (mimeType === 'application/vnd.google-apps.presentation') return 'Google Slides';
  if (mimeType === 'application/pdf') return 'PDF';
  if (mimeType.startsWith('image/')) return 'Immagine';
  return 'File Drive';
}

function formatModifiedDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
}

function escapeDriveQueryString(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const GoogleLogoSvg = () => (
  <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block', width: 18, height: 18 }}>
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    <path fill="none" d="M0 0h48v48H0z" />
  </svg>
);

const IconCalendar = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

const IconTasks = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 11l3 3L22 4" />
    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
  </svg>
);

const IconDrive = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
  </svg>
);

const IconExternal = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    <polyline points="15 3 21 3 21 9" />
    <line x1="10" y1="14" x2="21" y2="3" />
  </svg>
);

const IconRefresh = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="23 4 23 10 17 10" />
    <polyline points="1 20 1 14 7 14" />
    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
  </svg>
);

const IconFile = ({ mimeType }: { mimeType: string }) => {
  if (mimeType === 'application/vnd.google-apps.folder') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
    </svg>
  );
};

function GoogleSignInButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="gsi-material-button"
      onClick={onClick}
      disabled={disabled}
    >
      <div className="gsi-material-button-state" />
      <div className="gsi-material-button-content-wrapper">
        <div className="gsi-material-button-icon">
          <GoogleLogoSvg />
        </div>
        <span className="gsi-material-button-contents">{label}</span>
      </div>
    </button>
  );
}

function GoogleWorkspaceHub() {
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [authReady, setAuthReady] = useState(false);
  const [hasToken, setHasToken] = useState<boolean>(Boolean(inMemoryAccessToken));
  const [authLoading, setAuthLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('calendar');
  const [selectedDateIso, setSelectedDateIso] = useState<string>(
    () => window.WorkspaceCalendarBridge?.getSelectedDateIso() || toTodayIso()
  );
  const [localItems, setLocalItems] = useState<LocalCalendarItem[]>(
    () => window.WorkspaceCalendarBridge?.getLocalItems() || []
  );

  // Calendar state
  const [calRangeMode, setCalRangeMode] = useState<'day' | 'upcoming'>('upcoming');
  const [events, setEvents] = useState<GoogleCalendarEvent[]>([]);
  const [calLoading, setCalLoading] = useState(false);
  const [showNewEventForm, setShowNewEventForm] = useState(false);
  const [newEvTitle, setNewEvTitle] = useState('');
  const [newEvDate, setNewEvDate] = useState(selectedDateIso);
  const [newEvStart, setNewEvStart] = useState('10:00');
  const [newEvEnd, setNewEvEnd] = useState('11:00');
  const [newEvNotes, setNewEvNotes] = useState('');

  // Tasks state
  const [taskLists, setTaskLists] = useState<GoogleTaskList[]>([]);
  const [selectedTaskListId, setSelectedTaskListId] = useState<string>('');
  const [tasks, setTasks] = useState<GoogleTaskItem[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [showNewTaskForm, setShowNewTaskForm] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDue, setNewTaskDue] = useState(selectedDateIso);
  const [newTaskNotes, setNewTaskNotes] = useState('');

  // Drive state
  const [driveFiles, setDriveFiles] = useState<GoogleDriveFile[]>([]);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveQuery, setDriveQuery] = useState('');
  const [driveAttachMenuFileId, setDriveAttachMenuFileId] = useState<string | null>(null);

  // Confirmation modal state
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const toast = useCallback((msg: string) => {
    if (window.WorkspaceCalendarBridge?.showToast) {
      window.WorkspaceCalendarBridge.showToast(msg);
    }
  }, []);

  // Sync with calendario.html selected date and local items
  useEffect(() => {
    const handleBridgeEvent = (e: Event) => {
      const custom = e as CustomEvent<{ selectedDateIso?: string; items?: LocalCalendarItem[] }>;
      if (custom.detail?.selectedDateIso) {
        setSelectedDateIso(custom.detail.selectedDateIso);
      }
      if (Array.isArray(custom.detail?.items)) {
        setLocalItems(custom.detail.items);
      }
    };
    window.addEventListener('wshub:calendar-state-changed', handleBridgeEvent);
    return () => window.removeEventListener('wshub:calendar-state-changed', handleBridgeEvent);
  }, []);

  useEffect(() => {
    setNewEvDate(selectedDateIso);
    setNewTaskDue(selectedDateIso);
  }, [selectedDateIso]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
      if (!u) {
        inMemoryAccessToken = null;
        setHasToken(false);
        setEvents([]);
        setTaskLists([]);
        setTasks([]);
        setDriveFiles([]);
      }
    });
    return () => unsub();
  }, []);

  const fetchWithAuth = useCallback(async (url: string, init?: RequestInit): Promise<Response> => {
    const token = inMemoryAccessToken;
    if (!token) {
      throw new Error('TOKEN_MISSING');
    }
    const headers = new Headers(init?.headers || {});
    headers.set('Authorization', `Bearer ${token}`);
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(url, { ...init, headers });
    if (res.status === 401) {
      inMemoryAccessToken = null;
      setHasToken(false);
      throw new Error('TOKEN_EXPIRED');
    }
    return res;
  }, []);

  const loadCalendarEvents = useCallback(async (dateIso: string, mode: 'day' | 'upcoming') => {
    if (!inMemoryAccessToken) return;
    setCalLoading(true);
    setErrorMsg(null);
    try {
      const startIso = `${dateIso}T00:00:00Z`;
      const endDate = mode === 'day' ? addDaysToIso(dateIso, 1) : addDaysToIso(dateIso, 14);
      const endIso = `${endDate}T23:59:59Z`;
      const params = new URLSearchParams({
        timeMin: startIso,
        timeMax: endIso,
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '40',
      });
      const res = await fetchWithAuth(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `Errore Google Calendar (${res.status})`);
      }
      const data = await res.json();
      setEvents(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore nel caricamento eventi';
      if (msg === 'TOKEN_EXPIRED' || msg === 'TOKEN_MISSING') {
        setErrorMsg('Sessione Google scaduta: rinnova l’accesso per continuare.');
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setCalLoading(false);
    }
  }, [fetchWithAuth]);

  const loadTasksForList = useCallback(async (listId: string) => {
    if (!inMemoryAccessToken || !listId) return;
    setTasksLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        showCompleted: 'true',
        showHidden: 'false',
        maxResults: '50',
      });
      const res = await fetchWithAuth(`https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `Errore Google Tasks (${res.status})`);
      }
      const data = await res.json();
      setTasks(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore nel caricamento attività';
      if (msg === 'TOKEN_EXPIRED' || msg === 'TOKEN_MISSING') {
        setErrorMsg('Sessione Google scaduta: rinnova l’accesso per continuare.');
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setTasksLoading(false);
    }
  }, [fetchWithAuth]);

  const loadTaskListsAndTasks = useCallback(async () => {
    if (!inMemoryAccessToken) return;
    setTasksLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchWithAuth('https://tasks.googleapis.com/tasks/v1/users/@me/lists');
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `Errore liste Google Tasks (${res.status})`);
      }
      const data = await res.json();
      const lists: GoogleTaskList[] = Array.isArray(data.items) ? data.items : [];
      setTaskLists(lists);
      const targetId = selectedTaskListId && lists.some((l) => l.id === selectedTaskListId)
        ? selectedTaskListId
        : (lists[0]?.id || '');
      setSelectedTaskListId(targetId);
      if (targetId) {
        await loadTasksForList(targetId);
      } else {
        setTasks([]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore caricamento Google Tasks';
      if (msg === 'TOKEN_EXPIRED' || msg === 'TOKEN_MISSING') {
        setErrorMsg('Sessione Google scaduta: rinnova l’accesso per continuare.');
      } else {
        setErrorMsg(msg);
      }
      setTasksLoading(false);
    }
  }, [fetchWithAuth, loadTasksForList, selectedTaskListId]);

  const loadDriveFiles = useCallback(async (searchQuery: string) => {
    if (!inMemoryAccessToken) return;
    setDriveLoading(true);
    setErrorMsg(null);
    try {
      const qParts = ['trashed = false'];
      const trimmed = searchQuery.trim();
      if (trimmed) {
        qParts.push(`name contains '${escapeDriveQueryString(trimmed)}'`);
      }
      const params = new URLSearchParams({
        pageSize: '20',
        orderBy: 'modifiedTime desc',
        fields: 'files(id,name,mimeType,modifiedTime,webViewLink,size)',
        q: qParts.join(' and '),
      });
      const res = await fetchWithAuth(`https://www.googleapis.com/drive/v3/files?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `Errore Google Drive (${res.status})`);
      }
      const data = await res.json();
      setDriveFiles(Array.isArray(data.files) ? data.files : []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore nel caricamento file Drive';
      if (msg === 'TOKEN_EXPIRED' || msg === 'TOKEN_MISSING') {
        setErrorMsg('Sessione Google scaduta: rinnova l’accesso per continuare.');
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setDriveLoading(false);
    }
  }, [fetchWithAuth]);

  const refreshAllWorkspaceData = useCallback(async () => {
    if (!inMemoryAccessToken) return;
    await Promise.all([
      loadCalendarEvents(selectedDateIso, calRangeMode),
      loadTaskListsAndTasks(),
      loadDriveFiles(driveQuery),
    ]);
  }, [calRangeMode, driveQuery, loadCalendarEvents, loadDriveFiles, loadTaskListsAndTasks, selectedDateIso]);

  // Reload calendar when selected date or range changes while connected
  const prevDateRef = useRef<string>(selectedDateIso);
  const prevRangeRef = useRef<'day' | 'upcoming'>(calRangeMode);
  useEffect(() => {
    if (!hasToken) return;
    if (prevDateRef.current !== selectedDateIso || prevRangeRef.current !== calRangeMode) {
      prevDateRef.current = selectedDateIso;
      prevRangeRef.current = calRangeMode;
      loadCalendarEvents(selectedDateIso, calRangeMode);
    }
  }, [calRangeMode, hasToken, loadCalendarEvents, selectedDateIso]);

  const handleGoogleSignIn = async () => {
    setAuthLoading(true);
    setErrorMsg(null);
    try {
      const provider = new GoogleAuthProvider();
      SCOPES.forEach((scope) => provider.addScope(scope));
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const token = credential?.accessToken || null;
      if (!token) {
        throw new Error('Accesso riuscito ma token Google non ricevuto. Riprova a concedere i permessi.');
      }
      inMemoryAccessToken = token;
      setHasToken(true);
      toast('Google Workspace collegato');
      await Promise.all([
        loadCalendarEvents(selectedDateIso, calRangeMode),
        loadTaskListsAndTasks(),
        loadDriveFiles(driveQuery),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Accesso con Google annullato o non riuscito';
      setErrorMsg(msg);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleGoogleSignOut = async () => {
    try {
      inMemoryAccessToken = null;
      setHasToken(false);
      await signOut(auth);
      setEvents([]);
      setTaskLists([]);
      setTasks([]);
      setDriveFiles([]);
      setErrorMsg(null);
      toast('Disconnesso da Google Workspace');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Errore durante la disconnessione');
    }
  };

  // --- MUTATING ACTIONS (ALL GATED BY EXPLICIT CONFIRMATION MODAL) ---

  const requestCreateGoogleEvent = (payload: {
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    notes: string;
    onSuccess?: () => void;
  }) => {
    const timeDesc = payload.startTime
      ? `${formatReadableDate(payload.date)} · ${payload.startTime} – ${payload.endTime || payload.startTime}`
      : `${formatReadableDate(payload.date)} (Tutto il giorno)`;

    setConfirmAction({
      title: 'Creare evento su Google Calendar?',
      description: 'Verrà creato un nuovo evento reale sul tuo Google Calendar principale.',
      details: [
        `Titolo: ${payload.title}`,
        `Quando: ${timeDesc}`,
        ...(payload.notes ? [`Note: ${payload.notes}`] : []),
      ],
      confirmLabel: 'Crea su Google Calendar',
      onConfirm: async () => {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Rome';
        const body: Record<string, unknown> = {
          summary: payload.title,
          description: payload.notes || undefined,
        };
        if (payload.startTime) {
          const endT = payload.endTime || payload.startTime;
          body.start = { dateTime: `${payload.date}T${payload.startTime}:00`, timeZone: tz };
          body.end = { dateTime: `${payload.date}T${endT}:00`, timeZone: tz };
        } else {
          body.start = { date: payload.date };
          body.end = { date: addDaysToIso(payload.date, 1) };
        }

        const res = await fetchWithAuth('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error?.message || `Impossibile creare l'evento (${res.status})`);
        }
        toast('Evento creato su Google Calendar');
        if (payload.onSuccess) payload.onSuccess();
        await loadCalendarEvents(selectedDateIso, calRangeMode);
      },
    });
  };

  const requestDeleteGoogleEvent = (ev: GoogleCalendarEvent) => {
    const info = formatEventTime(ev);
    setConfirmAction({
      title: 'Eliminare evento da Google Calendar?',
      description: 'Questa azione rimuoverà definitivamente l’evento dal tuo Google Calendar.',
      details: [
        `Evento: ${ev.summary || '(Senza titolo)'}`,
        `Data: ${formatReadableDate(info.dateIso)} · ${info.timeLabel}`,
      ],
      confirmLabel: 'Elimina evento',
      destructive: true,
      onConfirm: async () => {
        const res = await fetchWithAuth(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(ev.id)}`,
          { method: 'DELETE' }
        );
        if (!res.ok && res.status !== 204) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error?.message || `Impossibile eliminare l'evento (${res.status})`);
        }
        toast('Evento eliminato da Google Calendar');
        await loadCalendarEvents(selectedDateIso, calRangeMode);
      },
    });
  };

  const requestCreateGoogleTask = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTaskTitle.trim();
    if (!title || !selectedTaskListId) return;
    const activeList = taskLists.find((l) => l.id === selectedTaskListId);

    setConfirmAction({
      title: 'Creare attività su Google Tasks?',
      description: 'Verrà aggiunta una nuova attività nel tuo account Google Tasks.',
      details: [
        `Lista: ${activeList?.title || 'Predefinita'}`,
        `Titolo: ${title}`,
        ...(newTaskDue ? [`Scadenza: ${formatReadableDate(newTaskDue)}`] : []),
      ],
      confirmLabel: 'Crea attività',
      onConfirm: async () => {
        const body: Record<string, unknown> = {
          title,
          notes: newTaskNotes.trim() || undefined,
        };
        if (newTaskDue) {
          body.due = `${newTaskDue}T00:00:00.000Z`;
        }
        const res = await fetchWithAuth(
          `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(selectedTaskListId)}/tasks`,
          { method: 'POST', body: JSON.stringify(body) }
        );
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error?.message || `Impossibile creare l'attività (${res.status})`);
        }
        setNewTaskTitle('');
        setNewTaskNotes('');
        setShowNewTaskForm(false);
        toast('Attività creata su Google Tasks');
        await loadTasksForList(selectedTaskListId);
      },
    });
  };

  const requestToggleGoogleTask = (task: GoogleTaskItem) => {
    if (!selectedTaskListId) return;
    const isCompleted = task.status === 'completed';
    const nextStatus = isCompleted ? 'needsAction' : 'completed';

    setConfirmAction({
      title: isCompleted ? 'Riaprire attività su Google Tasks?' : 'Completare attività su Google Tasks?',
      description: isCompleted
        ? 'Lo stato dell’attività verrà riportato su "Da fare" in Google Tasks.'
        : 'L’attività verrà segnata come completata nel tuo Google Tasks.',
      details: [`Attività: ${task.title || '(Senza titolo)'}`],
      confirmLabel: isCompleted ? 'Segna da fare' : 'Segna completata',
      onConfirm: async () => {
        const res = await fetchWithAuth(
          `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(selectedTaskListId)}/tasks/${encodeURIComponent(task.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              id: task.id,
              status: nextStatus,
              completed: nextStatus === 'completed' ? new Date().toISOString() : null,
            }),
          }
        );
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error?.message || `Impossibile aggiornare l'attività (${res.status})`);
        }
        toast(nextStatus === 'completed' ? 'Attività completata su Google Tasks' : 'Attività riaperta su Google Tasks');
        await loadTasksForList(selectedTaskListId);
      },
    });
  };

  const requestDeleteGoogleTask = (task: GoogleTaskItem) => {
    if (!selectedTaskListId) return;
    setConfirmAction({
      title: 'Eliminare attività da Google Tasks?',
      description: 'Questa azione eliminerà definitivamente l’attività dal tuo elenco Google Tasks.',
      details: [`Attività: ${task.title || '(Senza titolo)'}`],
      confirmLabel: 'Elimina attività',
      destructive: true,
      onConfirm: async () => {
        const res = await fetchWithAuth(
          `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(selectedTaskListId)}/tasks/${encodeURIComponent(task.id)}`,
          { method: 'DELETE' }
        );
        if (!res.ok && res.status !== 204) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error?.message || `Impossibile eliminare l'attività (${res.status})`);
        }
        toast('Attività eliminata da Google Tasks');
        await loadTasksForList(selectedTaskListId);
      },
    });
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    setConfirmBusy(true);
    setErrorMsg(null);
    try {
      await confirmAction.onConfirm();
      setConfirmAction(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Operazione non riuscita';
      setErrorMsg(msg);
      setConfirmAction(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const localItemsForSelectedDay = useMemo(
    () => localItems.filter((it) => it.date === selectedDateIso && !it.done),
    [localItems, selectedDateIso]
  );

  const openTaskCount = useMemo(
    () => tasks.filter((t) => t.status !== 'completed').length,
    [tasks]
  );

  const handleAttachDriveToGoogleEvent = (file: GoogleDriveFile) => {
    const link = file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;
    setNewEvTitle((prev) => prev || file.name);
    setNewEvNotes((prev) => {
      const line = `Allegato Google Drive: ${file.name} (${link})`;
      return prev ? `${prev}\n${line}` : line;
    });
    setShowNewEventForm(true);
    setActiveTab('calendar');
    setDriveAttachMenuFileId(null);
    toast('File Drive pronto da allegare al nuovo evento');
  };

  const handleAttachDriveToNewLocalItem = (file: GoogleDriveFile) => {
    const link = file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;
    window.WorkspaceCalendarBridge?.openLocalDrawerWithDriveFile(file.name, link);
    setDriveAttachMenuFileId(null);
  };

  const handleAttachDriveToExistingLocal = (itemId: string | number, file: GoogleDriveFile) => {
    const link = file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;
    window.WorkspaceCalendarBridge?.attachDriveToLocalItem(itemId, file.name, link);
    setDriveAttachMenuFileId(null);
  };

  const handleImportEventToLocal = (ev: GoogleCalendarEvent) => {
    const info = formatEventTime(ev);
    const notesParts = [ev.location ? `Luogo: ${ev.location}` : '', ev.description || ''].filter(Boolean);
    const added = window.WorkspaceCalendarBridge?.importItemToLocal({
      extRef: `gcal_${ev.id}`,
      type: info.startTime ? 'event' : 'task',
      title: ev.summary || 'Evento Google Calendar',
      date: info.dateIso,
      startTime: info.startTime,
      endTime: info.endTime,
      notes: notesParts.join(' · '),
      context: 'Lavoro & Progetti',
    });
    if (added) {
      toast('Evento importato nell’agenda locale');
    } else {
      toast('Evento già presente nell’agenda locale');
    }
  };

  const handleImportTaskToLocal = (task: GoogleTaskItem) => {
    const dueIso = task.due ? task.due.slice(0, 10) : selectedDateIso;
    const added = window.WorkspaceCalendarBridge?.importItemToLocal({
      extRef: `gtask_${task.id}`,
      type: 'task',
      title: task.title || 'Attività Google Tasks',
      date: dueIso,
      notes: task.notes || '',
      context: 'Lavoro & Progetti',
    });
    if (added) {
      toast('Attività importata nell’agenda locale');
    } else {
      toast('Attività già presente nell’agenda locale');
    }
  };

  return (
    <div className="gw-panel" id="googleWorkspacePanel">
      {/* Header */}
      <div className="gw-header">
        <div className="gw-header-title-group">
          <div className="gw-brand-mark" aria-hidden="true">
            <GoogleLogoSvg />
          </div>
          <div>
            <h2 className="gw-title">Google Workspace</h2>
            <p className="gw-subtitle">
              {user && hasToken
                ? `Connesso come ${user.displayName || user.email}`
                : 'Collega Google Calendar, Google Tasks e Google Drive alla tua agenda.'}
            </p>
          </div>
        </div>

        {user && hasToken && (
          <div className="gw-header-actions">
            <button
              type="button"
              className="btn btn-mini"
              onClick={refreshAllWorkspaceData}
              disabled={calLoading || tasksLoading || driveLoading}
              title="Aggiorna Calendar, Tasks e Drive"
            >
              <IconRefresh />
              <span>Aggiorna</span>
            </button>
            <button type="button" className="btn btn-mini btn-ghost" onClick={handleGoogleSignOut}>
              Disconnetti
            </button>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="gw-error-banner" role="alert">
          <span>{errorMsg}</span>
          <button type="button" className="btn btn-mini btn-ghost" onClick={() => setErrorMsg(null)}>
            Chiudi
          </button>
        </div>
      )}

      {/* Signed-out or Token-expired Gate */}
      {!authReady ? (
        <div className="gw-empty-box">Verifica connessione Google Workspace...</div>
      ) : !user || !hasToken ? (
        <div className="gw-connect-card">
          <div className="gw-connect-grid">
            <div className="gw-connect-feature">
              <span className="cal-type-symbol is-secondary"><IconCalendar /></span>
              <div>
                <strong>Google Calendar</strong>
                <p>Visualizza, importa e crea eventi sincronizzati con la data scelta in agenda.</p>
              </div>
            </div>
            <div className="gw-connect-feature">
              <span className="cal-type-symbol is-secondary"><IconTasks /></span>
              <div>
                <strong>Google Tasks</strong>
                <p>Sfoglia le tue liste, completa o crea attività con conferma esplicita.</p>
              </div>
            </div>
            <div className="gw-connect-feature">
              <span className="cal-type-symbol is-primary"><IconDrive /></span>
              <div>
                <strong>Google Drive</strong>
                <p>Cerca i tuoi documenti recenti e allegali agli impegni del calendario.</p>
              </div>
            </div>
          </div>

          <div className="gw-connect-footer">
            <GoogleSignInButton
              label={user ? 'Rinnova accesso con Google' : 'Accedi con Google'}
              onClick={handleGoogleSignIn}
              disabled={authLoading}
            />
            {user && (
              <button type="button" className="btn btn-mini btn-ghost" onClick={handleGoogleSignOut}>
                Cambia account ({user.email})
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Connected Sub-Navigation */}
          <div className="gw-tabs" role="tablist" aria-label="Strumenti Google Workspace">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'calendar'}
              className={`gw-tab-btn ${activeTab === 'calendar' ? 'active' : ''}`}
              onClick={() => setActiveTab('calendar')}
            >
              <IconCalendar />
              <span>Google Calendar</span>
              <span className="gw-tab-count">{events.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'tasks'}
              className={`gw-tab-btn ${activeTab === 'tasks' ? 'active' : ''}`}
              onClick={() => setActiveTab('tasks')}
            >
              <IconTasks />
              <span>Google Tasks</span>
              <span className="gw-tab-count">{openTaskCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'drive'}
              className={`gw-tab-btn ${activeTab === 'drive' ? 'active' : ''}`}
              onClick={() => setActiveTab('drive')}
            >
              <IconDrive />
              <span>Google Drive</span>
              <span className="gw-tab-count">{driveFiles.length}</span>
            </button>
          </div>

          {/* TAB 1: GOOGLE CALENDAR */}
          {activeTab === 'calendar' && (
            <div className="gw-tab-body">
              <div className="gw-toolbar">
                <div className="gw-segmented">
                  <button
                    type="button"
                    className={`chip ${calRangeMode === 'day' ? 'active' : ''}`}
                    onClick={() => setCalRangeMode('day')}
                  >
                    Giorno ({formatReadableDate(selectedDateIso)})
                  </button>
                  <button
                    type="button"
                    className={`chip ${calRangeMode === 'upcoming' ? 'active' : ''}`}
                    onClick={() => setCalRangeMode('upcoming')}
                  >
                    Prossimi 14 giorni
                  </button>
                </div>

                <button
                  type="button"
                  className="btn btn-primary btn-mini"
                  onClick={() => setShowNewEventForm((v) => !v)}
                >
                  {showNewEventForm ? 'Chiudi modulo' : '+ Nuovo evento'}
                </button>
              </div>

              {showNewEventForm && (
                <form
                  className="gw-inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newEvTitle.trim()) return;
                    requestCreateGoogleEvent({
                      title: newEvTitle.trim(),
                      date: newEvDate || selectedDateIso,
                      startTime: newEvStart,
                      endTime: newEvEnd,
                      notes: newEvNotes.trim(),
                      onSuccess: () => {
                        setNewEvTitle('');
                        setNewEvNotes('');
                        setShowNewEventForm(false);
                      },
                    });
                  }}
                >
                  <div className="gw-form-row">
                    <input
                      type="text"
                      className="form-control"
                      placeholder="Titolo evento su Google Calendar..."
                      value={newEvTitle}
                      onChange={(e) => setNewEvTitle(e.target.value)}
                      required
                    />
                    <input
                      type="date"
                      className="form-control gw-input-date"
                      value={newEvDate}
                      onChange={(e) => setNewEvDate(e.target.value)}
                      required
                    />
                  </div>
                  <div className="gw-form-row">
                    <input
                      type="time"
                      className="form-control"
                      value={newEvStart}
                      onChange={(e) => setNewEvStart(e.target.value)}
                      aria-label="Ora inizio"
                    />
                    <input
                      type="time"
                      className="form-control"
                      value={newEvEnd}
                      onChange={(e) => setNewEvEnd(e.target.value)}
                      aria-label="Ora fine"
                    />
                  </div>
                  <textarea
                    className="form-control"
                    rows={2}
                    placeholder="Descrizione o link allegati Google Drive..."
                    value={newEvNotes}
                    onChange={(e) => setNewEvNotes(e.target.value)}
                  />
                  <div className="gw-form-footer">
                    <button type="button" className="btn btn-mini btn-ghost" onClick={() => setShowNewEventForm(false)}>
                      Annulla
                    </button>
                    <button type="submit" className="btn btn-primary btn-mini">
                      Salva su Google Calendar
                    </button>
                  </div>
                </form>
              )}

              {calLoading ? (
                <div className="gw-empty-box">Caricamento eventi da Google Calendar...</div>
              ) : events.length === 0 ? (
                <div className="gw-empty-box">
                  Nessun evento trovato su Google Calendar per il periodo selezionato.
                </div>
              ) : (
                <div className="gw-list">
                  {events.map((ev) => {
                    const info = formatEventTime(ev);
                    return (
                      <article key={ev.id} className="gw-item-card">
                        <div className="gw-item-left">
                          <div className="time-date-stack">
                            <span className="time-pill">{info.timeLabel}</span>
                            <span className="stack-date-label">{formatReadableDate(info.dateIso)}</span>
                          </div>
                          <div className="gw-item-info">
                            <div className="agenda-title">{ev.summary || '(Evento senza titolo)'}</div>
                            <div className="agenda-meta">
                              <span style={{ fontWeight: 600, color: 'var(--color-secondary)' }}>Google Calendar</span>
                              {ev.location && (
                                <>
                                  <span>·</span>
                                  <span>{ev.location}</span>
                                </>
                              )}
                              {ev.description && (
                                <>
                                  <span>·</span>
                                  <span className="gw-truncate-note">{ev.description}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="agenda-actions">
                          <button
                            type="button"
                            className="btn btn-mini"
                            onClick={() => handleImportEventToLocal(ev)}
                            title="Copia nell'agenda locale"
                          >
                            Importa
                          </button>
                          {ev.htmlLink && (
                            <a
                              href={ev.htmlLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-mini btn-ghost"
                              title="Apri su Google Calendar"
                            >
                              <IconExternal />
                            </a>
                          )}
                          <button
                            type="button"
                            className="btn btn-mini btn-ghost gw-btn-danger"
                            onClick={() => requestDeleteGoogleEvent(ev)}
                            title="Elimina da Google Calendar"
                          >
                            Elimina
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {/* Quick Push Local Items to Google Calendar */}
              {localItemsForSelectedDay.length > 0 && (
                <div className="gw-push-box">
                  <div className="gw-push-title">
                    Invia un impegno locale del {formatReadableDate(selectedDateIso)} su Google Calendar
                  </div>
                  <div className="gw-push-list">
                    {localItemsForSelectedDay.slice(0, 5).map((item) => (
                      <button
                        key={String(item.id)}
                        type="button"
                        className="gw-push-chip"
                        onClick={() =>
                          requestCreateGoogleEvent({
                            title: item.title,
                            date: item.date || selectedDateIso,
                            startTime: item.type === 'event' ? item.startTime || '09:00' : '',
                            endTime: item.type === 'event' ? item.endTime || '10:00' : '',
                            notes: [item.context ? `Ambito: ${item.context}` : '', item.notes || ''].filter(Boolean).join(' · '),
                          })
                        }
                      >
                        <span>+ {item.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: GOOGLE TASKS */}
          {activeTab === 'tasks' && (
            <div className="gw-tab-body">
              <div className="gw-toolbar">
                <select
                  className="quick-select"
                  aria-label="Seleziona lista Google Tasks"
                  value={selectedTaskListId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedTaskListId(id);
                    loadTasksForList(id);
                  }}
                >
                  {taskLists.length === 0 && <option value="">Nessuna lista trovata</option>}
                  {taskLists.map((list) => (
                    <option key={list.id} value={list.id}>
                      {list.title}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className="btn btn-primary btn-mini"
                  onClick={() => setShowNewTaskForm((v) => !v)}
                  disabled={!selectedTaskListId}
                >
                  {showNewTaskForm ? 'Chiudi modulo' : '+ Nuova attività'}
                </button>
              </div>

              {showNewTaskForm && (
                <form className="gw-inline-form" onSubmit={requestCreateGoogleTask}>
                  <div className="gw-form-row">
                    <input
                      type="text"
                      className="form-control"
                      placeholder="Nuova attività su Google Tasks..."
                      value={newTaskTitle}
                      onChange={(e) => setNewTaskTitle(e.target.value)}
                      required
                    />
                    <input
                      type="date"
                      className="form-control gw-input-date"
                      value={newTaskDue}
                      onChange={(e) => setNewTaskDue(e.target.value)}
                      aria-label="Data scadenza"
                    />
                  </div>
                  <textarea
                    className="form-control"
                    rows={2}
                    placeholder="Note o dettagli..."
                    value={newTaskNotes}
                    onChange={(e) => setNewTaskNotes(e.target.value)}
                  />
                  <div className="gw-form-footer">
                    <button type="button" className="btn btn-mini btn-ghost" onClick={() => setShowNewTaskForm(false)}>
                      Annulla
                    </button>
                    <button type="submit" className="btn btn-primary btn-mini">
                      Salva su Google Tasks
                    </button>
                  </div>
                </form>
              )}

              {tasksLoading ? (
                <div className="gw-empty-box">Caricamento attività da Google Tasks...</div>
              ) : tasks.length === 0 ? (
                <div className="gw-empty-box">Nessuna attività in questa lista Google Tasks.</div>
              ) : (
                <div className="gw-list">
                  {tasks.map((task) => {
                    const done = task.status === 'completed';
                    const dueIso = task.due ? task.due.slice(0, 10) : '';
                    return (
                      <article key={task.id} className={`gw-item-card ${done ? 'is-done' : ''}`}>
                        <div className="gw-item-left">
                          <button
                            type="button"
                            className={`task-checkbox ${done ? 'checked' : ''}`}
                            aria-label={done ? 'Segna come da fare' : 'Segna come completata'}
                            onClick={() => requestToggleGoogleTask(task)}
                          >
                            {done ? '✓' : ''}
                          </button>
                          <div className="gw-item-info">
                            <div className="agenda-title">{task.title || '(Senza titolo)'}</div>
                            <div className="agenda-meta">
                              <span style={{ fontWeight: 600, color: 'var(--color-secondary)' }}>Google Tasks</span>
                              {dueIso && (
                                <>
                                  <span>·</span>
                                  <span style={{ fontWeight: 600, color: 'var(--color-ink)' }}>
                                    Scadenza: {formatReadableDate(dueIso)}
                                  </span>
                                </>
                              )}
                              {task.notes && (
                                <>
                                  <span>·</span>
                                  <span className="gw-truncate-note">{task.notes}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="agenda-actions">
                          {!done && (
                            <button
                              type="button"
                              className="btn btn-mini"
                              onClick={() => handleImportTaskToLocal(task)}
                              title="Copia nell'agenda locale"
                            >
                              Importa
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-mini btn-ghost gw-btn-danger"
                            onClick={() => requestDeleteGoogleTask(task)}
                            title="Elimina da Google Tasks"
                          >
                            Elimina
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: GOOGLE DRIVE */}
          {activeTab === 'drive' && (
            <div className="gw-tab-body">
              <form
                className="gw-toolbar"
                onSubmit={(e) => {
                  e.preventDefault();
                  loadDriveFiles(driveQuery);
                }}
              >
                <input
                  type="search"
                  className="quick-add-input"
                  placeholder="Cerca file o cartelle su Google Drive..."
                  value={driveQuery}
                  onChange={(e) => setDriveQuery(e.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-mini">
                  Cerca
                </button>
                {driveQuery && (
                  <button
                    type="button"
                    className="btn btn-mini btn-ghost"
                    onClick={() => {
                      setDriveQuery('');
                      loadDriveFiles('');
                    }}
                  >
                    Reset
                  </button>
                )}
              </form>

              {driveLoading ? (
                <div className="gw-empty-box">Caricamento documenti da Google Drive...</div>
              ) : driveFiles.length === 0 ? (
                <div className="gw-empty-box">Nessun file trovato su Google Drive.</div>
              ) : (
                <div className="gw-list">
                  {driveFiles.map((file) => {
                    const isAttachOpen = driveAttachMenuFileId === file.id;
                    return (
                      <article key={file.id} className="gw-item-card gw-drive-card">
                        <div className="gw-drive-main">
                          <div className="gw-item-left">
                            <span className="cal-type-symbol is-primary" aria-hidden="true">
                              <IconFile mimeType={file.mimeType} />
                            </span>
                            <div className="gw-item-info">
                              <div className="agenda-title">{file.name}</div>
                              <div className="agenda-meta">
                                <span style={{ fontWeight: 600, color: 'var(--color-primary)' }}>
                                  {formatDriveMimeLabel(file.mimeType)}
                                </span>
                                {file.modifiedTime && (
                                  <>
                                    <span>·</span>
                                    <span>Modificato {formatModifiedDate(file.modifiedTime)}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="agenda-actions">
                            <button
                              type="button"
                              className="btn btn-mini"
                              onClick={() => setDriveAttachMenuFileId(isAttachOpen ? null : file.id)}
                            >
                              {isAttachOpen ? 'Chiudi' : 'Allega'}
                            </button>
                            {file.webViewLink && (
                              <a
                                href={file.webViewLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn btn-mini btn-ghost"
                                title="Apri file su Google Drive"
                              >
                                <IconExternal />
                              </a>
                            )}
                          </div>
                        </div>

                        {isAttachOpen && (
                          <div className="gw-attach-bar">
                            <button
                              type="button"
                              className="btn btn-mini btn-primary"
                              onClick={() => handleAttachDriveToGoogleEvent(file)}
                            >
                              + Nuovo evento Google Calendar
                            </button>
                            <button
                              type="button"
                              className="btn btn-mini"
                              onClick={() => handleAttachDriveToNewLocalItem(file)}
                            >
                              + Nuovo impegno locale
                            </button>
                            {localItemsForSelectedDay.slice(0, 3).map((it) => (
                              <button
                                key={String(it.id)}
                                type="button"
                                className="btn btn-mini btn-ghost"
                                onClick={() => handleAttachDriveToExistingLocal(it.id, file)}
                              >
                                Allega a “{it.title.slice(0, 24)}{it.title.length > 24 ? '…' : ''}”
                              </button>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Mandatory Custom Confirmation Modal for All Mutating Workspace Actions */}
      {confirmAction && (
        <div
          className="gw-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gwConfirmTitle"
          onClick={(e) => {
            if (e.target === e.currentTarget && !confirmBusy) setConfirmAction(null);
          }}
        >
          <div className="gw-modal-card">
            <h3 id="gwConfirmTitle" className="gw-modal-title">{confirmAction.title}</h3>
            <p className="gw-modal-desc">{confirmAction.description}</p>
            {confirmAction.details.length > 0 && (
              <ul className="gw-modal-details">
                {confirmAction.details.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
            <div className="gw-modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmAction(null)}
                disabled={confirmBusy}
              >
                Annulla
              </button>
              <button
                type="button"
                className={`btn btn-primary ${confirmAction.destructive ? 'gw-btn-confirm-danger' : ''}`}
                onClick={executeConfirmedAction}
                disabled={confirmBusy}
              >
                {confirmBusy ? 'Operazione in corso...' : confirmAction.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function mountGoogleWorkspaceHub() {
  const rootEl = document.getElementById('googleWorkspaceRoot');
  if (!rootEl) return;
  const root = createRoot(rootEl);
  root.render(<GoogleWorkspaceHub />);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountGoogleWorkspaceHub);
} else {
  mountGoogleWorkspaceHub();
}
