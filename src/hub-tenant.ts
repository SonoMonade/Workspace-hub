import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore';
import {
  applyWorkspaceBranding,
  auth,
  db,
  isSuperAdminEmail,
  signInWithGoogle,
  signOutAccount,
  type BoardItemDoc,
  type ClientWorkspaceDoc,
} from './firebase-client';

function toLocalDateIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

interface HubTenantBridge {
  applyClientWorkspace: (ws: ClientWorkspaceDoc | null, isAdminUser: boolean) => void;
}

declare global {
  interface Window {
    WorkspaceHubTenantBridge?: HubTenantBridge;
  }
}

function setElText(id: string, text: string) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setElDisplay(id: string, display: string) {
  const el = document.getElementById(id);
  if (el) el.style.display = display;
}

function renderTodayPulse(ws: ClientWorkspaceDoc, items: BoardItemDoc[], boardUrl: string) {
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
  kicker.textContent = 'Oggi nella tua Lavagna';

  const stats = document.createElement('span');
  stats.className = 'hub-pulse-stats';
  const parts = [
    `${events.length} event${events.length === 1 ? 'o' : 'i'}`,
    `${openTasks.length} task apert${openTasks.length === 1 ? 'a' : 'e'}`,
    `${openReminders.length} promemoria`,
  ];
  if (doneCount > 0) parts.push(`${doneCount} completat${doneCount === 1 ? 'o' : 'i'}`);
  stats.textContent = parts.join(' · ');

  heading.appendChild(kicker);
  heading.appendChild(stats);
  left.appendChild(heading);

  if (nextItems.length > 0) {
    const preview = document.createElement('div');
    preview.className = 'hub-pulse-preview';
    preview.textContent = nextItems
      .map((item) => (item.startTime ? `${item.startTime} ${item.title}` : item.title))
      .join('  /  ');
    left.appendChild(preview);
  } else {
    const preview = document.createElement('div');
    preview.className = 'hub-pulse-preview';
    preview.textContent =
      items.length > 0
        ? 'Tutte le attività di oggi risultano completate.'
        : 'Giornata libera: aggiungi una task o un appuntamento in lavagna.';
    left.appendChild(preview);
  }

  const actions = document.createElement('div');
  actions.className = 'hub-pulse-actions';

  const openBtn = document.createElement('a');
  openBtn.href = boardUrl;
  openBtn.className = 'btn btn-mini btn-primary';
  const span = document.createElement('span');
  span.textContent = 'Apri Lavagna →';
  openBtn.appendChild(span);
  actions.appendChild(openBtn);

  host.appendChild(left);
  host.appendChild(actions);

  // Sync top CTA href with the tenant workspace
  const topCta = document.getElementById('topPrimaryLavagnaCta') as HTMLAnchorElement | null;
  if (topCta) topCta.href = boardUrl;
  const navLavagna = document.getElementById('navLavagnaLink') as HTMLAnchorElement | null;
  if (navLavagna) navLavagna.href = boardUrl;

  // Update brand wordmark if client has a personalized title
  const brandTitle = document.getElementById('brandWordmarkTitle');
  if (brandTitle && ws.workspaceTitle) {
    brandTitle.textContent = ws.workspaceTitle;
  }
}

function renderAccountNotice(options: {
  title: string;
  body: string;
  primaryLabel?: string;
  onPrimary?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}) {
  const host = document.getElementById('tenantTodayPulse');
  if (!host) return;
  host.innerHTML = '';
  host.style.display = 'flex';

  const left = document.createElement('div');
  left.className = 'hub-pulse-main';

  const heading = document.createElement('strong');
  heading.textContent = options.title;
  const sub = document.createElement('div');
  sub.className = 'hub-pulse-preview';
  sub.textContent = options.body;

  left.appendChild(heading);
  left.appendChild(sub);
  host.appendChild(left);

  const actions = document.createElement('div');
  actions.className = 'hub-pulse-actions';

  if (options.primaryLabel && options.onPrimary) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-mini btn-primary';
    const sp = document.createElement('span');
    sp.textContent = options.primaryLabel;
    btn.appendChild(sp);
    btn.addEventListener('click', options.onPrimary);
    actions.appendChild(btn);
  }

  if (options.secondaryLabel && options.onSecondary) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-mini btn-ghost';
    btn.textContent = options.secondaryLabel;
    btn.addEventListener('click', options.onSecondary);
    actions.appendChild(btn);
  }

  host.appendChild(actions);
}

