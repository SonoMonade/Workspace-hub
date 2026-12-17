import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {
  applyWorkspaceBranding,
  auth,
  db,
  formatFirebaseAuthError,
  handleFirestoreError,
  isSuperAdminEmail,
  OperationType,
  signInWithGoogle,
  signOutAccount,
  type BoardItemDoc,
  type ClientWorkspaceDoc,
  type RegistrationPreset,
  type RegistrationRequestDoc,
} from './firebase-client';

interface HubTenantBridge {
  applyClientWorkspace: (ws: ClientWorkspaceDoc | null, isAdminUser: boolean) => void;
}

declare global {
  interface Window {
    WorkspaceHubTenantBridge?: HubTenantBridge;
    __HUB_TENANT_BOOTED__?: boolean;
  }
}

window.__HUB_TENANT_BOOTED__ = true;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

function toLocalDateIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const PRESET_LABELS: Record<RegistrationPreset, string> = {
  essential: 'Essenziale (Lavagna + Calendario)',
  business: 'Business & Finanza',
  full: 'Suite Completa',
};

const GOOGLE_G_SVG = `
  <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true" style="display:block;flex-shrink:0">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
  </svg>
`;

let activeGateTab: 'login' | 'signup' = 'login';
let pendingSignupDraft: {
  fullName: string;
  organization: string;
  requestedPreset: RegistrationPreset;
  notes: string;
} | null = null;

function setElText(id: string, text: string) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setElDisplay(id: string, display: string) {
  const el = document.getElementById(id);
  if (el) el.style.display = display;
}

function showWorkspaceShell(show: boolean) {
  const gate = document.getElementById('firebaseEntryGate');
  const shell = document.getElementById('appWorkspaceShell');
  if (gate) gate.style.display = show ? 'none' : 'flex';
  if (shell) shell.style.display = show ? 'flex' : 'none';
}

function renderGateContent(builder: (container: HTMLElement) => void) {
  const body = document.getElementById('entryGateBody');
  if (!body) return;
  body.innerHTML = '';
  builder(body);
}

function createErrorBox(message: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'entry-error';
  p.setAttribute('role', 'alert');
  p.textContent = message;
  return p;
}

