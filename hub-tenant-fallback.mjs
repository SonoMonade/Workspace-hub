// Zero-build native ESM fallback for static hosts (e.g., GitHub Pages without a build step)
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

if (!window.__HUB_TENANT_BOOTED__) {
  window.__HUB_TENANT_BOOTED__ = true;

  const SUPER_ADMIN_EMAIL = 'glr.angelini@gmail.com';
  const PRESET_LABELS = {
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

  function isSuperAdminEmail(email) {
    return Boolean(email && email.trim().toLowerCase() === SUPER_ADMIN_EMAIL);
  }

  function toLocalDateIso(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatAuthError(err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code || '') : '';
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

  function withTimeout(promise, ms, fallback) {
    return new Promise((resolve) => {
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

  function setElText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function setElDisplay(id, display) {
    const el = document.getElementById(id);
    if (el) el.style.display = display;
  }

  function showWorkspaceShell(show) {
    const gate = document.getElementById('firebaseEntryGate');
    const shell = document.getElementById('appWorkspaceShell');
    if (gate) gate.style.display = show ? 'none' : 'flex';
    if (shell) shell.style.display = show ? 'flex' : 'none';
  }

  function renderGateContent(builder) {
    const body = document.getElementById('entryGateBody');
    if (!body) return;
    body.innerHTML = '';
    builder(body);
  }

  function createErrorBox(message) {
    const p = document.createElement('p');
    p.className = 'entry-error';
    p.setAttribute('role', 'alert');
    p.textContent = message;
    return p;
  }

  function applyBranding(ws) {
    if (!ws) return;
    const root = document.documentElement;
    if (ws.brandPrimaryColor && /^#[0-9a-fA-F]{6}$/.test(ws.brandPrimaryColor)) {
      root.style.setProperty('--color-primary', ws.brandPrimaryColor);
      root.style.setProperty('--color-primary-soft', `${ws.brandPrimaryColor}1A`);
    }
    if (ws.brandSecondaryColor && /^#[0-9a-fA-F]{6}$/.test(ws.brandSecondaryColor)) {
      root.style.setProperty('--color-secondary', ws.brandSecondaryColor);
      root.style.setProperty('--color-secondary-soft', `${ws.brandSecondaryColor}1A`);
    }
  }

  async function boot() {
    let cfg;
    try {
      const res = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
      if (!res.ok) throw new Error('Configurazione Firebase non trovata.');
      cfg = await res.json();
    } catch (err) {
      renderGateContent((container) => {
        const h = document.createElement('h2');
        h.className = 'entry-status-title';
        h.textContent = 'Configurazione non trovata';
        const p = document.createElement('p');
        p.className = 'entry-lead';
        p.textContent = err instanceof Error ? err.message : 'Impossibile leggere firebase-applet-config.json.';
        container.appendChild(h);
        container.appendChild(p);
      });
      return;
    }

    const app = getApps().length ? getApps()[0] : initializeApp(cfg);
    const auth = getAuth(app);
    let db;
    try {
      db = initializeFirestore(
        app,
        { experimentalForceLongPolling: true, useFetchStreams: false },
        cfg.firestoreDatabaseId
      );
    } catch {
      db = getFirestore(app, cfg.firestoreDatabaseId);
    }

    let activeGateTab = 'login';
    let pendingSignupDraft = null;

    async function doGoogleSignIn() {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      return signInWithPopup(auth, provider);
    }

    function buildRegistrationForm(options) {
      const form = document.createElement('form');
      form.className = 'entry-form';
      let errorEl = null;
      const setErr = (msg) => {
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

      let selectedPreset = 'business';
      const presetGrid = document.createElement('div');
      presetGrid.className = 'entry-preset-grid';
      const presets = [
        { id: 'essential', title: 'Essenziale', hint: 'Lavagna + Calendario' },
        { id: 'business', title: 'Business', hint: 'Operatività + Finanza' },
        { id: 'full', title: 'Suite Completa', hint: 'Tutti i moduli' },
      ];
      const presetButtons = [];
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

    function renderUnauthenticatedGate(urlWsId) {
      showWorkspaceShell(false);
      renderGateContent((container) => {
        const tabs = document.createElement('div');
        tabs.className = 'entry-tabs';
        tabs.setAttribute('role', 'tablist');

        const loginTab = document.createElement('button');
        loginTab.type = 'button';
        loginTab.className = `entry-tab ${activeGateTab === 'login' ? 'is-active' : ''}`;
        loginTab.textContent = 'Accedi';
        loginTab.addEventListener('click', () => {
          activeGateTab = 'login';
          renderUnauthenticatedGate(urlWsId);
        });

        const signupTab = document.createElement('button');
        signupTab.type = 'button';
        signupTab.className = `entry-tab ${activeGateTab === 'signup' ? 'is-active' : ''}`;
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

          let errNode = null;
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
              await doGoogleSignIn();
            } catch (err) {
              gBtn.disabled = false;
              errNode = createErrorBox(formatAuthError(err));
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
                await doGoogleSignIn();
              } catch (err) {
                pendingSignupDraft = null;
                throw new Error(formatAuthError(err));
              }
            },
          });
          container.appendChild(form);
        }
      });
    }

    function renderStatusCard(options) {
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

    async function saveRegistrationRequest(user, draft) {
      const email = (user.email || '').toLowerCase().slice(0, 200);
      const payload = {
        uid: user.uid,
        fullName: draft.fullName.trim().slice(0, 120) || (user.displayName || 'Nuovo Utente').slice(0, 120),
        email,
        organization: draft.organization.trim().slice(0, 120),
        requestedPreset: draft.requestedPreset,
        notes: draft.notes.trim().slice(0, 500),
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'registrationRequests', user.uid), payload);
      return payload;
    }

    function renderPendingRequestScreen(reqDoc, onRecheck) {
      renderStatusCard({
        title: reqDoc.status === 'rejected' ? 'Richiesta non approvata' : 'Iscrizione ricevuta',
        body:
          reqDoc.status === 'rejected'
            ? 'La richiesta associata a questo account non è stata attivata. Contatta l’amministratore.'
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
          void signOut(auth);
        },
      });
    }

    function renderTodayPulse(ws, items, boardUrl, userEmail, isAdmin) {
      const host = document.getElementById('tenantTodayPulse');
      if (!host) return;
      host.innerHTML = '';
      host.style.display = 'flex';

      const left = document.createElement('div');
      left.className = 'hub-pulse-main';
      const heading = document.createElement('div');
      heading.className = 'hub-pulse-head';
      const kicker = document.createElement('strong');
      kicker.textContent = ws ? 'Oggi nella tua Lavagna' : `Accesso attivo · ${userEmail}`;
      heading.appendChild(kicker);
      left.appendChild(heading);

      const preview = document.createElement('div');
      preview.className = 'hub-pulse-preview';
      preview.textContent = !ws && isAdmin
        ? 'Sei connesso come amministratore. Gestisci gli spazi clienti dal Backend Admin.'
        : items.length > 0
          ? `${items.length} attività programmate per oggi in lavagna.`
          : 'Giornata libera: apri la Lavagna Operativa per iniziare.';
      left.appendChild(preview);

      const actions = document.createElement('div');
      actions.className = 'hub-pulse-actions';
      const openBtn = document.createElement('a');
      openBtn.href = boardUrl;
      openBtn.className = 'btn btn-mini btn-primary';
      openBtn.innerHTML = '<span>Apri Lavagna →</span>';
      actions.appendChild(openBtn);

      const logoutBtn = document.createElement('button');
      logoutBtn.type = 'button';
      logoutBtn.className = 'btn btn-mini btn-ghost';
      logoutBtn.textContent = 'Esci';
      logoutBtn.addEventListener('click', () => {
        void signOut(auth);
      });
      actions.appendChild(logoutBtn);

      host.appendChild(left);
      host.appendChild(actions);
    }

    async function resolveWorkspaceAndRender(user) {
      const urlWsId = new URLSearchParams(window.location.search).get('workspace');
      const isSuperAdmin = Boolean(user.email && isSuperAdminEmail(user.email) && user.emailVerified);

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

      let isAdmin = isSuperAdmin;
      if (!isAdmin) {
        const aSnap = await withTimeout(getDoc(doc(db, 'admins', user.uid)), 8000, null);
        isAdmin = Boolean(aSnap && aSnap.exists());
      }
      setElDisplay('openAdminBackendBtn', isAdmin ? 'inline-flex' : 'none');

      let targetWs = null;
      if (urlWsId) {
        const snap = await withTimeout(getDoc(doc(db, 'workspaces', urlWsId)), 8000, null);
        if (snap && snap.exists()) targetWs = { id: snap.id, ...snap.data() };
      } else {
        const q = query(
          collection(db, 'workspaces'),
          where('clientEmail', '==', (user.email || '').toLowerCase()),
          limit(5)
        );
        const snaps = await withTimeout(getDocs(q), 8000, null);
        if (snaps) {
          const list = snaps.docs.map((d) => ({ id: d.id, ...d.data() }));
          targetWs = list.find((w) => w.status === 'active') || list[0] || null;
        }
      }

      if (targetWs && targetWs.status !== 'active' && !isAdmin) {
        renderStatusCard({
          title: 'Accesso temporaneamente sospeso',
          body: `Lo spazio "${targetWs.workspaceTitle}" non è attualmente attivo.`,
          secondaryLabel: 'Esci e cambia account',
          onSecondary: () => {
            void signOut(auth);
          },
        });
        return;
      }

      if (!isAdmin && !targetWs) {
        if (pendingSignupDraft) {
          const draft = pendingSignupDraft;
          pendingSignupDraft = null;
          try {
            const created = await saveRegistrationRequest(user, draft);
            renderPendingRequestScreen(created, () => void resolveWorkspaceAndRender(user));
            return;
          } catch {}
        }
        const reqSnap = await withTimeout(getDoc(doc(db, 'registrationRequests', user.uid)), 8000, null);
        if (reqSnap && reqSnap.exists()) {
          renderPendingRequestScreen(reqSnap.data(), () => void resolveWorkspaceAndRender(user));
          return;
        }
        showWorkspaceShell(false);
        renderGateContent((container) => {
          const h = document.createElement('h2');
          h.className = 'entry-status-title';
          h.textContent = 'Completa la tua iscrizione';
          const lead = document.createElement('p');
          lead.className = 'entry-lead';
          lead.textContent =
            'Il tuo account Google non è ancora associato a uno spazio operativo. Invia la richiesta per ricevere il tuo accesso personalizzato.';
          container.appendChild(h);
          container.appendChild(lead);
          container.appendChild(
            buildRegistrationForm({
              initialName: user.displayName || '',
              verifiedEmail: user.email || '',
              submitLabel: 'Invia richiesta di iscrizione',
              isGoogleAction: false,
              onSubmit: async (draft) => {
                const created = await saveRegistrationRequest(user, draft);
                renderPendingRequestScreen(created, () => void resolveWorkspaceAndRender(user));
              },
            })
          );
          const foot = document.createElement('div');
          foot.className = 'entry-switch-foot';
          const signOutBtn = document.createElement('button');
          signOutBtn.type = 'button';
          signOutBtn.className = 'entry-text-link';
          signOutBtn.textContent = 'Esci e usa un altro account Google';
          signOutBtn.addEventListener('click', () => void signOut(auth));
          foot.appendChild(signOutBtn);
          container.appendChild(foot);
        });
        return;
      }

      showWorkspaceShell(true);
      if (targetWs) {
        applyBranding(targetWs);
        setElText('workspaceGreetingTitle', targetWs.workspaceTitle);
        if (targetWs.welcomeMessage) setElText('workspaceUserSubtitle', targetWs.welcomeMessage);
      }
      window.WorkspaceHubTenantBridge?.applyClientWorkspace(targetWs, isAdmin);
      setElDisplay('localSyncStatusBar', isAdmin ? 'flex' : 'none');

      const boardUrl = targetWs
        ? `./lavagna.html?workspace=${encodeURIComponent(targetWs.id)}`
        : './lavagna.html';

      if (targetWs) {
        const itemsQ = query(
          collection(db, 'workspaces', targetWs.id, 'boardItems'),
          where('dateIso', '==', toLocalDateIso(new Date())),
          limit(40)
        );
        const snap = await withTimeout(getDocs(itemsQ), 8000, null);
        const items = snap ? snap.docs.map((d) => ({ id: d.id, ...d.data() })) : [];
        renderTodayPulse(targetWs, items, boardUrl, user.email || '', isAdmin);
      } else {
        renderTodayPulse(null, [], boardUrl, user.email || '', isAdmin);
      }
    }

    let authResolvedOnce = false;
    const initialUrlWsId = new URLSearchParams(window.location.search).get('workspace');
    const timer = window.setTimeout(() => {
      if (!authResolvedOnce) renderUnauthenticatedGate(initialUrlWsId);
    }, 3500);

    onAuthStateChanged(auth, async (user) => {
      authResolvedOnce = true;
      window.clearTimeout(timer);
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
  }

  void boot();
}