async function resolveAdminFlag(user: User): Promise<boolean> {
  if (!user.email) return false;
  if (isSuperAdminEmail(user.email) && user.emailVerified) return true;
  try {
    const aSnap = await getDoc(doc(db, 'admins', user.uid));
    return aSnap.exists();
  } catch {
    return false;
  }
}

onAuthStateChanged(auth, async (user) => {
  const urlWsId = new URLSearchParams(window.location.search).get('workspace');

  // Keep Backend Admin link strictly hidden until confirmed admin
  setElDisplay('openAdminBackendBtn', 'none');

  if (!user || !user.email) {
    window.WorkspaceHubTenantBridge?.applyClientWorkspace(null, false);
    renderAccountNotice({
      title: urlWsId ? 'Spazio personalizzato pronto per te' : 'Accedi al tuo spazio cloud',
      body: urlWsId
        ? 'Accedi con il tuo account Google autorizzato per caricare i tuoi moduli e la tua Lavagna Operativa.'
        : 'Accedi con Google per caricare il tuo profilo personalizzato, la Lavagna giornaliera e i tuoi strumenti.',
      primaryLabel: 'Accedi con Google',
      onPrimary: async () => {
        try {
          await signInWithGoogle(false);
        } catch {
          // User closed popup
        }
      },
    });
    return;
  }

  const isAdmin = await resolveAdminFlag(user);
  setElDisplay('openAdminBackendBtn', isAdmin ? 'inline-flex' : 'none');

  let targetWs: ClientWorkspaceDoc | null = null;
  try {
    if (urlWsId) {
      const snap = await getDoc(doc(db, 'workspaces', urlWsId));
      if (snap.exists()) {
        targetWs = { id: snap.id, ...(snap.data() as Omit<ClientWorkspaceDoc, 'id'>) };
      }
    } else {
      const q = query(
        collection(db, 'workspaces'),
        where('clientEmail', '==', user.email.toLowerCase()),
        limit(5)
      );
      const snaps = await getDocs(q);
      const list = snaps.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ClientWorkspaceDoc, 'id'>) }));
      targetWs = list.find((w) => w.status === 'active') || list[0] || null;
    }
  } catch {
    targetWs = null;
  }

  if (!targetWs) {
    window.WorkspaceHubTenantBridge?.applyClientWorkspace(null, isAdmin);
    if (urlWsId && !isAdmin) {
      renderAccountNotice({
        title: 'Accesso non associato a questo account',
        body: `L’account ${user.email} non è autorizzato su questo spazio. Cambia account Google oppure contatta il tuo referente.`,
        secondaryLabel: 'Cambia account',
        onSecondary: () => {
          void signOutAccount();
        },
      });
    } else {
      setElDisplay('tenantTodayPulse', 'none');
    }
    return;
  }

  applyWorkspaceBranding(targetWs);
  setElText('workspaceGreetingTitle', targetWs.workspaceTitle);
  if (targetWs.welcomeMessage) {
    setElText('workspaceUserSubtitle', targetWs.welcomeMessage);
  }
  window.WorkspaceHubTenantBridge?.applyClientWorkspace(targetWs, isAdmin);

  // Hide local-only developer/GitHub sync bar for managed non-admin clients
  if (!isAdmin) {
    setElDisplay('localSyncStatusBar', 'none');
    setElDisplay('openDrawerBtn', 'none');
  }

  if (targetWs.status !== 'active' && !isAdmin) {
    renderAccountNotice({
      title: 'Accesso temporaneamente sospeso',
      body: 'Questo workspace personalizzato è al momento disattivato. Contatta l’amministratore per riattivarlo.',
      secondaryLabel: 'Esci',
      onSecondary: () => {
        void signOutAccount();
      },
    });
    return;
  }

  // Load today's operational pulse from Firestore
  const boardUrl = `./lavagna.html?workspace=${encodeURIComponent(targetWs.id)}`;
  try {
    const todayIso = toLocalDateIso(new Date());
    const itemsQ = query(
      collection(db, 'workspaces', targetWs.id, 'boardItems'),
      where('dateIso', '==', todayIso),
      limit(40)
    );
    const snap = await getDocs(itemsQ);
    const items: BoardItemDoc[] = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<BoardItemDoc, 'id'>),
    }));
    renderTodayPulse(targetWs, items, boardUrl);
  } catch {
    renderTodayPulse(targetWs, [], boardUrl);
  }
});