function buildRegistrationForm(options: {
  initialName?: string;
  verifiedEmail?: string;
  submitLabel: string;
  isGoogleAction: boolean;
  onSubmit: (data: {
    fullName: string;
    organization: string;
    requestedPreset: RegistrationPreset;
    notes: string;
  }) => Promise<void>;
}): HTMLFormElement {
  const form = document.createElement('form');
  form.className = 'entry-form';

  let errorEl: HTMLElement | null = null;
  const setErr = (msg: string) => {
    if (errorEl) errorEl.remove();
    if (msg) {
      errorEl = createErrorBox(msg);
      form.prepend(errorEl);
    }
  };

  if (options.verifiedEmail) {
    const emailNote = document.createElement('div');
    emailNote.className = 'entry-account-pill';
    const lbl = document.createElement('span');
    lbl.textContent = 'Account Google verificato';
    const val = document.createElement('strong');
    val.textContent = options.verifiedEmail;
    emailNote.appendChild(lbl);
    emailNote.appendChild(val);
    form.appendChild(emailNote);
  }

  const nameGroup = document.createElement('div');
  nameGroup.className = 'form-group';
  const nameLabel = document.createElement('label');
  nameLabel.htmlFor = 'entryRegName';
  nameLabel.textContent = 'Nome e Cognome';
  const nameInput = document.createElement('input');
  nameInput.id = 'entryRegName';
  nameInput.type = 'text';
  nameInput.className = 'form-control';
  nameInput.required = true;
  nameInput.maxLength = 120;
  nameInput.placeholder = 'Es. Marco Rossi';
  nameInput.value = options.initialName || '';
  nameGroup.appendChild(nameLabel);
  nameGroup.appendChild(nameInput);
  form.appendChild(nameGroup);

  const orgGroup = document.createElement('div');
  orgGroup.className = 'form-group';
  const orgLabel = document.createElement('label');
  orgLabel.htmlFor = 'entryRegOrg';
  orgLabel.textContent = 'Studio o Azienda (opzionale)';
  const orgInput = document.createElement('input');
  orgInput.id = 'entryRegOrg';
  orgInput.type = 'text';
  orgInput.className = 'form-control';
  orgInput.maxLength = 120;
  orgInput.placeholder = 'Es. Studio Bianchi';
  orgGroup.appendChild(orgLabel);
  orgGroup.appendChild(orgInput);
  form.appendChild(orgGroup);

  const presetGroup = document.createElement('div');
  presetGroup.className = 'form-group';
  const presetLabel = document.createElement('label');
  presetLabel.textContent = 'Pacchetto desiderato';
  presetGroup.appendChild(presetLabel);

  let selectedPreset: RegistrationPreset = 'business';
  const presetGrid = document.createElement('div');
  presetGrid.className = 'entry-preset-grid';
  const presets: { id: RegistrationPreset; title: string; hint: string }[] = [
    { id: 'essential', title: 'Essenziale', hint: 'Lavagna + Calendario' },
    { id: 'business', title: 'Business', hint: 'Operatività + Finanza' },
    { id: 'full', title: 'Suite Completa', hint: 'Tutti i moduli' },
  ];
  const presetButtons: HTMLButtonElement[] = [];
  presets.forEach((p) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `entry-preset-btn ${p.id === selectedPreset ? 'is-active' : ''}`;
    const strong = document.createElement('strong');
    strong.textContent = p.title;
    const span = document.createElement('span');
    span.textContent = p.hint;
    btn.appendChild(strong);
    btn.appendChild(span);
    btn.addEventListener('click', () => {
      selectedPreset = p.id;
      presetButtons.forEach((b, idx) => {
        b.classList.toggle('is-active', presets[idx].id === selectedPreset);
      });
    });
    presetButtons.push(btn);
    presetGrid.appendChild(btn);
  });
  presetGroup.appendChild(presetGrid);
  form.appendChild(presetGroup);

  const notesGroup = document.createElement('div');
  notesGroup.className = 'form-group';
  const notesLabel = document.createElement('label');
  notesLabel.htmlFor = 'entryRegNotes';
  notesLabel.textContent = 'Note o strumenti richiesti (opzionale)';
  const notesInput = document.createElement('textarea');
  notesInput.id = 'entryRegNotes';
  notesInput.className = 'form-control';
  notesInput.rows = 2;
  notesInput.maxLength = 500;
  notesInput.placeholder = 'Racconta brevemente come vuoi usare il tuo spazio...';
  notesGroup.appendChild(notesLabel);
  notesGroup.appendChild(notesInput);
  form.appendChild(notesGroup);

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = options.isGoogleAction ? 'entry-google-primary-btn' : 'btn btn-primary entry-full-btn';
  if (options.isGoogleAction) {
    submitBtn.innerHTML = `${GOOGLE_G_SVG}<span>${options.submitLabel}</span>`;
  } else {
    const sp = document.createElement('span');
    sp.textContent = options.submitLabel;
    submitBtn.appendChild(sp);
  }
  form.appendChild(submitBtn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    setErr('');
    const fullName = nameInput.value.trim().slice(0, 120);
    if (!fullName) {
      setErr('Inserisci il tuo nome per completare la registrazione.');
      nameInput.focus();
      return;
    }
    submitBtn.disabled = true;
    const origHtml = submitBtn.innerHTML;
    submitBtn.textContent = 'Attendere...';
    try {
      await options.onSubmit({
        fullName,
        organization: orgInput.value.trim().slice(0, 120),
        requestedPreset: selectedPreset,
        notes: notesInput.value.trim().slice(0, 500),
      });
    } catch (err) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = origHtml;
      setErr(err instanceof Error ? err.message : 'Operazione non riuscita. Riprova.');
    }
  });

  return form;
}

