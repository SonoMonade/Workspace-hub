import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  auth,
  createGoogleDocBrief,
  createGoogleSheetReport,
  db,
  generateSafeId,
  getWorkspaceAccessToken,
  GOOGLE_INTEGRATIONS,
  handleFirestoreError,
  HUB_MODULES,
  isSuperAdminEmail,
  normalizeHexColor,
  OperationType,
  sendGmailEmail,
  signInWithGoogle,
  signOutAccount,
  type ClientWorkspaceDoc,
  type RegistrationRequestDoc,
  type WorkspaceStatus,
} from './firebase-client';

interface ConfirmState {
  title: string;
  description: string;
  details: string[];
  confirmLabel: string;
  destructive?: boolean;
  editableNoteLabel?: string;
  editableNoteValue?: string;
  onConfirm: (customNote?: string) => Promise<void>;
}

interface WorkspacePreset {
  id: string;
  label: string;
  hint: string;
  enabledModules: string[];
  googleIntegrations: string[];
  welcomeMessage: string;
}

const WORKSPACE_PRESETS: WorkspacePreset[] = [
  {
    id: 'essential',
    label: 'Essenziale',
    hint: 'Lavagna + Calendario',
    enabledModules: ['lavagna', 'calendario'],
    googleIntegrations: ['calendar', 'tasks', 'drive'],
    welcomeMessage: 'Benvenuto nella tua area operativa giornaliera: task, appuntamenti e promemoria in un unico posto.',
  },
  {
    id: 'business',
    label: 'Business & Finanza',
    hint: 'Operatività + Finanza + Preventivi',
    enabledModules: ['lavagna', 'calendario', 'finanza', 'preventivi'],
    googleIntegrations: ['calendar', 'tasks', 'drive', 'gmail', 'sheets', 'docs'],
    welcomeMessage: 'Benvenuto nel tuo spazio professionale personalizzato con lavagna operativa, calendario e controllo finanziario.',
  },
  {
    id: 'full',
    label: 'Suite Completa',
    hint: 'Tutti i moduli attivi',
    enabledModules: HUB_MODULES.map((m) => m.id),
    googleIntegrations: GOOGLE_INTEGRATIONS.map((g) => g.id),
    welcomeMessage: 'Benvenuto nella suite completa Workspace Hub configurata su misura per te.',
  },
];

const CURATED_PALETTES = [
  { name: 'Mattone & Petrolio', primary: '#B04A33', secondary: '#1D5C6B' },
  { name: 'Antracite & Salvia', primary: '#2F363B', secondary: '#3E6B5C' },
  { name: 'Blu Notte & Ocra', primary: '#1E3A5F', secondary: '#A96B28' },
  { name: 'Borgogna & Ardesia', primary: '#8C3346', secondary: '#3D5368' },
  { name: 'Foresta & Rame', primary: '#275948', secondary: '#9E5438' },
];

const DEFAULT_FORM = {
  clientName: '',
  clientEmail: '',
  workspaceTitle: '',
  welcomeMessage: WORKSPACE_PRESETS[1].welcomeMessage,
  brandPrimaryColor: '#B04A33',
  brandSecondaryColor: '#1D5C6B',
  enabledModules: [...WORKSPACE_PRESETS[1].enabledModules],
  googleIntegrations: [...WORKSPACE_PRESETS[1].googleIntegrations],
  status: 'active' as WorkspaceStatus,
  adminNotes: '',
};

