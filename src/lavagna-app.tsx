import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  addDaysIso,
  applyWorkspaceBranding,
  auth,
  createGoogleDocBrief,
  createGoogleSheetReport,
  db,
  fetchRecentGmailSummaries,
  formatItalianDate,
  generateSafeId,
  getWorkspaceAccessToken,
  handleFirestoreError,
  HUB_MODULES,
  isSuperAdminEmail,
  OperationType,
  sanitizeTime,
  sendGmailEmail,
  signInWithGoogle,
  signOutAccount,
  toIsoDate,
  workspaceApiFetch,
  type BoardItemDoc,
  type BoardItemKind,
  type BoardItemPriority,
  type BoardItemStatus,
  type ClientWorkspaceDoc,
  type GmailSummaryItem,
} from './firebase-client';

interface GCalLiteEvent {
  id: string;
  summary: string;
  timeLabel: string;
  startTime: string;
  endTime: string;
  htmlLink?: string;
}

interface GTaskLiteItem {
  id: string;
  title: string;
  notes: string;
  dueIso: string;
}

interface ConfirmModalState {
  title: string;
  description: string;
  details: string[];
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}

const GoogleLogo = () => (
  <svg viewBox="0 0 48 48" width="18" height="18" style={{ display: 'block' }}>
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

const IconClock = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <polyline points="12 6 12 12 16 14" />
  </svg>
);

const IconCheckSquare = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 11l3 3L22 4" />
    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
  </svg>
);

const IconBell = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
  </svg>
);

const IconMail = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
    <polyline points="22,6 12,13 2,6" />
  </svg>
);

const STATUS_LABELS: Record<BoardItemStatus, string> = {
  todo: 'Da fare',
  doing: 'In corso',
  done: 'Completato',
};

const PRIORITY_LABELS: Record<BoardItemPriority, string> = {
  low: 'Bassa',
  medium: 'Normale',
  high: 'Alta',
};

class BoardErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(err: Error) {
    return { hasError: true, message: err.message || 'Errore nella lavagna operativa' };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="lav-gate-card">
          <h2>Impossibile caricare la lavagna</h2>
          <p className="lav-muted" style={{ marginTop: 8 }}>{this.state.message}</p>
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginTop: 16 }}
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            Ricarica
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function LavagnaOperativaApp() {
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [hasGoogleToken, setHasGoogleToken] = useState(Boolean(getWorkspaceAccessToken()));

  const [availableWorkspaces, setAvailableWorkspaces] = useState<ClientWorkspaceDoc[]>([]);
  const [activeWorkspace, setActiveWorkspace] = useState<ClientWorkspaceDoc | null>(null);
  const [wsLoading, setWsLoading] = useState(false);

  const [selectedDate, setSelectedDate] = useState<string>(() => toIsoDate());
  const [items, setItems] = useState<BoardItemDoc[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [taskStatusFilter, setTaskStatusFilter] = useState<'all' | BoardItemStatus>('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Quick capture form
  const [capKind, setCapKind] = useState<BoardItemKind>('task');
  const [capTitle, setCapTitle] = useState('');
  const [capStart, setCapStart] = useState('09:30');
  const [capEnd, setCapEnd] = useState('10:30');
  const [capPriority, setCapPriority] = useState<BoardItemPriority>('medium');
  const [capArea, setCapArea] = useState('Operativo');
  const [capNotes, setCapNotes] = useState('');
  const [capSaving, setCapSaving] = useState(false);

  // Edit drawer
  const [editingItem, setEditingItem] = useState<BoardItemDoc | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editKind, setEditKind] = useState<BoardItemKind>('task');
  const [editDate, setEditDate] = useState('');
  const [editStart, setEditStart] = useState('');
  const [editEnd, setEditEnd] = useState('');
  const [editStatus, setEditStatus] = useState<BoardItemStatus>('todo');
  const [editPriority, setEditPriority] = useState<BoardItemPriority>('medium');
  const [editArea, setEditArea] = useState('');
  const [editNotes, setEditNotes] = useState('');

  // Live Google Workspace data (never mocked)
  const [gcalEvents, setGcalEvents] = useState<GCalLiteEvent[]>([]);
  const [gtasks, setGtasks] = useState<GTaskLiteItem[]>([]);
  const [gmailMsgs, setGmailMsgs] = useState<GmailSummaryItem[]>([]);
  const [gLoading, setGLoading] = useState(false);
  const [gmailRecipient, setGmailRecipient] = useState('');

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string; link?: string; linkLabel?: string } | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const notify = useCallback((text: string, type: 'ok' | 'err' = 'ok', link?: string, linkLabel?: string) => {
    setFeedback({ type, text, link, linkLabel });
  }, []);

  // Auth + Workspace resolution
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setAuthReady(true);
      setHasGoogleToken(Boolean(getWorkspaceAccessToken()));
      if (!u || !u.email) {
        setIsAdmin(false);
        setAvailableWorkspaces([]);
        setActiveWorkspace(null);
        setItems([]);
        return;
      }

      setGmailRecipient(u.email);
      setWsLoading(true);
      try {
        let adminFlag = false;
        if (isSuperAdminEmail(u.email) && u.emailVerified) {
          adminFlag = true;
        } else {
          try {
            const adminSnap = await getDoc(doc(db, 'admins', u.uid));
            adminFlag = adminSnap.exists();
          } catch {
            adminFlag = false;
          }
        }
        setIsAdmin(adminFlag);

        const urlWsId = new URLSearchParams(window.location.search).get('workspace');
        const listPath = 'workspaces';
        let loadedList: ClientWorkspaceDoc[] = [];

        if (adminFlag) {
          const snap = await getDocs(query(collection(db, listPath), limit(50)));
          loadedList = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ClientWorkspaceDoc, 'id'>) }));
        } else {
          const snap = await getDocs(
            query(collection(db, listPath), where('clientEmail', '==', u.email.toLowerCase()), limit(10))
          );
          loadedList = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ClientWorkspaceDoc, 'id'>) }));
        }

        setAvailableWorkspaces(loadedList);

        let chosen: ClientWorkspaceDoc | null = null;
        if (urlWsId) {
          chosen = loadedList.find((w) => w.id === urlWsId) || null;
          if (!chosen) {
            try {
              const singleSnap = await getDoc(doc(db, 'workspaces', urlWsId));
              if (singleSnap.exists()) {
                chosen = { id: singleSnap.id, ...(singleSnap.data() as Omit<ClientWorkspaceDoc, 'id'>) };
              }
            } catch {
              chosen = null;
            }
          }
        }
        if (!chosen) {
          chosen =
            loadedList.find((w) => w.clientEmail === u.email?.toLowerCase() && w.status === 'active') ||
            loadedList.find((w) => w.status === 'active') ||
            loadedList[0] ||
            null;
        }
        setActiveWorkspace(chosen);
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.LIST, 'workspaces');
        } catch (wrapped) {
          notify(wrapped instanceof Error ? wrapped.message : 'Errore caricamento workspace', 'err');
        }
      } finally {
        setWsLoading(false);
      }
    });
    return () => unsub();
  }, [notify]);

  useEffect(() => {
    if (activeWorkspace) {
      applyWorkspaceBranding(activeWorkspace);
      document.title = `${activeWorkspace.workspaceTitle} — Lavagna Operativa`;
    }
  }, [activeWorkspace]);

  // Real-time boardItems listener scoped to activeWorkspace
  useEffect(() => {
    if (!authReady || !user || !activeWorkspace) return;
    if (!isAdmin && activeWorkspace.status !== 'active') {
      setItems([]);
      return;
    }
    setItemsLoading(true);
    const subPath = `workspaces/${activeWorkspace.id}/boardItems`;
    const q = query(collection(db, subPath), limit(150));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: BoardItemDoc[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<BoardItemDoc, 'id'>),
        }));
        setItems(rows);
        setItemsLoading(false);
      },
      (err) => {
        setItemsLoading(false);
        try {
          handleFirestoreError(err, OperationType.LIST, subPath);
        } catch (wrapped) {
          notify(wrapped instanceof Error ? wrapped.message : 'Errore caricamento lavagna', 'err');
        }
      }
    );
    return () => unsub();
  }, [activeWorkspace, authReady, isAdmin, notify, user]);

  const allowedGoogle = useMemo(
    () => new Set(activeWorkspace?.googleIntegrations || ['calendar', 'tasks', 'drive', 'gmail', 'sheets', 'docs']),
    [activeWorkspace]
  );

  // Pull live Google Calendar, Tasks & Gmail when connected
  const loadGoogleLiveFeeds = useCallback(async (targetDateIso: string) => {
    if (!getWorkspaceAccessToken()) return;
    setGLoading(true);
    try {
      const jobs: Promise<void>[] = [];

      if (allowedGoogle.has('calendar')) {
        jobs.push(
          (async () => {
            const params = new URLSearchParams({
              timeMin: `${targetDateIso}T00:00:00Z`,
              timeMax: `${addDaysIso(targetDateIso, 1)}T23:59:59Z`,
              singleEvents: 'true',
              orderBy: 'startTime',
              maxResults: '20',
            });
            const res = await workspaceApiFetch(
              `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`
            );
            if (!res.ok) return;
            const data = await res.json();
            const parsed: GCalLiteEvent[] = (data.items || [])
              .map((ev: { id: string; summary?: string; htmlLink?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string } }) => {
                if (ev.start?.dateTime) {
                  const s = new Date(ev.start.dateTime);
                  const evIso = toIsoDate(s);
                  if (evIso !== targetDateIso) return null;
                  const st = `${String(s.getHours()).padStart(2, '0')}:${String(s.getMinutes()).padStart(2, '0')}`;
                  const eDate = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
                  const en = eDate
                    ? `${String(eDate.getHours()).padStart(2, '0')}:${String(eDate.getMinutes()).padStart(2, '0')}`
                    : '';
                  return {
                    id: ev.id,
                    summary: ev.summary || '(Evento senza titolo)',
                    timeLabel: en ? `${st} – ${en}` : st,
                    startTime: st,
                    endTime: en,
                    htmlLink: ev.htmlLink,
                  };
                }
                if (ev.start?.date === targetDateIso) {
                  return {
                    id: ev.id,
                    summary: ev.summary || '(Evento)',
                    timeLabel: 'Tutto il giorno',
                    startTime: '',
                    endTime: '',
                    htmlLink: ev.htmlLink,
                  };
                }
                return null;
              })
              .filter(Boolean);
            setGcalEvents(parsed);
          })()
        );
      }

      if (allowedGoogle.has('tasks')) {
        jobs.push(
          (async () => {
            const lRes = await workspaceApiFetch('https://tasks.googleapis.com/tasks/v1/users/@me/lists');
            if (!lRes.ok) return;
            const lData = await lRes.json();
            const firstId = lData.items?.[0]?.id;
            if (!firstId) return;
            const tRes = await workspaceApiFetch(
              `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(firstId)}/tasks?showCompleted=false&maxResults=15`
            );
            if (!tRes.ok) return;
            const tData = await tRes.json();
            setGtasks(
              (tData.items || []).map((t: { id: string; title?: string; notes?: string; due?: string }) => ({
                id: t.id,
                title: t.title || '(Attività)',
                notes: t.notes || '',
                dueIso: t.due ? t.due.slice(0, 10) : '',
              }))
            );
          })()
        );
      }

      if (allowedGoogle.has('gmail')) {
        jobs.push(
          (async () => {
            const msgs = await fetchRecentGmailSummaries(6);
            setGmailMsgs(msgs);
          })()
        );
      }

      await Promise.all(jobs);
    } catch (err) {
      const m = err instanceof Error ? err.message : '';
      if (m === 'TOKEN_EXPIRED' || m === 'TOKEN_MISSING') {
        setHasGoogleToken(false);
        notify('Sessione Google scaduta: ricollega Google Workspace per aggiornare i feed.', 'err');
      }
    } finally {
      setGLoading(false);
    }
  }, [allowedGoogle, notify]);

  useEffect(() => {
    if (hasGoogleToken && activeWorkspace) {
      void loadGoogleLiveFeeds(selectedDate);
    }
  }, [activeWorkspace, hasGoogleToken, loadGoogleLiveFeeds, selectedDate]);

  const handleGoogleSignIn = async () => {
    setFeedback(null);
    try {
      const { accessToken } = await signInWithGoogle(true);
      setHasGoogleToken(Boolean(accessToken));
      if (accessToken) {
        notify('Google Workspace connesso (Calendar, Tasks, Gmail, Sheets, Docs).');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Accesso Google annullato', 'err');
    }
  };

  const ensureGoogleToken = async (): Promise<boolean> => {
    if (getWorkspaceAccessToken()) return true;
    try {
      const { accessToken } = await signInWithGoogle(true);
      setHasGoogleToken(Boolean(accessToken));
      return Boolean(accessToken);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Autorizzazione Google necessaria', 'err');
      return false;
    }
  };

  const createPersonalAdminWorkspace = async () => {
    if (!user || !user.email) return;
    const wsId = generateSafeId('ws');
    const path = `workspaces/${wsId}`;
    const payload = {
      clientName: (user.displayName || 'Amministratore').slice(0, 120),
      clientEmail: user.email.toLowerCase().slice(0, 200),
      workspaceTitle: 'Workspace Operativo Principale',
      welcomeMessage: 'La tua lavagna operativa giornaliera e tutti gli strumenti del tuo hub.',
      brandPrimaryColor: '#B04A33',
      brandSecondaryColor: '#1D5C6B',
      enabledModules: HUB_MODULES.map((m) => m.id),
      googleIntegrations: ['calendar', 'tasks', 'drive', 'gmail', 'sheets', 'docs'],
      status: 'active' as const,
      adminNotes: 'Workspace principale del proprietario.',
      ownerUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'workspaces', wsId), payload);
      const created: ClientWorkspaceDoc = { id: wsId, ...payload, createdAt: undefined, updatedAt: undefined };
      setAvailableWorkspaces((prev) => [created, ...prev]);
      setActiveWorkspace(created);
      notify('Workspace personale creato e pronto all’uso.');
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore creazione workspace', 'err');
      }
    }
  };

  const createBoardItem = async (input: {
    kind: BoardItemKind;
    title: string;
    notes?: string;
    dateIso?: string;
    startTime?: string;
    endTime?: string;
    priority?: BoardItemPriority;
    area?: string;
    sourceRef?: string;
  }) => {
    if (!user || !activeWorkspace) return;
    const cleanTitle = input.title.trim().slice(0, 180);
    if (!cleanTitle) return;

    const itemId = generateSafeId('item');
    const path = `workspaces/${activeWorkspace.id}/boardItems/${itemId}`;
    try {
      await setDoc(doc(db, 'workspaces', activeWorkspace.id, 'boardItems', itemId), {
        workspaceId: activeWorkspace.id,
        kind: input.kind,
        title: cleanTitle,
        notes: (input.notes || '').trim().slice(0, 1200),
        dateIso: input.dateIso || selectedDate,
        startTime: input.kind === 'event' ? sanitizeTime(input.startTime || '') : '',
        endTime: input.kind === 'event' ? sanitizeTime(input.endTime || '') : '',
        status: 'todo',
        priority: input.priority || 'medium',
        area: (input.area || 'Operativo').trim().slice(0, 60),
        sourceRef: (input.sourceRef || '').trim().slice(0, 200),
        createdByUid: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore salvataggio elemento', 'err');
      }
    }
  };

  const handleQuickCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!capTitle.trim()) return;
    setCapSaving(true);
    await createBoardItem({
      kind: capKind,
      title: capTitle,
      notes: capNotes,
      dateIso: selectedDate,
      startTime: capKind === 'event' ? capStart : '',
      endTime: capKind === 'event' ? capEnd : '',
      priority: capPriority,
      area: capArea,
    });
    setCapTitle('');
    setCapNotes('');
    setCapSaving(false);
    notify(
      capKind === 'event'
        ? 'Evento aggiunto alla giornata.'
        : capKind === 'reminder'
        ? 'Promemoria fissato sulla lavagna.'
        : 'Task aggiunta alla lavagna.'
    );
  };

  const cycleItemStatus = async (item: BoardItemDoc) => {
    if (!activeWorkspace) return;
    const next: BoardItemStatus =
      item.kind === 'task'
        ? item.status === 'todo'
          ? 'doing'
          : item.status === 'doing'
          ? 'done'
          : 'todo'
        : item.status === 'done'
        ? 'todo'
        : 'done';
    const path = `workspaces/${activeWorkspace.id}/boardItems/${item.id}`;
    try {
      await updateDoc(doc(db, 'workspaces', activeWorkspace.id, 'boardItems', item.id), {
        status: next,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore aggiornamento stato', 'err');
      }
    }
  };

  const openEditDrawer = (item: BoardItemDoc) => {
    setEditingItem(item);
    setEditTitle(item.title);
    setEditKind(item.kind);
    setEditDate(item.dateIso);
    setEditStart(item.startTime || '09:30');
    setEditEnd(item.endTime || '10:30');
    setEditStatus(item.status);
    setEditPriority(item.priority);
    setEditArea(item.area || 'Operativo');
    setEditNotes(item.notes || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !editingItem || !editTitle.trim()) return;
    const path = `workspaces/${activeWorkspace.id}/boardItems/${editingItem.id}`;
    try {
      await updateDoc(doc(db, 'workspaces', activeWorkspace.id, 'boardItems', editingItem.id), {
        kind: editKind,
        title: editTitle.trim().slice(0, 180),
        notes: editNotes.trim().slice(0, 1200),
        dateIso: editDate || selectedDate,
        startTime: editKind === 'event' ? sanitizeTime(editStart) : '',
        endTime: editKind === 'event' ? sanitizeTime(editEnd) : '',
        status: editStatus,
        priority: editPriority,
        area: editArea.trim().slice(0, 60) || 'Operativo',
        sourceRef: editingItem.sourceRef || '',
        updatedAt: serverTimestamp(),
      });
      setEditingItem(null);
      notify('Elemento aggiornato.');
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore salvataggio modifica', 'err');
      }
    }
  };

  const handleDeleteItem = async (item: BoardItemDoc) => {
    if (!activeWorkspace) return;
    const path = `workspaces/${activeWorkspace.id}/boardItems/${item.id}`;
    try {
      await deleteDoc(doc(db, 'workspaces', activeWorkspace.id, 'boardItems', item.id));
      if (editingItem?.id === item.id) setEditingItem(null);
      notify('Elemento rimosso dalla lavagna.');
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.DELETE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore eliminazione', 'err');
      }
    }
  };

  // Filtered daily views
  const searchLower = searchTerm.trim().toLowerCase();
  const matchesSearch = useCallback(
    (it: BoardItemDoc) =>
      !searchLower ||
      it.title.toLowerCase().includes(searchLower) ||
      it.notes.toLowerCase().includes(searchLower) ||
      it.area.toLowerCase().includes(searchLower),
    [searchLower]
  );

  const dayEvents = useMemo(
    () =>
      items
        .filter((i) => i.kind === 'event' && i.dateIso === selectedDate && matchesSearch(i))
        .sort((a, b) => (a.startTime || '99:99').localeCompare(b.startTime || '99:99')),
    [items, matchesSearch, selectedDate]
  );

  const dayTasks = useMemo(
    () =>
      items
        .filter((i) => i.kind === 'task' && i.dateIso === selectedDate && matchesSearch(i))
        .filter((i) => taskStatusFilter === 'all' || i.status === taskStatusFilter)
        .sort((a, b) => {
          const order = { doing: 0, todo: 1, done: 2 };
          if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
          const pOrder = { high: 0, medium: 1, low: 2 };
          return pOrder[a.priority] - pOrder[b.priority];
        }),
    [items, matchesSearch, selectedDate, taskStatusFilter]
  );

  const dayReminders = useMemo(
    () =>
      items
        .filter(
          (i) =>
            i.kind === 'reminder' &&
            (i.dateIso === selectedDate || (i.dateIso < selectedDate && i.status !== 'done')) &&
            matchesSearch(i)
        )
        .sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')),
    [items, matchesSearch, selectedDate]
  );

  const allDayItems = useMemo(
    () => items.filter((i) => i.dateIso === selectedDate),
    [items, selectedDate]
  );

  const stats = useMemo(() => {
    const total = allDayItems.length;
    const done = allDayItems.filter((i) => i.status === 'done').length;
    const openTasks = allDayItems.filter((i) => i.kind === 'task' && i.status !== 'done').length;
    const eventsCount = allDayItems.filter((i) => i.kind === 'event').length;
    const remindersCount = dayReminders.filter((i) => i.status !== 'done').length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    return { total, done, openTasks, eventsCount, remindersCount, pct };
  }, [allDayItems, dayReminders]);

  // --- GOOGLE SHEETS / DOCS / GMAIL ACTIONS (ALL WITH EXPLICIT CONFIRMATION) ---

  const requestExportBoardToSheets = async () => {
    const ok = await ensureGoogleToken();
    if (!ok) return;
    const title = `Lavagna Operativa ${selectedDate} — ${activeWorkspace?.workspaceTitle || 'Workspace'}`;
    setConfirmModal({
      title: 'Esportare la lavagna del giorno su Google Sheets?',
      description: 'Verrà creato un nuovo Google Sheet con tutti gli eventi, le task e i promemoria della giornata.',
      details: [`Titolo file: ${title}`, `Elementi della giornata: ${allDayItems.length}`],
      confirmLabel: 'Esporta su Google Sheets',
      onConfirm: async () => {
        const rows: string[][] = [
          ['Tipo', 'Titolo', 'Data', 'Orario', 'Stato', 'Priorità', 'Area', 'Note'],
          ...allDayItems.map((it) => [
            it.kind === 'event' ? 'Evento' : it.kind === 'reminder' ? 'Promemoria' : 'Task',
            it.title,
            it.dateIso,
            it.startTime ? `${it.startTime}${it.endTime ? ' - ' + it.endTime : ''}` : '',
            STATUS_LABELS[it.status],
            PRIORITY_LABELS[it.priority],
            it.area,
            it.notes,
          ]),
        ];
        const res = await createGoogleSheetReport(title, selectedDate, rows);
        notify('Lavagna esportata su Google Sheets.', 'ok', res.spreadsheetUrl, 'Apri Google Sheet');
      },
    });
  };

  const requestCreateDailyDocBrief = async () => {
    const ok = await ensureGoogleToken();
    if (!ok) return;
    const title = `Briefing Operativo ${selectedDate} — ${activeWorkspace?.workspaceTitle || 'Workspace'}`;
    const lines = [
      `${activeWorkspace?.workspaceTitle || 'Workspace Hub'} — Lavagna Operativa`,
      `Data: ${formatItalianDate(selectedDate)}`,
      `Avanzamento: ${stats.done}/${stats.total} completati (${stats.pct}%)`,
      '',
      'EVENTI IN AGENDA',
      ...(dayEvents.length
        ? dayEvents.map((e) => `- [${e.startTime || 'Giornata'}] ${e.title}${e.notes ? ' — ' + e.notes : ''}`)
        : ['- Nessun evento pianificato']),
      '',
      'TASK OPERATIVE',
      ...(allDayItems.filter((i) => i.kind === 'task').length
        ? allDayItems
            .filter((i) => i.kind === 'task')
            .map((t) => `- [${STATUS_LABELS[t.status]}] ${t.title} (${PRIORITY_LABELS[t.priority]})${t.notes ? ' — ' + t.notes : ''}`)
        : ['- Nessuna task registrata']),
      '',
      'PROMEMORIA',
      ...(dayReminders.length
        ? dayReminders.map((r) => `- ${r.title}${r.notes ? ' — ' + r.notes : ''}`)
        : ['- Nessun promemoria aperto']),
    ];

    setConfirmModal({
      title: 'Generare il verbale giornaliero in Google Docs?',
      description: 'Verrà creato un nuovo documento Google Docs strutturato nel tuo Drive.',
      details: [`Titolo: ${title}`, `Contenuto: ${dayEvents.length} eventi, ${stats.openTasks} task aperte, ${stats.remindersCount} promemoria`],
      confirmLabel: 'Crea Google Doc',
      onConfirm: async () => {
        const res = await createGoogleDocBrief(title, lines.join('\n'));
        notify('Briefing creato in Google Docs.', 'ok', res.documentUrl, 'Apri Google Doc');
      },
    });
  };

  const requestSendDailyGmail = async () => {
    const ok = await ensureGoogleToken();
    if (!ok) return;
    const targetEmail = (gmailRecipient || user?.email || '').trim();
    if (!targetEmail) {
      notify('Inserisci un indirizzo email destinatario valido.', 'err');
      return;
    }
    const subject = `Riepilogo Lavagna Operativa — ${selectedDate}`;
    const body = [
      `Riepilogo operativo del ${formatItalianDate(selectedDate)}`,
      `Workspace: ${activeWorkspace?.workspaceTitle || 'Workspace Hub'}`,
      `Completamento: ${stats.done}/${stats.total} (${stats.pct}%)`,
      '',
      'EVENTI:',
      ...(dayEvents.length ? dayEvents.map((e) => `• ${e.startTime || 'Giornata'} — ${e.title}`) : ['• Nessuno']),
      '',
      'TASK:',
      ...(allDayItems.filter((i) => i.kind === 'task').length
        ? allDayItems.filter((i) => i.kind === 'task').map((t) => `• [${STATUS_LABELS[t.status]}] ${t.title}`)
        : ['• Nessuna']),
      '',
      'PROMEMORIA:',
      ...(dayReminders.length ? dayReminders.map((r) => `• ${r.title}`) : ['• Nessuno']),
    ].join('\n');

    setConfirmModal({
      title: 'Inviare riepilogo giornaliero via Gmail?',
      description: 'Verrà spedita una email reale dal tuo account Gmail con il riepilogo della lavagna.',
      details: [`Destinatario: ${targetEmail}`, `Oggetto: ${subject}`],
      confirmLabel: 'Invia con Gmail',
      onConfirm: async () => {
        await sendGmailEmail(targetEmail, subject, body);
        notify(`Riepilogo giornaliero inviato via Gmail a ${targetEmail}.`);
      },
    });
  };

  const executeConfirm = async () => {
    if (!confirmModal) return;
    setConfirmBusy(true);
    try {
      await confirmModal.onConfirm();
      setConfirmModal(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Operazione non riuscita', 'err');
      setConfirmModal(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  // --- GATE STATES ---
  if (!authReady || wsLoading) {
    return <div className="lav-gate-card"><p className="lav-muted">Caricamento Lavagna Operativa...</p></div>;
  }

  if (!user) {
    return (
      <div className="lav-gate-card">
        <h1>Lavagna Operativa Giornaliera</h1>
        <p className="lav-muted" style={{ marginTop: 8, marginBottom: 20 }}>
          Accedi con il tuo account Google per aprire il tuo spazio personalizzato con task,
          eventi, promemoria e collegamenti diretti a Gmail, Calendar, Tasks, Sheets e Docs.
        </p>
        <button type="button" className="gsi-material-button" onClick={handleGoogleSignIn}>
          <div className="gsi-material-button-content-wrapper">
            <div className="gsi-material-button-icon"><GoogleLogo /></div>
            <span className="gsi-material-button-contents">Accedi con Google</span>
          </div>
        </button>
      </div>
    );
  }

  if (!activeWorkspace) {
    return (
      <div className="lav-gate-card">
        <h1>Nessun Workspace Associato</h1>
        <p className="lav-muted" style={{ marginTop: 8, marginBottom: 20 }}>
          {isAdmin
            ? 'Sei connesso come amministratore. Crea il tuo Workspace Operativo personale oppure gestisci i profili clienti dal Backend.'
            : `L'email ${user.email} non è ancora abilitata su un workspace personalizzato. Richiedi l'attivazione all'amministratore.`}
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {isAdmin && (
            <>
              <button type="button" className="btn btn-primary" onClick={createPersonalAdminWorkspace}>
                <span>Crea il mio Workspace Operativo</span>
              </button>
              <a href="./admin.html" className="btn">Vai al Backend Admin</a>
            </>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => signOutAccount()}>
            Cambia account
          </button>
        </div>
      </div>
    );
  }

  if (!isAdmin && activeWorkspace.status !== 'active') {
    return (
      <div className="lav-gate-card">
        <h1>Accesso Temporaneamente Sospeso</h1>
        <p className="lav-muted" style={{ marginTop: 8, marginBottom: 18 }}>
          Il workspace <strong>{activeWorkspace.workspaceTitle}</strong> è attualmente in pausa. Contatta il referente per riattivare l’accesso.
        </p>
        <button type="button" className="btn" onClick={() => signOutAccount()}>Disconnetti</button>
      </div>
    );
  }

  return (
    <div className="lav-shell">
      {/* Header & Workspace Selector */}
      <div className="lav-hero-head">
        <div>
          <div className="lav-kicker">
            <span>{activeWorkspace.workspaceTitle}</span>
            <span aria-hidden="true">·</span>
            <span>{activeWorkspace.clientName}</span>
            {isAdmin && (
              <>
                <span aria-hidden="true">·</span>
                <a href="./admin.html" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>
                  Gestisci dal Backend
                </a>
              </>
            )}
          </div>
          <h1 className="lav-date-title">
            {formatItalianDate(selectedDate).replace(/^./, (c) => c.toUpperCase())}
          </h1>
          {activeWorkspace.welcomeMessage && (
            <p className="lav-muted" style={{ marginTop: 4 }}>{activeWorkspace.welcomeMessage}</p>
          )}
        </div>

        <div className="lav-head-controls">
          {isAdmin && availableWorkspaces.length > 1 && (
            <select
              className="form-control lav-ws-select"
              aria-label="Cambia workspace cliente"
              value={activeWorkspace.id}
              onChange={(e) => {
                const found = availableWorkspaces.find((w) => w.id === e.target.value);
                if (found) setActiveWorkspace(found);
              }}
            >
              {availableWorkspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.workspaceTitle} ({w.clientName})
                </option>
              ))}
            </select>
          )}
          <div className="lav-date-nav">
            <button type="button" className="btn btn-mini" onClick={() => setSelectedDate(addDaysIso(selectedDate, -1))} aria-label="Giorno precedente">
              ←
            </button>
            <button type="button" className="btn btn-mini" onClick={() => setSelectedDate(toIsoDate())}>
              Oggi
            </button>
            <input
              type="date"
              className="lav-date-input"
              value={selectedDate}
              onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
              aria-label="Scegli data"
            />
            <button type="button" className="btn btn-mini" onClick={() => setSelectedDate(addDaysIso(selectedDate, 1))} aria-label="Giorno successivo">
              →
            </button>
          </div>
        </div>
      </div>

      {/* KPI Strip + Progress Bar */}
      <div className="lav-kpi-bar">
        <div className="lav-kpi-metrics">
          <div>
            <span className="lav-kpi-label">Eventi</span>
            <strong className="lav-kpi-num is-secondary">{stats.eventsCount}</strong>
          </div>
          <div>
            <span className="lav-kpi-label">Task aperte</span>
            <strong className="lav-kpi-num">{stats.openTasks}</strong>
          </div>
          <div>
            <span className="lav-kpi-label">Promemoria</span>
            <strong className="lav-kpi-num is-primary">{stats.remindersCount}</strong>
          </div>
          <div>
            <span className="lav-kpi-label">Avanzamento</span>
            <strong className="lav-kpi-num">{stats.pct}%</strong>
          </div>
        </div>
        <div className="lav-progress-track" aria-label={`Completamento ${stats.pct}%`}>
          <div className="lav-progress-fill" style={{ width: `${stats.pct}%` }} />
        </div>
      </div>

      {feedback && (
        <div className={`lav-banner ${feedback.type === 'err' ? 'is-err' : 'is-ok'}`} role="status">
          <span>{feedback.text}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {feedback.link && (
              <a href={feedback.link} target="_blank" rel="noopener noreferrer" className="btn btn-mini">
                {feedback.linkLabel || 'Apri'}
              </a>
            )}
            <button type="button" className="btn btn-mini btn-ghost" onClick={() => setFeedback(null)}>
              Chiudi
            </button>
          </div>
        </div>
      )}

      {/* Quick Capture Bar */}
      <form className="lav-capture-card" onSubmit={handleQuickCapture}>
        <div className="lav-capture-row">
          <div className="lav-kind-switch" role="group" aria-label="Tipologia elemento">
            <button
              type="button"
              className={`chip ${capKind === 'task' ? 'active' : ''}`}
              onClick={() => setCapKind('task')}
            >
              Task
            </button>
            <button
              type="button"
              className={`chip ${capKind === 'event' ? 'active' : ''}`}
              onClick={() => setCapKind('event')}
            >
              Evento
            </button>
            <button
              type="button"
              className={`chip ${capKind === 'reminder' ? 'active' : ''}`}
              onClick={() => setCapKind('reminder')}
            >
              Promemoria
            </button>
          </div>

          <input
            type="text"
            className="form-control lav-cap-title"
            maxLength={180}
            required
            placeholder={
              capKind === 'event'
                ? 'Nuovo appuntamento o riunione...'
                : capKind === 'reminder'
                ? 'Promemoria rapido o scadenza da non dimenticare...'
                : 'Nuova task operativa da completare oggi...'
            }
            value={capTitle}
            onChange={(e) => setCapTitle(e.target.value)}
          />

          {capKind === 'event' && (
            <div className="lav-time-pair">
              <input type="time" className="form-control" value={capStart} onChange={(e) => setCapStart(e.target.value)} aria-label="Ora inizio" />
              <input type="time" className="form-control" value={capEnd} onChange={(e) => setCapEnd(e.target.value)} aria-label="Ora fine" />
            </div>
          )}

          <select
            className="form-control lav-cap-select"
            value={capPriority}
            onChange={(e) => setCapPriority(e.target.value as BoardItemPriority)}
            aria-label="Priorità"
          >
            <option value="medium">Priorità Normale</option>
            <option value="high">Priorità Alta</option>
            <option value="low">Priorità Bassa</option>
          </select>

          <input
            type="text"
            className="form-control lav-cap-area"
            maxLength={60}
            placeholder="Area"
            value={capArea}
            onChange={(e) => setCapArea(e.target.value)}
            aria-label="Area operativa"
          />

          <button type="submit" className="btn btn-primary" disabled={capSaving}>
            <span>+ Aggiungi</span>
          </button>
        </div>
      </form>

      {/* Toolbar: Search + Google Workspace Daily Exports (Sheets, Docs, Gmail) */}
      <div className="lav-tools-strip">
        <div className="search-box" style={{ maxWidth: 300 }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" strokeWidth="2">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="search"
            placeholder="Filtra la lavagna..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        <div className="lav-google-actions">
          {!hasGoogleToken ? (
            <button type="button" className="btn btn-cloud btn-mini" onClick={handleGoogleSignIn}>
              Collega Google (Calendar · Tasks · Gmail · Sheets · Docs)
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-mini"
                onClick={() => loadGoogleLiveFeeds(selectedDate)}
                disabled={gLoading}
              >
                {gLoading ? 'Aggiornamento...' : 'Aggiorna Google'}
              </button>
              {allowedGoogle.has('sheets') && (
                <button type="button" className="btn btn-mini" onClick={requestExportBoardToSheets}>
                  Esporta Sheets
                </button>
              )}
              {allowedGoogle.has('docs') && (
                <button type="button" className="btn btn-mini" onClick={requestCreateDailyDocBrief}>
                  Verbale Docs
                </button>
              )}
              {allowedGoogle.has('gmail') && (
                <button type="button" className="btn btn-mini btn-cloud" onClick={requestSendDailyGmail}>
                  Invia Gmail
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* 3-COLUMN VISUAL OPERATIONAL BOARD */}
      <div className="lav-board-grid">
        {/* COLUMN 1: TIMELINE EVENTI */}
        <section className="lav-col" aria-label="Eventi del giorno">
          <div className="lav-col-header">
            <div className="lav-col-title-wrap">
              <span className="lav-col-icon is-secondary"><IconClock /></span>
              <h2>Agenda Eventi</h2>
            </div>
            <span className="lav-col-count">{dayEvents.length + gcalEvents.length}</span>
          </div>

          {itemsLoading ? (
            <div className="lav-empty">Caricamento eventi...</div>
          ) : dayEvents.length === 0 && gcalEvents.length === 0 ? (
            <div className="lav-empty">Nessun evento orario per questa giornata.</div>
          ) : (
            <div className="lav-card-stack">
              {dayEvents.map((ev) => (
                <article key={ev.id} className={`lav-item ${ev.status === 'done' ? 'is-done' : ''}`}>
                  <div className="lav-item-top">
                    <span className="lav-time-tag">
                      {ev.startTime ? `${ev.startTime}${ev.endTime ? ' – ' + ev.endTime : ''}` : 'Tutto il giorno'}
                    </span>
                    <div className="lav-item-ops">
                      <button type="button" className="lav-text-btn" onClick={() => cycleItemStatus(ev)}>
                        {ev.status === 'done' ? 'Riapri' : 'Fatto'}
                      </button>
                      <button type="button" className="lav-text-btn" onClick={() => openEditDrawer(ev)}>
                        Modifica
                      </button>
                    </div>
                  </div>
                  <div className="lav-item-title">{ev.title}</div>
                  <div className="lav-item-meta">
                    <span>{ev.area}</span>
                    {ev.priority === 'high' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="lav-prio-high">Priorità alta</span>
                      </>
                    )}
                  </div>
                  {ev.notes && <p className="lav-item-notes">{ev.notes}</p>}
                </article>
              ))}

              {gcalEvents.map((gev) => (
                <article key={`gcal_${gev.id}`} className="lav-item is-external">
                  <div className="lav-item-top">
                    <span className="lav-time-tag">{gev.timeLabel}</span>
                    <div className="lav-item-ops">
                      <button
                        type="button"
                        className="lav-text-btn"
                        onClick={() =>
                          createBoardItem({
                            kind: 'event',
                            title: gev.summary,
                            dateIso: selectedDate,
                            startTime: gev.startTime,
                            endTime: gev.endTime,
                            area: 'Google Calendar',
                            sourceRef: `gcal_${gev.id}`,
                          }).then(() => notify('Evento Google fissato sulla lavagna.'))
                        }
                      >
                        + Lavagna
                      </button>
                      {gev.htmlLink && (
                        <a href={gev.htmlLink} target="_blank" rel="noopener noreferrer" className="lav-text-btn">
                          Apri
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="lav-item-title">{gev.summary}</div>
                  <div className="lav-item-meta">
                    <span>Google Calendar</span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* COLUMN 2: TASK OPERATIVE */}
        <section className="lav-col" aria-label="Task operative">
          <div className="lav-col-header">
            <div className="lav-col-title-wrap">
              <span className="lav-col-icon is-secondary"><IconCheckSquare /></span>
              <h2>Task Operative</h2>
            </div>
            <span className="lav-col-count">{dayTasks.length}</span>
          </div>

          <div className="lav-sub-filters">
            {(['all', 'todo', 'doing', 'done'] as const).map((st) => (
              <button
                key={st}
                type="button"
                className={`lav-mini-tab ${taskStatusFilter === st ? 'active' : ''}`}
                onClick={() => setTaskStatusFilter(st)}
              >
                {st === 'all' ? 'Tutte' : STATUS_LABELS[st]}
              </button>
            ))}
          </div>

          {itemsLoading ? (
            <div className="lav-empty">Caricamento task...</div>
          ) : dayTasks.length === 0 && gtasks.length === 0 ? (
            <div className="lav-empty">Nessuna task in questa vista. Aggiungine una dalla barra in alto.</div>
          ) : (
            <div className="lav-card-stack">
              {dayTasks.map((tk) => (
                <article key={tk.id} className={`lav-item ${tk.status === 'done' ? 'is-done' : ''}`}>
                  <div className="lav-task-row">
                    <button
                      type="button"
                      className={`lav-status-box is-${tk.status}`}
                      onClick={() => cycleItemStatus(tk)}
                      title={`Stato: ${STATUS_LABELS[tk.status]} (clicca per avanzare)`}
                      aria-label={`Avanza stato task ${tk.title}`}
                    >
                      {tk.status === 'done' ? '✓' : tk.status === 'doing' ? '•' : ''}
                    </button>
                    <div className="lav-task-body">
                      <div className="lav-item-title">{tk.title}</div>
                      <div className="lav-item-meta">
                        <span className={`lav-state-label is-${tk.status}`}>{STATUS_LABELS[tk.status]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{tk.area}</span>
                        {tk.priority === 'high' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="lav-prio-high">Alta</span>
                          </>
                        )}
                      </div>
                      {tk.notes && <p className="lav-item-notes">{tk.notes}</p>}
                    </div>
                    <button type="button" className="lav-text-btn" onClick={() => openEditDrawer(tk)}>
                      Modifica
                    </button>
                  </div>
                </article>
              ))}

              {gtasks.length > 0 && (
                <div className="lav-ext-section">
                  <div className="lav-ext-heading">Da Google Tasks ({gtasks.length})</div>
                  {gtasks.slice(0, 5).map((gt) => (
                    <div key={`gt_${gt.id}`} className="lav-ext-row">
                      <div className="lav-ext-info">
                        <strong>{gt.title}</strong>
                        {gt.dueIso && <span>Scadenza {gt.dueIso}</span>}
                      </div>
                      <button
                        type="button"
                        className="lav-text-btn"
                        onClick={() =>
                          createBoardItem({
                            kind: 'task',
                            title: gt.title,
                            notes: gt.notes,
                            dateIso: selectedDate,
                            area: 'Google Tasks',
                            sourceRef: `gtask_${gt.id}`,
                          }).then(() => notify('Attività importata nella lavagna.'))
                        }
                      >
                        + Lavagna
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* COLUMN 3: PROMEMORIA & GMAIL */}
        <section className="lav-col" aria-label="Promemoria e posta prioritaria">
          <div className="lav-col-header">
            <div className="lav-col-title-wrap">
              <span className="lav-col-icon is-primary"><IconBell /></span>
              <h2>Promemoria & Segnali</h2>
            </div>
            <span className="lav-col-count">{dayReminders.length}</span>
          </div>

          {dayReminders.length === 0 ? (
            <div className="lav-empty">Nessun promemoria aperto.</div>
          ) : (
            <div className="lav-card-stack">
              {dayReminders.map((rm) => {
                const isOverdue = rm.dateIso < selectedDate && rm.status !== 'done';
                return (
                  <article key={rm.id} className={`lav-item ${rm.status === 'done' ? 'is-done' : ''}`}>
                    <div className="lav-item-top">
                      <span className={isOverdue ? 'lav-prio-high' : 'lav-muted'} style={{ fontSize: '0.76rem', fontWeight: 600 }}>
                        {isOverdue ? `In sospeso dal ${rm.dateIso}` : rm.area}
                      </span>
                      <div className="lav-item-ops">
                        <button type="button" className="lav-text-btn" onClick={() => cycleItemStatus(rm)}>
                          {rm.status === 'done' ? 'Riapri' : 'Fatto'}
                        </button>
                        <button type="button" className="lav-text-btn" onClick={() => openEditDrawer(rm)}>
                          Modifica
                        </button>
                      </div>
                    </div>
                    <div className="lav-item-title">{rm.title}</div>
                    {rm.notes && <p className="lav-item-notes">{rm.notes}</p>}
                  </article>
                );
              })}
            </div>
          )}

          {/* Live Gmail Inbox Feed */}
          {allowedGoogle.has('gmail') && (
            <div className="lav-ext-section" style={{ marginTop: 18 }}>
              <div className="lav-ext-heading">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <IconMail /> Gmail Recenti
                </span>
              </div>
              {!hasGoogleToken ? (
                <p className="lav-muted" style={{ fontSize: '0.8rem' }}>
                  Collega Google Workspace per vedere le email in arrivo e trasformarle in task o promemoria.
                </p>
              ) : gmailMsgs.length === 0 ? (
                <p className="lav-muted" style={{ fontSize: '0.8rem' }}>Nessun messaggio recente trovato in posta in arrivo.</p>
              ) : (
                <div className="lav-card-stack" style={{ marginTop: 8 }}>
                  {gmailMsgs.map((msg) => (
                    <div key={msg.id} className="lav-ext-row">
                      <div className="lav-ext-info">
                        <strong>{msg.subject}</strong>
                        <span>{msg.from}</span>
                      </div>
                      <button
                        type="button"
                        className="lav-text-btn"
                        onClick={() =>
                          createBoardItem({
                            kind: 'reminder',
                            title: `Email: ${msg.subject}`,
                            notes: `Da: ${msg.from} — ${msg.snippet}`,
                            dateIso: selectedDate,
                            priority: 'medium',
                            area: 'Gmail',
                            sourceRef: `gmail_${msg.id}`,
                          }).then(() => notify('Email trasformata in promemoria sulla lavagna.'))
                        }
                      >
                        + Promemoria
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Edit Drawer */}
      {editingItem && (
        <div
          className="drawer-overlay open"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget) setEditingItem(null); }}
        >
          <div className="side-sheet">
            <div>
              <div className="sheet-header">
                <h2>Modifica Elemento</h2>
                <button type="button" className="btn btn-mini" onClick={() => setEditingItem(null)}>Chiudi</button>
              </div>
              <form onSubmit={handleSaveEdit}>
                <div className="form-group">
                  <label htmlFor="edTitle">Titolo</label>
                  <input id="edTitle" type="text" className="form-control" maxLength={180} required value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
                </div>
                <div className="form-grid" style={{ marginTop: 0, marginBottom: 14 }}>
                  <div className="form-group">
                    <label htmlFor="edKind">Tipologia</label>
                    <select id="edKind" className="form-control" value={editKind} onChange={(e) => setEditKind(e.target.value as BoardItemKind)}>
                      <option value="task">Task</option>
                      <option value="event">Evento</option>
                      <option value="reminder">Promemoria</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="edDate">Data</label>
                    <input id="edDate" type="date" className="form-control" required value={editDate} onChange={(e) => setEditDate(e.target.value)} />
                  </div>
                </div>
                {editKind === 'event' && (
                  <div className="form-grid" style={{ marginTop: 0, marginBottom: 14 }}>
                    <div className="form-group">
                      <label htmlFor="edStart">Ora Inizio</label>
                      <input id="edStart" type="time" className="form-control" value={editStart} onChange={(e) => setEditStart(e.target.value)} />
                    </div>
                    <div className="form-group">
                      <label htmlFor="edEnd">Ora Fine</label>
                      <input id="edEnd" type="time" className="form-control" value={editEnd} onChange={(e) => setEditEnd(e.target.value)} />
                    </div>
                  </div>
                )}
                <div className="form-grid" style={{ marginTop: 0, marginBottom: 14 }}>
                  <div className="form-group">
                    <label htmlFor="edStatus">Stato</label>
                    <select id="edStatus" className="form-control" value={editStatus} onChange={(e) => setEditStatus(e.target.value as BoardItemStatus)}>
                      <option value="todo">Da fare</option>
                      <option value="doing">In corso</option>
                      <option value="done">Completato</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="edPrio">Priorità</label>
                    <select id="edPrio" className="form-control" value={editPriority} onChange={(e) => setEditPriority(e.target.value as BoardItemPriority)}>
                      <option value="low">Bassa</option>
                      <option value="medium">Normale</option>
                      <option value="high">Alta</option>
                    </select>
                  </div>
                </div>
                <div className="form-group">
                  <label htmlFor="edArea">Area</label>
                  <input id="edArea" type="text" className="form-control" maxLength={60} value={editArea} onChange={(e) => setEditArea(e.target.value)} />
                </div>
                <div className="form-group">
                  <label htmlFor="edNotes">Note</label>
                  <textarea id="edNotes" className="form-control" rows={3} maxLength={1200} value={editNotes} onChange={(e) => setEditNotes(e.target.value)} />
                </div>
                <button type="submit" className="btn btn-primary" style={{ width: '100%' }}>
                  <span>Salva Modifiche</span>
                </button>
              </form>
            </div>
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--color-border)' }}>
              <button
                type="button"
                className="btn"
                style={{ width: '100%', color: 'var(--color-primary)' }}
                onClick={() => handleDeleteItem(editingItem)}
              >
                Elimina dalla lavagna
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Google Workspace Writes */}
      {confirmModal && (
        <div
          className="lav-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget && !confirmBusy) setConfirmModal(null); }}
        >
          <div className="lav-modal-card">
            <h3>{confirmModal.title}</h3>
            <p className="lav-muted" style={{ marginTop: 6, marginBottom: 14 }}>{confirmModal.description}</p>
            <ul className="lav-modal-details">
              {confirmModal.details.map((d, idx) => <li key={idx}>{d}</li>)}
            </ul>
            <div className="lav-modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setConfirmModal(null)} disabled={confirmBusy}>
                Annulla
              </button>
              <button type="button" className="btn btn-primary" onClick={executeConfirm} disabled={confirmBusy}>
                <span>{confirmBusy ? 'Operazione in corso...' : confirmModal.confirmLabel}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function mount() {
  const el = document.getElementById('lavagnaRoot');
  if (!el) return;
  createRoot(el).render(
    <BoardErrorBoundary>
      <LavagnaOperativaApp />
    </BoardErrorBoundary>
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mount);
} else {
  mount();
}