function renderUnauthenticatedGate(urlWsId: string | null) {
  showWorkspaceShell(false);
  renderGateContent((container) => {
    // Segmented Tab Switch: Accedi | Iscriviti
    const tabs = document.createElement('div');
    tabs.className = 'entry-tabs';
    tabs.setAttribute('role', 'tablist');

    const loginTab = document.createElement('button');
    loginTab.type = 'button';
    loginTab.className = `entry-tab ${activeGateTab === 'login' ? 'is-active' : ''}`;
    loginTab.setAttribute('role', 'tab');
    loginTab.setAttribute('aria-selected', String(activeGateTab === 'login'));
    loginTab.textContent = 'Accedi';
    loginTab.addEventListener('click', () => {
      activeGateTab = 'login';
      renderUnauthenticatedGate(urlWsId);
    });

    const signupTab = document.createElement('button');
    signupTab.type = 'button';
    signupTab.className = `entry-tab ${activeGateTab === 'signup' ? 'is-active' : ''}`;
    signupTab.setAttribute('role', 'tab');
    signupTab.setAttribute('aria-selected', String(activeGateTab === 'signup'));
    signupTab.textContent = 'Iscriviti';
    signupTab.addEventListener('click', () => {
      activeGateTab = 'signup';
      renderUnauthenticatedGate(urlWsId);
    });

    tabs.appendChild(loginTab);
    tabs.appendChild(signupTab);
    container.appendChild(tabs);

    if (activeGateTab === 'login') {
      const lead = document.createElement('p');
      lead.className = 'entry-lead';
      lead.textContent = urlWsId
        ? 'Hai ricevuto un link dedicato: accedi con l’account Google autorizzato per aprire il tuo spazio personalizzato.'
        : 'Accedi con il tuo account Google per aprire la Lavagna Operativa e gli strumenti configurati per te.';
      container.appendChild(lead);

      let errNode: HTMLElement | null = null;
      const gBtn = document.createElement('button');
      gBtn.type = 'button';
      gBtn.className = 'entry-google-btn';
      gBtn.innerHTML = `${GOOGLE_G_SVG}<span>Accedi con Google</span>`;
      gBtn.addEventListener('click', async () => {
        if (errNode) {
          errNode.remove();
          errNode = null;
        }
        gBtn.disabled = true;
        try {
          await signInWithGoogle(false);
        } catch (err) {
          gBtn.disabled = false;
          errNode = createErrorBox(formatFirebaseAuthError(err));
          container.insertBefore(errNode, gBtn);
        }
      });
      container.appendChild(gBtn);

      const foot = document.createElement('div');
      foot.className = 'entry-switch-foot';
      const txt = document.createElement('span');
      txt.textContent = 'Non hai ancora uno spazio attivo? ';
      const linkBtn = document.createElement('button');
      linkBtn.type = 'button';
      linkBtn.className = 'entry-text-link';
      linkBtn.textContent = 'Richiedi iscrizione →';
      linkBtn.addEventListener('click', () => {
        activeGateTab = 'signup';
        renderUnauthenticatedGate(urlWsId);
      });
      foot.appendChild(txt);
      foot.appendChild(linkBtn);
      container.appendChild(foot);
    } else {
      const lead = document.createElement('p');
      lead.className = 'entry-lead';
      lead.textContent =
        'Compila i tuoi dati e conferma con Google: la tua richiesta verrà inviata all’amministratore per attivare il tuo spazio su misura.';
      container.appendChild(lead);

      const form = buildRegistrationForm({
        submitLabel: 'Iscriviti con Google',
        isGoogleAction: true,
        onSubmit: async (draft) => {
          pendingSignupDraft = draft;
          try {
            await signInWithGoogle(false);
          } catch (err) {
            pendingSignupDraft = null;
            throw new Error(formatFirebaseAuthError(err));
          }
        },
      });
      container.appendChild(form);
    }
  });
}