const GoogleLogo = () => (
  <svg viewBox="0 0 48 48" width="18" height="18" style={{ display: 'block' }}>
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'Errore imprevisto' };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="adm-gate-card">
          <h2>Errore operativo</h2>
          <p className="adm-muted" style={{ marginTop: 8 }}>{this.state.message}</p>
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginTop: 16 }}
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            Riprova
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function AdminConsoleApp() {
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [checkingRole, setCheckingRole] = useState(true);
  const [hasGoogleToken, setHasGoogleToken] = useState(Boolean(getWorkspaceAccessToken()));

  const [workspaces, setWorkspaces] = useState<ClientWorkspaceDoc[]>([]);
  const [registrationRequests, setRegistrationRequests] = useState<RegistrationRequestDoc[]>([]);
  const [approvingReqUid, setApprovingReqUid] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | WorkspaceStatus>('all');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingWsId, setEditingWsId] = useState<string | null>(null);
  const [formState, setFormState] = useState(DEFAULT_FORM);
  const [titleManuallyEdited, setTitleManuallyEdited] = useState(false);
  const [activePresetId, setActivePresetId] = useState<string>('business');
  const [showAdvancedDrawer, setShowAdvancedDrawer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creatingOwn, setCreatingOwn] = useState(false);

  const [openMenuWsId, setOpenMenuWsId] = useState<string | null>(null);
  const [copiedWsId, setCopiedWsId] = useState<string | null>(null);
  const [justCreatedWs, setJustCreatedWs] = useState<ClientWorkspaceDoc | null>(null);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string; link?: string; linkLabel?: string } | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmNote, setConfirmNote] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);

  const copyTimerRef = useRef<number | null>(null);

  const notify = useCallback((text: string, type: 'ok' | 'err' = 'ok', link?: string, linkLabel?: string) => {
    setFeedback({ type, text, link, linkLabel });
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setAuthReady(true);
      setHasGoogleToken(Boolean(getWorkspaceAccessToken()));
      if (!u) {
        setIsAdmin(false);
        setCheckingRole(false);
        setWorkspaces([]);
        return;
      }
      setCheckingRole(true);
      try {
        if (isSuperAdminEmail(u.email) && u.emailVerified) {
          setIsAdmin(true);
        } else {
          const snap = await getDoc(doc(db, 'admins', u.uid));
          setIsAdmin(snap.exists());
        }
      } catch {
        setIsAdmin(false);
      } finally {
        setCheckingRole(false);
      }
    });
    return () => unsub();
  }, []);

  // Close menus / overlays on Escape and click-outside
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmState && !confirmBusy) {
          setConfirmState(null);
        } else if (openMenuWsId) {
          setOpenMenuWsId(null);
        } else if (drawerOpen && !saving) {
          setDrawerOpen(false);
        }
      }
    };
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (openMenuWsId && target && !target.closest('.adm-menu-wrap')) {
        setOpenMenuWsId(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onDocClick);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onDocClick);
    };
  }, [confirmBusy, confirmState, drawerOpen, openMenuWsId, saving]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Real-time listener on /workspaces (admin only, bounded with limit)
  useEffect(() => {
    if (!authReady || !user || !isAdmin) return;
    setLoadingList(true);
    const path = 'workspaces';
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(80));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: ClientWorkspaceDoc[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ClientWorkspaceDoc, 'id'>),
        }));
        setWorkspaces(rows);
        setLoadingList(false);
      },
      (err) => {
        setLoadingList(false);
        try {
          handleFirestoreError(err, OperationType.LIST, path);
        } catch (wrapped) {
          notify(wrapped instanceof Error ? wrapped.message : 'Errore lettura workspaces', 'err');
        }
      }
    );
    return () => unsub();
  }, [authReady, isAdmin, notify, user]);

  // Real-time listener on /registrationRequests (admin only, bounded with limit)
  useEffect(() => {
    if (!authReady || !user || !isAdmin) {
      setRegistrationRequests([]);
      return;
    }
    const path = 'registrationRequests';
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(40));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: RegistrationRequestDoc[] = snap.docs.map((d) => ({
          ...(d.data() as RegistrationRequestDoc),
          uid: d.id,
        }));
        setRegistrationRequests(rows);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, path);
        } catch {
          // Non-blocking
        }
      }
    );
    return () => unsub();
  }, [authReady, isAdmin, user]);

  const handleSignIn = async () => {
    setFeedback(null);
    try {
      const { accessToken } = await signInWithGoogle(true);
      setHasGoogleToken(Boolean(accessToken));
      if (accessToken) {
        notify('Account Google collegato: Gmail, Sheets e Docs pronti all’uso.');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Accesso Google annullato', 'err');
    }
  };

  const ensureGoogleTokenOrPrompt = async (): Promise<boolean> => {
    if (getWorkspaceAccessToken()) return true;
    try {
      const { accessToken } = await signInWithGoogle(true);
      setHasGoogleToken(Boolean(accessToken));
      return Boolean(accessToken);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Autorizzazione Google necessaria per questa azione', 'err');
      return false;
    }
  };

  const applyPreset = (preset: WorkspacePreset) => {
    setActivePresetId(preset.id);
    setFormState((prev) => ({
      ...prev,
      enabledModules: [...preset.enabledModules],
      googleIntegrations: [...preset.googleIntegrations],
      welcomeMessage: preset.welcomeMessage,
    }));
  };

  const openCreateDrawer = () => {
    setEditingWsId(null);
    setApprovingReqUid(null);
    setTitleManuallyEdited(false);
    setActivePresetId('business');
    setShowAdvancedDrawer(false);
    setFormState({ ...DEFAULT_FORM });
    setDrawerOpen(true);
  };

  const openApproveRegistrationDrawer = (req: RegistrationRequestDoc) => {
    const preset = WORKSPACE_PRESETS.find((p) => p.id === req.requestedPreset) || WORKSPACE_PRESETS[1];
    const displayName = req.organization || req.fullName;
    setEditingWsId(null);
    setApprovingReqUid(req.uid);
    setTitleManuallyEdited(false);
    setActivePresetId(preset.id);
    setShowAdvancedDrawer(false);
    setFormState({
      ...DEFAULT_FORM,
      clientName: displayName,
      clientEmail: req.email,
      workspaceTitle: `${displayName} — Workspace`,
      welcomeMessage: preset.welcomeMessage,
      enabledModules: [...preset.enabledModules],
      googleIntegrations: [...preset.googleIntegrations],
      adminNotes: req.notes ? `Richiesta iscrizione: ${req.notes}` : `Iscritto come ${req.fullName}`,
    });
    setDrawerOpen(true);
  };

  const handleRejectRegistration = async (req: RegistrationRequestDoc) => {
    const path = `registrationRequests/${req.uid}`;
    try {
      await updateDoc(doc(db, 'registrationRequests', req.uid), {
        status: 'rejected',
        updatedAt: serverTimestamp(),
      });
      notify(`Richiesta di ${req.fullName} archiviata.`);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore aggiornamento richiesta', 'err');
      }
    }
  };

  const openEditDrawer = (ws: ClientWorkspaceDoc) => {
    setOpenMenuWsId(null);
    setApprovingReqUid(null);
    setEditingWsId(ws.id);
    setTitleManuallyEdited(true);
    setActivePresetId('custom');
    setShowAdvancedDrawer(true);
    setFormState({
      clientName: ws.clientName,
      clientEmail: ws.clientEmail,
      workspaceTitle: ws.workspaceTitle,
      welcomeMessage: ws.welcomeMessage || '',
      brandPrimaryColor: ws.brandPrimaryColor || '#B04A33',
      brandSecondaryColor: ws.brandSecondaryColor || '#1D5C6B',
      enabledModules: Array.isArray(ws.enabledModules) ? [...ws.enabledModules] : ['lavagna'],
      googleIntegrations: Array.isArray(ws.googleIntegrations) ? [...ws.googleIntegrations] : [],
      status: ws.status || 'active',
      adminNotes: ws.adminNotes || '',
    });
    setDrawerOpen(true);
  };

  // True 1-click self workspace bootstrap for the admin
  const handleCreateOwnWorkspaceInstant = async () => {
    if (!user || !user.email) return;
    setCreatingOwn(true);
    setFeedback(null);
    const wsId = generateSafeId('ws');
    const path = `workspaces/${wsId}`;
    const payload = {
      clientName: (user.displayName || 'Amministratore').slice(0, 120),
      clientEmail: user.email.toLowerCase().slice(0, 200),
      workspaceTitle: 'Workspace Operativo Principale',
      welcomeMessage: 'Lavagna operativa giornaliera e suite completa degli strumenti.',
      brandPrimaryColor: '#B04A33',
      brandSecondaryColor: '#1D5C6B',
      enabledModules: HUB_MODULES.map((m) => m.id).slice(0, 12),
      googleIntegrations: GOOGLE_INTEGRATIONS.map((g) => g.id).slice(0, 6),
      status: 'active' as WorkspaceStatus,
      adminNotes: 'Profilo principale del proprietario.',
      ownerUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'workspaces', wsId), payload);
      notify(
        'Il tuo Workspace Operativo è pronto.',
        'ok',
        `./lavagna.html?workspace=${encodeURIComponent(wsId)}`,
        'Apri la tua Lavagna'
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore creazione workspace personale', 'err');
      }
    } finally {
      setCreatingOwn(false);
    }
  };

  const toggleModule = (modId: string) => {
    setActivePresetId('custom');
    setFormState((prev) => {
      const exists = prev.enabledModules.includes(modId);
      const next = exists
        ? prev.enabledModules.filter((m) => m !== modId)
        : [...prev.enabledModules, modId];
      return { ...prev, enabledModules: next.slice(0, 12) };
    });
  };

  const toggleGoogleIntegration = (intId: string) => {
    setActivePresetId('custom');
    setFormState((prev) => {
      const exists = prev.googleIntegrations.includes(intId);
      const next = exists
        ? prev.googleIntegrations.filter((i) => i !== intId)
        : [...prev.googleIntegrations, intId];
      return { ...prev, googleIntegrations: next.slice(0, 6) };
    });
  };

  const handleClientNameChange = (val: string) => {
    setFormState((prev) => {
      const next = { ...prev, clientName: val };
      if (!editingWsId && !titleManuallyEdited) {
        const trimmed = val.trim();
        next.workspaceTitle = trimmed ? `${trimmed} — Workspace` : '';
      }
      return next;
    });
  };

  const handleSaveWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const clientName = formState.clientName.trim().slice(0, 120);
    const clientEmail = formState.clientEmail.trim().toLowerCase().slice(0, 200);
    const workspaceTitle = (formState.workspaceTitle.trim() || `${clientName} — Workspace`).slice(0, 120);
    if (!clientName || !clientEmail) {
      notify('Inserisci almeno nome cliente ed email Google di accesso.', 'err');
      return;
    }

    setSaving(true);
    setFeedback(null);
    const wsId = editingWsId || generateSafeId('ws');
    const path = `workspaces/${wsId}`;
    const cleanPayload = {
      clientName,
      clientEmail,
      workspaceTitle,
      welcomeMessage: formState.welcomeMessage.trim().slice(0, 320),
      brandPrimaryColor: normalizeHexColor(formState.brandPrimaryColor, '#B04A33'),
      brandSecondaryColor: normalizeHexColor(formState.brandSecondaryColor, '#1D5C6B'),
      enabledModules: formState.enabledModules.length > 0 ? formState.enabledModules.slice(0, 12) : ['lavagna'],
      googleIntegrations: formState.googleIntegrations.slice(0, 6),
      status: formState.status,
      adminNotes: formState.adminNotes.trim().slice(0, 1000),
    };

    try {
      if (editingWsId) {
        await updateDoc(doc(db, 'workspaces', wsId), {
          ...cleanPayload,
          updatedAt: serverTimestamp(),
        });
        notify(`Profilo "${workspaceTitle}" aggiornato.`);
      } else {
        await setDoc(doc(db, 'workspaces', wsId), {
          ...cleanPayload,
          ownerUid: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (approvingReqUid) {
          try {
            await updateDoc(doc(db, 'registrationRequests', approvingReqUid), {
              status: 'approved',
              updatedAt: serverTimestamp(),
            });
          } catch {
            // Non-blocking if request was already updated
          }
          setApprovingReqUid(null);
        }
        setJustCreatedWs({
          id: wsId,
          ...cleanPayload,
          ownerUid: user.uid,
        });
      }
      setDrawerOpen(false);
    } catch (err) {
      try {
        handleFirestoreError(err, editingWsId ? OperationType.UPDATE : OperationType.CREATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore nel salvataggio workspace', 'err');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleQuickStatusChange = async (ws: ClientWorkspaceDoc, nextStatus: WorkspaceStatus) => {
    setOpenMenuWsId(null);
    const path = `workspaces/${ws.id}`;
    try {
      await updateDoc(doc(db, 'workspaces', ws.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      notify(
        nextStatus === 'active'
          ? `Accesso riattivato per ${ws.clientName}.`
          : `Accesso sospeso per ${ws.clientName}.`
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, path);
      } catch (wrapped) {
        notify(wrapped instanceof Error ? wrapped.message : 'Errore cambio stato', 'err');
      }
    }
  };

  const requestDeleteWorkspace = (ws: ClientWorkspaceDoc) => {
    setOpenMenuWsId(null);
    setConfirmNote('');
    setConfirmState({
      title: 'Eliminare questo profilo cliente?',
      description: 'Il cliente perderà immediatamente accesso alla configurazione personalizzata.',
      details: [`Cliente: ${ws.clientName}`, `Email: ${ws.clientEmail}`, `Workspace: ${ws.workspaceTitle}`],
      confirmLabel: 'Elimina profilo',
      destructive: true,
      onConfirm: async () => {
        const path = `workspaces/${ws.id}`;
        try {
          await deleteDoc(doc(db, 'workspaces', ws.id));
          if (justCreatedWs?.id === ws.id) setJustCreatedWs(null);
          notify(`Profilo "${ws.workspaceTitle}" eliminato.`);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, path);
        }
      },
    });
  };

  const buildClientUrl = (wsId: string, page: 'lavagna.html' | 'index.html' = 'lavagna.html') => {
    const base = window.location.origin + window.location.pathname.replace(/\/[^/]*$/, '/');
    return `${base}${page}?workspace=${encodeURIComponent(wsId)}`;
  };

  const handleCopyLink = async (ws: ClientWorkspaceDoc) => {
    const url = buildClientUrl(ws.id, 'lavagna.html');
    try {
      await navigator.clipboard.writeText(url);
      setCopiedWsId(ws.id);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedWsId(null), 2200);
    } catch {
      notify(`Link pronto: ${url}`);
    }
  };

  const requestSendInviteEmail = async (ws: ClientWorkspaceDoc) => {
    setOpenMenuWsId(null);
    const ok = await ensureGoogleTokenOrPrompt();
    if (!ok) return;
    const boardUrl = buildClientUrl(ws.id, 'lavagna.html');
    const hubUrl = buildClientUrl(ws.id, 'index.html');
    const modLabels = ws.enabledModules
      .map((id) => HUB_MODULES.find((m) => m.id === id)?.label || id)
      .join(', ');
    const subject = `Accesso al tuo spazio operativo — ${ws.workspaceTitle}`;
    const defaultIntro = ws.welcomeMessage || 'Il tuo spazio operativo personalizzato è pronto.';
    setConfirmNote(defaultIntro);

    setConfirmState({
      title: 'Invia invito di accesso via Gmail',
      description: 'Verrà inviata una email dal tuo account Gmail al cliente con il link diretto alla Lavagna.',
      details: [`Destinatario: ${ws.clientEmail}`, `Oggetto: ${subject}`, `Moduli attivi: ${modLabels}`],
      confirmLabel: 'Invia con Gmail',
      editableNoteLabel: 'Messaggio di accompagnamento nell’email',
      editableNoteValue: defaultIntro,
      onConfirm: async (customNote) => {
        const intro = (customNote ?? defaultIntro).trim() || defaultIntro;
        const body = [
          `Ciao ${ws.clientName},`,
          '',
          intro,
          '',
          `Lavagna Operativa Giornaliera: ${boardUrl}`,
          `Dashboard Hub completa: ${hubUrl}`,
          '',
          `Moduli abilitati per te: ${modLabels}`,
          '',
          `Accedi utilizzando il tuo account Google (${ws.clientEmail}).`,
        ].join('\n');
        await sendGmailEmail(ws.clientEmail, subject, body);
        notify(`Email di accesso inviata via Gmail a ${ws.clientEmail}.`);
      },
    });
  };

  const requestExportClientsSheet = async () => {
    const ok = await ensureGoogleTokenOrPrompt();
    if (!ok) return;
    const todayStr = new Date().toISOString().slice(0, 10);
    const title = `Registro Clienti Workspace Hub — ${todayStr}`;
    setConfirmNote('');
    setConfirmState({
      title: 'Esportare registro clienti su Google Sheets?',
      description: 'Verrà creato un nuovo foglio Google Sheets nel tuo Google Drive con tutti i clienti configurati.',
      details: [`Titolo file: ${title}`, `Clienti inclusi: ${workspaces.length}`],
      confirmLabel: 'Crea Google Sheet',
      onConfirm: async () => {
        const header = ['ID Workspace', 'Cliente', 'Email Accesso', 'Titolo Workspace', 'Stato', 'Moduli Attivi', 'Google Tools', 'Link Lavagna', 'Note Interne'];
        const rows = [
          header,
          ...workspaces.map((w) => [
            w.id,
            w.clientName,
            w.clientEmail,
            w.workspaceTitle,
            w.status,
            w.enabledModules.join(', '),
            w.googleIntegrations.join(', '),
            buildClientUrl(w.id, 'lavagna.html'),
            w.adminNotes || '',
          ]),
        ];
        const res = await createGoogleSheetReport(title, 'Clienti', rows);
        notify('Registro esportato su Google Sheets.', 'ok', res.spreadsheetUrl, 'Apri Google Sheet');
      },
    });
  };

  const requestCreateClientDocBrief = async (ws: ClientWorkspaceDoc) => {
    setOpenMenuWsId(null);
    const ok = await ensureGoogleTokenOrPrompt();
    if (!ok) return;
    const docTitle = `Scheda Consegna Workspace — ${ws.clientName}`;
    const modList = ws.enabledModules
      .map((id) => `- ${HUB_MODULES.find((m) => m.id === id)?.label || id}`)
      .join('\n');
    const googleList = ws.googleIntegrations
      .map((id) => `- ${GOOGLE_INTEGRATIONS.find((g) => g.id === id)?.label || id}`)
      .join('\n');
    const content = [
      `SCHEDA PRODOTTO PERSONALIZZATO: ${ws.workspaceTitle}`,
      `Cliente: ${ws.clientName} (${ws.clientEmail})`,
      `Stato accesso: ${ws.status.toUpperCase()}`,
      '',
      'MESSAGGIO DI BENVENUTO',
      ws.welcomeMessage || '—',
      '',
      'LINK DI ACCESSO DEDICATI',
      `Lavagna Operativa Giornaliera: ${buildClientUrl(ws.id, 'lavagna.html')}`,
      `Hub Completo: ${buildClientUrl(ws.id, 'index.html')}`,
      '',
      'MODULI ABILITATI',
      modList || '- Nessuno',
      '',
      'INTEGRAZIONI GOOGLE WORKSPACE',
      googleList || '- Nessuna',
      '',
      'IDENTITÀ VISIVA',
      `Colore Primario: ${ws.brandPrimaryColor} | Colore Secondario: ${ws.brandSecondaryColor}`,
      '',
      'NOTE OPERATIVE',
      ws.adminNotes || 'Nessuna nota aggiuntiva.',
    ].join('\n');

    setConfirmNote('');
    setConfirmState({
      title: 'Creare scheda di consegna in Google Docs?',
      description: 'Verrà generato un documento Google Docs pronto da condividere con il cliente.',
      details: [`Titolo documento: ${docTitle}`, `Cliente: ${ws.clientName}`],
      confirmLabel: 'Crea Google Doc',
      onConfirm: async () => {
        const res = await createGoogleDocBrief(docTitle, content);
        notify(`Scheda creata in Google Docs per ${ws.clientName}.`, 'ok', res.documentUrl, 'Apri Google Doc');
      },
    });
  };

  const executeConfirm = async () => {
    if (!confirmState) return;
    setConfirmBusy(true);
    try {
      await confirmState.onConfirm(confirmNote);
      setConfirmState(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Operazione non riuscita', 'err');
      setConfirmState(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const filteredWorkspaces = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workspaces.filter((ws) => {
      if (statusFilter !== 'all' && ws.status !== statusFilter) return false;
      if (!q) return true;
      return (
        ws.clientName.toLowerCase().includes(q) ||
        ws.clientEmail.toLowerCase().includes(q) ||
        ws.workspaceTitle.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, statusFilter, workspaces]);

  const kpis = useMemo(() => {
    const active = workspaces.filter((w) => w.status === 'active').length;
    const suspended = workspaces.filter((w) => w.status === 'suspended').length;
    const archived = workspaces.filter((w) => w.status === 'archived').length;
    return { total: workspaces.length, active, suspended, archived };
  }, [workspaces]);

  const hasOwnWorkspace = useMemo(
    () => Boolean(user?.email && workspaces.some((w) => w.clientEmail === user.email?.toLowerCase())),
    [user, workspaces]
  );

  const pendingRegistrations = useMemo(
    () => registrationRequests.filter((r) => r.status === 'pending'),
    [registrationRequests]
  );

  if (!authReady || checkingRole) {
    return <div className="adm-gate-card"><p className="adm-muted">Verifica credenziali amministratore...</p></div>;
  }

  if (!user) {
    return (
      <div className="adm-gate-card">
        <h1>Backend Gestione Clienti</h1>
        <p className="adm-muted" style={{ marginTop: 8, marginBottom: 20 }}>
          Area riservata al proprietario per creare spazi personalizzati, gestire accessi per email,
          attivare moduli su misura e inviare inviti con Gmail, Google Sheets e Google Docs.
        </p>
        <button type="button" className="gsi-material-button" onClick={handleSignIn}>
          <div className="gsi-material-button-content-wrapper">
            <div className="gsi-material-button-icon"><GoogleLogo /></div>
            <span className="gsi-material-button-contents">Accedi con Google come Amministratore</span>
          </div>
        </button>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="adm-gate-card">
        <h1>Accesso Riservato</h1>
        <p className="adm-muted" style={{ marginTop: 8, marginBottom: 18 }}>
          L’account <strong>{user.email}</strong> non dispone dei privilegi di amministrazione del backend.
          Puoi comunque accedere al tuo spazio personale dalla Lavagna Operativa.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <a href="./lavagna.html" className="btn btn-primary">Apri la mia Lavagna</a>
          <button type="button" className="btn" onClick={() => signOutAccount()}>Cambia account</button>
        </div>
      </div>
    );
  }

  const previewTitle = formState.workspaceTitle.trim() || (formState.clientName.trim() ? `${formState.clientName.trim()} — Workspace` : 'Anteprima Workspace Cliente');
  const previewPrimary = normalizeHexColor(formState.brandPrimaryColor, '#B04A33');
  const previewSecondary = normalizeHexColor(formState.brandSecondaryColor, '#1D5C6B');

  return (
    <div className="adm-shell">
      <div className="section-header">
        <div>
          <h1>Backend & Distribuzione Clienti</h1>
          <p>
            Crea profili personalizzati in pochi secondi, controlla gli accessi e consegna i link ai tuoi clienti.
            Connesso come <strong>{user.email}</strong>.
          </p>
        </div>
        <div className="adm-header-btns">
          <button
            type="button"
            className={`btn ${hasGoogleToken ? 'btn-ghost' : 'btn-cloud'}`}
            onClick={handleSignIn}
            title="Collega o aggiorna l'autorizzazione per Gmail, Sheets e Docs"
          >
            {hasGoogleToken ? 'Google collegato' : 'Collega Google'}
          </button>
          <button type="button" className="btn" onClick={requestExportClientsSheet} disabled={workspaces.length === 0}>
            Esporta Sheets
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreateDrawer}>
            <span>+ Nuovo Cliente</span>
          </button>
        </div>
      </div>

      {/* Post-creation instant delivery banner */}
      {justCreatedWs && (
        <div className="adm-delivery-card" role="status">
          <div className="adm-delivery-info">
            <div className="adm-delivery-title">
              Profilo pronto per <strong>{justCreatedWs.clientName}</strong>
            </div>
            <div className="adm-meta-line">
              <span>{justCreatedWs.workspaceTitle}</span>
              <span aria-hidden="true">·</span>
              <span>{justCreatedWs.clientEmail}</span>
              <span aria-hidden="true">·</span>
              <span>{justCreatedWs.enabledModules.length} moduli</span>
            </div>
          </div>
          <div className="adm-delivery-actions">
            <button type="button" className="btn btn-mini" onClick={() => handleCopyLink(justCreatedWs)}>
              {copiedWsId === justCreatedWs.id ? 'Link copiato ✓' : 'Copia Link'}
            </button>
            <button type="button" className="btn btn-mini btn-cloud" onClick={() => requestSendInviteEmail(justCreatedWs)}>
              Invia invito Gmail
            </button>
            <a href={`./lavagna.html?workspace=${encodeURIComponent(justCreatedWs.id)}`} className="btn btn-mini btn-primary">
              <span>Apri Lavagna</span>
            </a>
            <button type="button" className="btn btn-mini btn-ghost" onClick={() => setJustCreatedWs(null)}>
              Chiudi
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div className={`adm-banner ${feedback.type === 'err' ? 'is-err' : 'is-ok'}`} role="status">
          <span>{feedback.text}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {feedback.link && (
              <a href={feedback.link} target={feedback.link.startsWith('http') ? '_blank' : undefined} rel={feedback.link.startsWith('http') ? 'noopener noreferrer' : undefined} className="btn btn-mini">
                {feedback.linkLabel || 'Apri'}
              </a>
            )}
            <button type="button" className="btn btn-mini btn-ghost" onClick={() => setFeedback(null)}>
              Chiudi
            </button>
          </div>
        </div>
      )}

      {/* Interactive Filterable KPI Strip */}
      <div className="adm-kpi-strip" role="group" aria-label="Filtra clienti per stato">
        <button
          type="button"
          className={`adm-kpi-cell ${statusFilter === 'all' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter('all')}
        >
          <span className="adm-kpi-label">Tutti i clienti</span>
          <strong className="adm-kpi-val">{kpis.total}</strong>
        </button>
        <button
          type="button"
          className={`adm-kpi-cell ${statusFilter === 'active' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter('active')}
        >
          <span className="adm-kpi-label">Accessi attivi</span>
          <strong className="adm-kpi-val is-secondary">{kpis.active}</strong>
        </button>
        <button
          type="button"
          className={`adm-kpi-cell ${statusFilter === 'suspended' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter('suspended')}
        >
          <span className="adm-kpi-label">Sospesi</span>
          <strong className="adm-kpi-val is-primary">{kpis.suspended}</strong>
        </button>
        <button
          type="button"
          className={`adm-kpi-cell ${statusFilter === 'archived' ? 'is-selected' : ''}`}
          onClick={() => setStatusFilter('archived')}
        >
          <span className="adm-kpi-label">Archiviati</span>
          <strong className="adm-kpi-val">{kpis.archived}</strong>
        </button>
      </div>

      {!loadingList && !hasOwnWorkspace && (
        <div className="adm-quick-own">
          <div>
            <strong>Crea subito il tuo Workspace Operativo personale</strong>
            <p className="adm-muted">Attiva con un solo clic il tuo profilo completo con tutti i moduli e sincronizzazione cloud.</p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleCreateOwnWorkspaceInstant}
            disabled={creatingOwn}
          >
            <span>{creatingOwn ? 'Creazione...' : 'Attiva mio Workspace'}</span>
          </button>
        </div>
      )}

      {/* Pending Sign-Up Requests from Homepage */}
      {pendingRegistrations.length > 0 && (
        <section className="adm-requests-box" aria-label="Nuove richieste di iscrizione">
          <div className="adm-requests-head">
            <h2>Nuove richieste di iscrizione ({pendingRegistrations.length})</h2>
            <span className="adm-muted">Utenti registrati dalla schermata iniziale in attesa di attivazione</span>
          </div>
          <div className="adm-requests-list">
            {pendingRegistrations.map((req) => (
              <div key={req.uid} className="adm-request-row">
                <div className="adm-request-info">
                  <strong>{req.fullName}{req.organization ? ` · ${req.organization}` : ''}</strong>
                  <div className="adm-meta-line">
                    <span>{req.email}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Pacchetto:{' '}
                      {req.requestedPreset === 'essential'
                        ? 'Essenziale'
                        : req.requestedPreset === 'full'
                          ? 'Suite Completa'
                          : 'Business & Finanza'}
                    </span>
                  </div>
                  {req.notes && <p className="adm-note-preview">{req.notes}</p>}
                </div>
                <div className="adm-row-actions">
                  <button
                    type="button"
                    className="btn btn-mini btn-primary"
                    onClick={() => openApproveRegistrationDrawer(req)}
                  >
                    <span>Approva e Crea</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-mini btn-ghost"
                    onClick={() => handleRejectRegistration(req)}
                  >
                    Archivia
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Compact Search Bar */}
      <div className="adm-search-row">
        <div className="search-box">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" strokeWidth="2">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="search"
            placeholder="Cerca per cliente, email o nome workspace..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        {(searchQuery || statusFilter !== 'all') && (
          <button
            type="button"
            className="btn btn-mini btn-ghost"
            onClick={() => { setSearchQuery(''); setStatusFilter('all'); }}
          >
            Mostra tutti ({workspaces.length})
          </button>
        )}
      </div>

      {/* Client Workspaces List */}
      {loadingList ? (
        <div className="adm-table-wrap" aria-busy="true" aria-label="Caricamento profili clienti">
          {[0, 1, 2].map((i) => (
            <div key={i} className="adm-client-row adm-skeleton-row">
              <div className="adm-skeleton-block" style={{ width: '42%', height: 18 }} />
              <div className="adm-skeleton-block" style={{ width: '26%', height: 32 }} />
            </div>
          ))}
        </div>
      ) : filteredWorkspaces.length === 0 ? (
        <div className="adm-empty">
          <p>
            {workspaces.length === 0
              ? 'Nessun profilo cliente ancora configurato.'
              : 'Nessun profilo corrisponde ai filtri attuali.'}
          </p>
          <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} onClick={openCreateDrawer}>
            <span>+ Crea profilo cliente</span>
          </button>
        </div>
      ) : (
        <div className="adm-table-wrap">
          {filteredWorkspaces.map((ws) => {
            const isCopied = copiedWsId === ws.id;
            const isMenuOpen = openMenuWsId === ws.id;
            return (
              <article key={ws.id} className={`adm-client-row ${ws.status !== 'active' ? 'is-dimmed' : ''}`}>
                <div className="adm-client-main">
                  <div className="adm-swatch-pair" title={`Palette ${ws.brandPrimaryColor} / ${ws.brandSecondaryColor}`}>
                    <span style={{ backgroundColor: ws.brandPrimaryColor }} />
                    <span style={{ backgroundColor: ws.brandSecondaryColor }} />
                  </div>
                  <div className="adm-client-info">
                    <div className="adm-client-head">
                      <h3>{ws.workspaceTitle}</h3>
                      <span className={`adm-status-text is-${ws.status}`}>
                        {ws.status === 'active' ? 'Attivo' : ws.status === 'suspended' ? 'Sospeso' : 'Archiviato'}
                      </span>
                    </div>
                    <div className="adm-meta-line">
                      <span>{ws.clientName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{ws.clientEmail}</span>
                      <span aria-hidden="true">·</span>
                      <span>{ws.enabledModules.length} moduli</span>
                      <span aria-hidden="true">·</span>
                      <span>{ws.googleIntegrations.length} app Google</span>
                    </div>
                    {ws.adminNotes && <p className="adm-note-preview">{ws.adminNotes}</p>}
                  </div>
                </div>

                {/* Focused 3 Primary Controls + Grouped Overflow Menu */}
                <div className="adm-row-actions">
                  <a href={`./lavagna.html?workspace=${encodeURIComponent(ws.id)}`} className="btn btn-mini">
                    Apri Lavagna
                  </a>
                  <button
                    type="button"
                    className={`btn btn-mini ${isCopied ? 'is-copied-btn' : ''}`}
                    onClick={() => handleCopyLink(ws)}
                  >
                    {isCopied ? 'Copiato ✓' : 'Copia Link'}
                  </button>
                  <button type="button" className="btn btn-mini btn-ghost" onClick={() => openEditDrawer(ws)}>
                    Personalizza
                  </button>

                  <div className="adm-menu-wrap">
                    <button
                      type="button"
                      className="btn btn-mini btn-ghost"
                      aria-haspopup="menu"
                      aria-expanded={isMenuOpen}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenuWsId(isMenuOpen ? null : ws.id);
                      }}
                    >
                      Altro ▾
                    </button>
                    {isMenuOpen && (
                      <div className="adm-dropdown-menu" role="menu">
                        <a
                          href={`./index.html?workspace=${encodeURIComponent(ws.id)}`}
                          className="adm-dropdown-item"
                          role="menuitem"
                        >
                          Apri Hub completo
                        </a>
                        <button
                          type="button"
                          className="adm-dropdown-item"
                          role="menuitem"
                          onClick={() => requestSendInviteEmail(ws)}
                        >
                          Invia invito Gmail
                        </button>
                        <button
                          type="button"
                          className="adm-dropdown-item"
                          role="menuitem"
                          onClick={() => requestCreateClientDocBrief(ws)}
                        >
                          Crea scheda Google Docs
                        </button>
                        <div className="adm-dropdown-sep" role="separator" />
                        <button
                          type="button"
                          className="adm-dropdown-item"
                          role="menuitem"
                          onClick={() => handleQuickStatusChange(ws, ws.status === 'active' ? 'suspended' : 'active')}
                        >
                          {ws.status === 'active' ? 'Sospendi accesso' : 'Riattiva accesso'}
                        </button>
                        <button
                          type="button"
                          className="adm-dropdown-item is-danger"
                          role="menuitem"
                          onClick={() => requestDeleteWorkspace(ws)}
                        >
                          Elimina profilo
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Drawer: Streamlined Client Configurator with Presets & Live Preview */}
      {drawerOpen && (
        <div
          className="drawer-overlay open"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget && !saving) setDrawerOpen(false); }}
        >
          <div className="side-sheet" style={{ maxWidth: 540 }}>
            <div>
              <div className="sheet-header">
                <h2>{editingWsId ? 'Personalizza Profilo' : 'Nuovo Workspace Cliente'}</h2>
                <button type="button" className="btn btn-mini" onClick={() => setDrawerOpen(false)} disabled={saving}>
                  Chiudi
                </button>
              </div>

              {/* Live Brand Header Preview */}
              <div className="adm-preview-card" aria-label="Anteprima testata cliente">
                <div className="adm-preview-top">
                  <span className="adm-preview-mark" style={{ backgroundColor: previewPrimary }}>W</span>
                  <div className="adm-preview-text">
                    <strong>{previewTitle}</strong>
                    <span>
                      {formState.enabledModules.length} moduli · {formState.googleIntegrations.length} app Google
                    </span>
                  </div>
                  <span className="adm-preview-accent" style={{ color: previewSecondary }}>
                    {formState.status === 'active' ? 'Attivo' : formState.status === 'suspended' ? 'Sospeso' : 'Archiviato'}
                  </span>
                </div>
              </div>

              <form onSubmit={handleSaveWorkspace}>
                {/* Step 1: Core Identity (Always visible) */}
                <div className="form-grid" style={{ marginTop: 0, marginBottom: 14 }}>
                  <div className="form-group">
                    <label htmlFor="admClientName">Nome Cliente / Studio</label>
                    <input
                      id="admClientName"
                      type="text"
                      className="form-control"
                      maxLength={120}
                      required
                      autoFocus
                      placeholder="Es. Studio Bianchi"
                      value={formState.clientName}
                      onChange={(e) => handleClientNameChange(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="admClientEmail">Email Google di Accesso</label>
                    <input
                      id="admClientEmail"
                      type="email"
                      className="form-control"
                      maxLength={200}
                      required
                      placeholder="cliente@gmail.com"
                      value={formState.clientEmail}
                      onChange={(e) => setFormState((s) => ({ ...s, clientEmail: e.target.value }))}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="admWsTitle">Titolo del Prodotto</label>
                  <input
                    id="admWsTitle"
                    type="text"
                    className="form-control"
                    maxLength={120}
                    required
                    placeholder="Es. Studio Bianchi — Workspace"
                    value={formState.workspaceTitle}
                    onChange={(e) => {
                      setTitleManuallyEdited(true);
                      setFormState((s) => ({ ...s, workspaceTitle: e.target.value }));
                    }}
                  />
                </div>

                {/* Step 2: 1-Click Preset Selector */}
                <div className="form-group">
                  <label>Pacchetto rapido</label>
                  <div className="adm-preset-grid" role="group" aria-label="Seleziona pacchetto moduli">
                    {WORKSPACE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={`adm-preset-btn ${activePresetId === preset.id ? 'is-active' : ''}`}
                        onClick={() => applyPreset(preset)}
                      >
                        <strong>{preset.label}</strong>
                        <span>{preset.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Step 3: Modules Grid */}
                <div className="form-group">
                  <label>Moduli abilitati ({formState.enabledModules.length})</label>
                  <div className="adm-check-grid">
                    {HUB_MODULES.map((mod) => {
                      const active = formState.enabledModules.includes(mod.id);
                      return (
                        <label key={mod.id} className={`adm-check-item ${active ? 'is-checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={() => toggleModule(mod.id)}
                          />
                          <span>{mod.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Progressive Disclosure Toggle for Brand, Google Apps, Status & Notes */}
                <button
                  type="button"
                  className="adm-advanced-toggle"
                  aria-expanded={showAdvancedDrawer}
                  onClick={() => setShowAdvancedDrawer((v) => !v)}
                >
                  <span>
                    {showAdvancedDrawer
                      ? 'Nascondi personalizzazione avanzata'
                      : 'Personalizza colori, app Google, messaggio e note'}
                  </span>
                  <span aria-hidden="true">{showAdvancedDrawer ? '▴' : '▾'}</span>
                </button>

                {showAdvancedDrawer && (
                  <div className="adm-advanced-panel">
                    <div className="form-group">
                      <label>Palette rapida</label>
                      <div className="adm-palette-row">
                        {CURATED_PALETTES.map((pal) => {
                          const isCurrent =
                            formState.brandPrimaryColor.toLowerCase() === pal.primary.toLowerCase() &&
                            formState.brandSecondaryColor.toLowerCase() === pal.secondary.toLowerCase();
                          return (
                            <button
                              key={pal.name}
                              type="button"
                              className={`adm-palette-btn ${isCurrent ? 'is-active' : ''}`}
                              title={pal.name}
                              onClick={() =>
                                setFormState((s) => ({
                                  ...s,
                                  brandPrimaryColor: pal.primary,
                                  brandSecondaryColor: pal.secondary,
                                }))
                              }
                            >
                              <span style={{ backgroundColor: pal.primary }} />
                              <span style={{ backgroundColor: pal.secondary }} />
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="form-grid" style={{ marginTop: 0, marginBottom: 14 }}>
                      <div className="form-group">
                        <label htmlFor="admColor1">Colore Primario</label>
                        <div className="adm-color-input">
                          <input
                            id="admColor1"
                            type="color"
                            value={previewPrimary}
                            onChange={(e) => setFormState((s) => ({ ...s, brandPrimaryColor: e.target.value }))}
                          />
                          <input
                            type="text"
                            className="form-control"
                            maxLength={7}
                            value={formState.brandPrimaryColor}
                            onChange={(e) => setFormState((s) => ({ ...s, brandPrimaryColor: e.target.value }))}
                          />
                        </div>
                      </div>
                      <div className="form-group">
                        <label htmlFor="admColor2">Colore Secondario</label>
                        <div className="adm-color-input">
                          <input
                            id="admColor2"
                            type="color"
                            value={previewSecondary}
                            onChange={(e) => setFormState((s) => ({ ...s, brandSecondaryColor: e.target.value }))}
                          />
                          <input
                            type="text"
                            className="form-control"
                            maxLength={7}
                            value={formState.brandSecondaryColor}
                            onChange={(e) => setFormState((s) => ({ ...s, brandSecondaryColor: e.target.value }))}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="form-group">
                      <label htmlFor="admWelcome">Messaggio di Benvenuto</label>
                      <textarea
                        id="admWelcome"
                        className="form-control"
                        rows={2}
                        maxLength={320}
                        value={formState.welcomeMessage}
                        onChange={(e) => setFormState((s) => ({ ...s, welcomeMessage: e.target.value }))}
                      />
                    </div>

                    <div className="form-group">
                      <label>Integrazioni Google Workspace ({formState.googleIntegrations.length})</label>
                      <div className="adm-check-grid is-compact">
                        {GOOGLE_INTEGRATIONS.map((g) => {
                          const active = formState.googleIntegrations.includes(g.id);
                          return (
                            <label key={g.id} className={`adm-check-item ${active ? 'is-checked' : ''}`}>
                              <input
                                type="checkbox"
                                checked={active}
                                onChange={() => toggleGoogleIntegration(g.id)}
                              />
                              <span>{g.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div className="form-group">
                      <label htmlFor="admStatus">Stato Accesso</label>
                      <select
                        id="admStatus"
                        className="form-control"
                        value={formState.status}
                        onChange={(e) => setFormState((s) => ({ ...s, status: e.target.value as WorkspaceStatus }))}
                      >
                        <option value="active">Attivo (accesso consentito)</option>
                        <option value="suspended">Sospeso (accesso bloccato)</option>
                        <option value="archived">Archiviato</option>
                      </select>
                    </div>

                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label htmlFor="admNotes">Note Interne (visibili solo a te)</label>
                      <textarea
                        id="admNotes"
                        className="form-control"
                        rows={2}
                        maxLength={1000}
                        placeholder="Piano concordato, richieste del cliente, scadenza..."
                        value={formState.adminNotes}
                        onChange={(e) => setFormState((s) => ({ ...s, adminNotes: e.target.value }))}
                      />
                    </div>
                  </div>
                )}

                <button type="submit" className="btn btn-primary" style={{ width: '100%', marginTop: 14 }} disabled={saving}>
                  <span>{saving ? 'Salvataggio...' : editingWsId ? 'Salva Modifiche' : 'Crea Workspace Cliente'}</span>
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmState && (
        <div
          className="adm-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget && !confirmBusy) setConfirmState(null); }}
        >
          <div className="adm-modal-card">
            <h3>{confirmState.title}</h3>
            <p className="adm-muted" style={{ marginTop: 6, marginBottom: 14 }}>{confirmState.description}</p>
            <ul className="adm-modal-details">
              {confirmState.details.map((d, idx) => <li key={idx}>{d}</li>)}
            </ul>
            {confirmState.editableNoteLabel && (
              <div className="form-group" style={{ marginBottom: 16 }}>
                <label htmlFor="admConfirmNote">{confirmState.editableNoteLabel}</label>
                <textarea
                  id="admConfirmNote"
                  className="form-control"
                  rows={3}
                  maxLength={400}
                  value={confirmNote}
                  onChange={(e) => setConfirmNote(e.target.value)}
                />
              </div>
            )}
            <div className="adm-modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setConfirmState(null)} disabled={confirmBusy}>
                Annulla
              </button>
              <button type="button" className="btn btn-primary" onClick={executeConfirm} disabled={confirmBusy}>
                <span>{confirmBusy ? 'Operazione in corso...' : confirmState.confirmLabel}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function mount() {
  const el = document.getElementById('adminConsoleRoot');
  if (!el) return;
  createRoot(el).render(
    <ErrorBoundary>
      <AdminConsoleApp />
    </ErrorBoundary>
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mount);
} else {
  mount();
}
