import { onAuthStateChanged } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore';
import {
  applyWorkspaceBranding,
  auth,
  db,
  isSuperAdminEmail,
  type ClientWorkspaceDoc,
} from './firebase-client';

interface HubTenantBridge {
  applyClientWorkspace: (ws: ClientWorkspaceDoc | null, isAdminUser: boolean) => void;
}

declare global {
  interface Window {
    WorkspaceHubTenantBridge?: HubTenantBridge;
  }
}

onAuthStateChanged(auth, async (user) => {
  const adminBtn = document.getElementById('openAdminBackendBtn');
  if (!user || !user.email) {
    if (adminBtn) adminBtn.style.display = 'inline-flex';
    return;
  }

  let isAdmin = false;
  if (isSuperAdminEmail(user.email) && user.emailVerified) {
    isAdmin = true;
  } else {
    try {
      const aSnap = await getDoc(doc(db, 'admins', user.uid));
      isAdmin = aSnap.exists();
    } catch {
      isAdmin = false;
    }
  }

  if (adminBtn) {
    adminBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  const urlWsId = new URLSearchParams(window.location.search).get('workspace');
  let targetWs: ClientWorkspaceDoc | null = null;

  try {
    if (urlWsId) {
      const snap = await getDoc(doc(db, 'workspaces', urlWsId));
      if (snap.exists()) {
        targetWs = { id: snap.id, ...(snap.data() as Omit<ClientWorkspaceDoc, 'id'>) };
      }
    } else if (!isAdmin) {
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

  if (targetWs) {
    applyWorkspaceBranding(targetWs);
    const titleEl = document.getElementById('workspaceGreetingTitle');
    const subEl = document.getElementById('workspaceUserSubtitle');
    if (titleEl) titleEl.textContent = targetWs.workspaceTitle;
    if (subEl && targetWs.welcomeMessage) subEl.textContent = targetWs.welcomeMessage;
    window.WorkspaceHubTenantBridge?.applyClientWorkspace(targetWs, isAdmin);
  }
});