async function saveRegistrationRequest(
  user: User,
  draft: {
    fullName: string;
    organization: string;
    requestedPreset: RegistrationPreset;
    notes: string;
  }
): Promise<RegistrationRequestDoc> {
  const path = `registrationRequests/${user.uid}`;
  const email = (user.email || '').toLowerCase().slice(0, 200);
  const payload = {
    uid: user.uid,
    fullName: draft.fullName.trim().slice(0, 120) || (user.displayName || 'Nuovo Utente').slice(0, 120),
    email,
    organization: draft.organization.trim().slice(0, 120),
    requestedPreset: draft.requestedPreset,
    notes: draft.notes.trim().slice(0, 500),
    status: 'pending' as const,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'registrationRequests', user.uid), payload);
    return {
      uid: payload.uid,
      fullName: payload.fullName,
      email: payload.email,
      organization: payload.organization,
      requestedPreset: payload.requestedPreset,
      notes: payload.notes,
      status: 'pending',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

function renderStatusCard(options: {
  title: string;
  body: string;
  metaRows?: [string, string][];
  primaryLabel?: string;
  onPrimary?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}) {
  showWorkspaceShell(false);
  renderGateContent((container) => {
    const h = document.createElement('h2');
    h.className = 'entry-status-title';
    h.textContent = options.title;
    container.appendChild(h);

    const p = document.createElement('p');
    p.className = 'entry-lead';
    p.textContent = options.body;
    container.appendChild(p);

    if (options.metaRows && options.metaRows.length > 0) {
      const list = document.createElement('dl');
      list.className = 'entry-summary-list';
      options.metaRows.forEach(([k, v]) => {
        const row = document.createElement('div');
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        row.appendChild(dt);
        row.appendChild(dd);
        list.appendChild(row);
      });
      container.appendChild(list);
    }

    const actions = document.createElement('div');
    actions.className = 'entry-status-actions';

    if (options.primaryLabel && options.onPrimary) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary';
      const sp = document.createElement('span');
      sp.textContent = options.primaryLabel;
      btn.appendChild(sp);
      btn.addEventListener('click', options.onPrimary);
      actions.appendChild(btn);
    }
    if (options.secondaryLabel && options.onSecondary) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = options.secondaryLabel;
      btn.addEventListener('click', options.onSecondary);
      actions.appendChild(btn);
    }
    container.appendChild(actions);
  });
}

function renderCompleteSignupForAuthenticatedUser(user: User, onCreated: (req: RegistrationRequestDoc) => void) {
  showWorkspaceShell(false);
  renderGateContent((container) => {
    const h = document.createElement('h2');
    h.className = 'entry-status-title';
    h.textContent = 'Completa la tua iscrizione';
    container.appendChild(h);

    const lead = document.createElement('p');
    lead.className = 'entry-lead';
    lead.textContent =
      'Il tuo account Google non è ancora associato a uno spazio operativo. Invia la richiesta per ricevere il tuo accesso personalizzato.';
    container.appendChild(lead);

    const form = buildRegistrationForm({
      initialName: user.displayName || '',
      verifiedEmail: user.email || '',
      submitLabel: 'Invia richiesta di iscrizione',
      isGoogleAction: false,
      onSubmit: async (draft) => {
        const created = await saveRegistrationRequest(user, draft);
        onCreated(created);
      },
    });
    container.appendChild(form);

    const foot = document.createElement('div');
    foot.className = 'entry-switch-foot';
    const signOutBtn = document.createElement('button');
    signOutBtn.type = 'button';
    signOutBtn.className = 'entry-text-link';
    signOutBtn.textContent = 'Esci e usa un altro account Google';
    signOutBtn.addEventListener('click', () => {
      void signOutAccount();
    });
    foot.appendChild(signOutBtn);
    container.appendChild(foot);
  });
}

function renderPendingRequestScreen(reqDoc: RegistrationRequestDoc, onRecheck: () => void) {
  renderStatusCard({
    title: reqDoc.status === 'rejected' ? 'Richiesta non approvata' : 'Iscrizione ricevuta',
    body:
      reqDoc.status === 'rejected'
        ? 'La richiesta associata a questo account non è stata attivata. Contatta l’amministratore per maggiori dettagli.'
        : 'La tua registrazione è stata inoltrata all’amministratore. Appena il tuo spazio personalizzato sarà attivo potrai accedere da qui.',
    metaRows: [
      ['Nome', reqDoc.fullName],
      ['Email', reqDoc.email],
      ['Pacchetto', PRESET_LABELS[reqDoc.requestedPreset] || reqDoc.requestedPreset],
      ['Stato', reqDoc.status === 'rejected' ? 'Non approvata' : 'In attesa di attivazione'],
    ],
    primaryLabel: 'Controlla attivazione',
    onPrimary: onRecheck,
    secondaryLabel: 'Esci',
    onSecondary: () => {
      void signOutAccount();
    },
  });
}

function renderTodayPulse(
  ws: ClientWorkspaceDoc | null,
  items: BoardItemDoc[],
  boardUrl: string,
  userEmail: string,
  isAdmin: boolean
) {
  const host = document.getElementById('tenantTodayPulse');
  if (!host) return;

  const events = items.filter((i) => i.kind === 'event');
  const openTasks = items.filter((i) => i.kind === 'task' && i.status !== 'done');
  const doneCount = items.filter((i) => i.status === 'done').length;
  const openReminders = items.filter((i) => i.kind === 'reminder' && i.status !== 'done');

  const nextItems = [...items]
    .filter((i) => i.status !== 'done')
    .sort((a, b) => (a.startTime || '99:99').localeCompare(b.startTime || '99:99'))
    .slice(0, 2);

  host.innerHTML = '';
  host.style.display = 'flex';

  const left = document.createElement('div');
  left.className = 'hub-pulse-main';

  const heading = document.createElement('div');
  heading.className = 'hub-pulse-head';

  const kicker = document.createElement('strong');
  kicker.textContent = ws ? 'Oggi nella tua Lavagna' : `Accesso attivo · ${userEmail}`;

  heading.appendChild(kicker);

  if (ws) {
    const stats = document.createElement('span');
    stats.className = 'hub-pulse-stats';
    const parts = [
      `${events.length} event${events.length === 1 ? 'o' : 'i'}`,
      `${openTasks.length} task apert${openTasks.length === 1 ? 'a' : 'e'}`,
      `${openReminders.length} promemoria`,
    ];
    if (doneCount > 0) parts.push(`${doneCount} completat${doneCount === 1 ? 'o' : 'i'}`);
    stats.textContent = parts.join(' · ');
    heading.appendChild(stats);
  }
  left.appendChild(heading);

  const preview = document.createElement('div');
  preview.className = 'hub-pulse-preview';
  if (!ws && isAdmin) {
    preview.textContent = 'Sei connesso come amministratore. Crea o gestisci gli spazi clienti dal Backend Admin.';
  } else if (nextItems.length > 0) {
    preview.textContent = nextItems
      .map((item) => (item.startTime ? `${item.startTime} ${item.title}` : item.title))
      .join('  /  ');
  } else {
    preview.textContent =
      items.length > 0
        ? 'Tutte le attività di oggi risultano completate.'
        : 'Giornata libera: aggiungi una task o un appuntamento in lavagna.';
  }
  left.appendChild(preview);

  const actions = document.createElement('div');
  actions.className = 'hub-pulse-actions';

  const openBtn = document.createElement('a');
  openBtn.href = boardUrl;
  openBtn.className = 'btn btn-mini btn-primary';
  const span = document.createElement('span');
  span.textContent = 'Apri Lavagna →';
  openBtn.appendChild(span);
  actions.appendChild(openBtn);

  const logoutBtn = document.createElement('button');
  logoutBtn.type = 'button';
  logoutBtn.className = 'btn btn-mini btn-ghost';
  logoutBtn.textContent = 'Esci';
  logoutBtn.addEventListener('click', () => {
    void signOutAccount();
  });
  actions.appendChild(logoutBtn);

  host.appendChild(left);
  host.appendChild(actions);

  const topCta = document.getElementById('topPrimaryLavagnaCta') as HTMLAnchorElement | null;
  if (topCta) topCta.href = boardUrl;
  const navLavagna = document.getElementById('navLavagnaLink') as HTMLAnchorElement | null;
  if (navLavagna) navLavagna.href = boardUrl;

  const brandTitle = document.getElementById('brandWordmarkTitle');
  if (brandTitle) {
    brandTitle.textContent = ws?.workspaceTitle || 'Workspace Hub';
  }
}

async function resolveAdminFlag(user: User): Promise<boolean> {
  if (!user.email) return false;
  if (isSuperAdminEmail(user.email) && user.emailVerified) return true;
  const aSnap = await withTimeout(getDoc(doc(db, 'admins', user.uid)), 8000, null);
  return Boolean(aSnap && aSnap.exists());
}

async function resolveWorkspaceAndRender(user: User) {
  const urlWsId = new URLSearchParams(window.location.search).get('workspace');
  const isSuperAdmin = Boolean(user.email && isSuperAdminEmail(user.email) && user.emailVerified);

  // Instant unlock for Super Admin so slow/blocked Firestore never stalls entry
  if (isSuperAdmin) {
    pendingSignupDraft = null;
    setElDisplay('openAdminBackendBtn', 'inline-flex');
    showWorkspaceShell(true);
    setElText('workspaceGreetingTitle', `Workspace di ${user.displayName || 'Amministratore'}`);
    setElText('workspaceUserSubtitle', 'Console amministrativa e strumenti operativi completi.');
    window.WorkspaceHubTenantBridge?.applyClientWorkspace(null, true);
    setElDisplay('localSyncStatusBar', 'flex');
    renderTodayPulse(null, [], './lavagna.html', user.email || '', true);
  }

  const isAdmin = isSuperAdmin ? true : await resolveAdminFlag(user);
  setElDisplay('openAdminBackendBtn', isAdmin ? 'inline-flex' : 'none');

  let targetWs: ClientWorkspaceDoc | null = null;
  if (urlWsId) {
    const snap = await withTimeout(getDoc(doc(db, 'workspaces', urlWsId)), 8000, null);
    if (snap && snap.exists()) {
      targetWs = { id: snap.id, ...(snap.data() as Omit<ClientWorkspaceDoc, 'id'>) };
    }
  } else {
    const q = query(
      collection(db, 'workspaces'),
      where('clientEmail', '==', (user.email || '').toLowerCase()),
      limit(5)
    );
    const snaps = await withTimeout(getDocs(q), 8000, null);
    if (snaps) {
      const list = snaps.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ClientWorkspaceDoc, 'id'>) }));
      targetWs = list.find((w) => w.status === 'active') || list[0] || null;
    }
  }

  // Case 1: Suspended / Archived client workspace
  if (targetWs && targetWs.status !== 'active' && !isAdmin) {
    pendingSignupDraft = null;
    renderStatusCard({
      title: 'Accesso temporaneamente sospeso',
      body: `Lo spazio "${targetWs.workspaceTitle}" associato a ${user.email} non è attualmente attivo. Contatta l’amministratore per riattivarlo.`,
      secondaryLabel: 'Esci e cambia account',
      onSecondary: () => {
        void signOutAccount();
      },
    });
    return;
  }

  // Case 2: Non-admin user with NO workspace assigned yet -> Registration flow
  if (!isAdmin && !targetWs) {
    // If they just came from the "Iscriviti" tab, persist their registration immediately
    if (pendingSignupDraft) {
      const draft = pendingSignupDraft;
      pendingSignupDraft = null;
      try {
        const created = await saveRegistrationRequest(user, draft);
        renderPendingRequestScreen(created, () => {
          void resolveWorkspaceAndRender(user);
        });
        return;
      } catch {
        // Fall through to checking existing doc / form
      }
    }

    // Check if they already submitted a registration request
    const reqSnap = await withTimeout(getDoc(doc(db, 'registrationRequests', user.uid)), 8000, null);
    if (reqSnap && reqSnap.exists()) {
      const reqDoc = reqSnap.data() as RegistrationRequestDoc;
      renderPendingRequestScreen(reqDoc, () => {
        void resolveWorkspaceAndRender(user);
      });
      return;
    }

    renderCompleteSignupForAuthenticatedUser(user, (created) => {
      renderPendingRequestScreen(created, () => {
        void resolveWorkspaceAndRender(user);
      });
    });
    return;
  }

  // Case 3: Authorized (Admin OR Active Client Workspace) -> Unlock Dashboard!
  pendingSignupDraft = null;
  showWorkspaceShell(true);

  if (targetWs) {
    applyWorkspaceBranding(targetWs);
    setElText('workspaceGreetingTitle', targetWs.workspaceTitle);
    if (targetWs.welcomeMessage) {
      setElText('workspaceUserSubtitle', targetWs.welcomeMessage);
    }
  } else {
    setElText('workspaceGreetingTitle', `Workspace di ${user.displayName || 'Amministratore'}`);
    setElText('workspaceUserSubtitle', 'Console amministrativa e strumenti operativi completi.');
  }

  window.WorkspaceHubTenantBridge?.applyClientWorkspace(targetWs, isAdmin);

  // Hide local-only developer/GitHub sync bar for managed non-admin clients
  setElDisplay('localSyncStatusBar', isAdmin ? 'flex' : 'none');

  const boardUrl = targetWs
    ? `./lavagna.html?workspace=${encodeURIComponent(targetWs.id)}`
    : './lavagna.html';

  if (targetWs) {
    const todayIso = toLocalDateIso(new Date());
    const itemsQ = query(
      collection(db, 'workspaces', targetWs.id, 'boardItems'),
      where('dateIso', '==', todayIso),
      limit(40)
    );
    const snap = await withTimeout(getDocs(itemsQ), 8000, null);
    const items: BoardItemDoc[] = snap
      ? snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<BoardItemDoc, 'id'>),
        }))
      : [];
    renderTodayPulse(targetWs, items, boardUrl, user.email || '', isAdmin);
  } else {
    renderTodayPulse(null, [], boardUrl, user.email || '', isAdmin);
  }
}

let authResolvedOnce = false;
const initialUrlWsId = new URLSearchParams(window.location.search).get('workspace');

// Safety net: never leave the user stuck on "Verifica sessione in corso..."
const authFallbackTimer = window.setTimeout(() => {
  if (!authResolvedOnce) {
    renderUnauthenticatedGate(initialUrlWsId);
  }
}, 3500);

onAuthStateChanged(auth, async (user) => {
  authResolvedOnce = true;
  window.clearTimeout(authFallbackTimer);
  const urlWsId = new URLSearchParams(window.location.search).get('workspace');
  setElDisplay('openAdminBackendBtn', 'none');

  if (!user || !user.email) {
    window.WorkspaceHubTenantBridge?.applyClientWorkspace(null, false);
    renderUnauthenticatedGate(urlWsId);
    return;
  }

  try {
    await resolveWorkspaceAndRender(user);
  } catch {
    renderUnauthenticatedGate(urlWsId);
  }
});
