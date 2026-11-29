import { db, getWho, setWho } from './supabase.js';
import { createStore } from './store.js';
import portalHTML from './portal.html?raw';
import './portal.css';
import './hub.css';
import './style.css';

const app = document.getElementById('app');
const shell = (inner, cls = '') => `<div class="auth ${cls}"><div class="card"><div class="auth-logo"><img src="/logo_white.png" alt=""></div>${inner}</div></div>`;

function loginScreen() {
  app.innerHTML = shell(`
    <h1>Coach Portal</h1><p class="muted">Twice the Lean</p>
    <form id="f">
      <label for="e">Email</label><input id="e" type="email" autocomplete="username" required>
      <label for="p">Password</label><input id="p" type="password" autocomplete="current-password" required>
      <button>Log in</button><div class="err" id="err"></div>
    </form>`, 'login');
  document.getElementById('f').onsubmit = async ev => {
    ev.preventDefault();
    const { error } = await db.auth.signInWithPassword({ email: document.getElementById('e').value.trim(), password: document.getElementById('p').value });
    const err = document.getElementById('err'); // gone already if the login worked
    if (err) err.textContent = !error ? '' : error.message === 'Invalid login credentials' ? 'Wrong email or password.' : 'Login failed: ' + error.message;
  };
}

// Two ways of knowing who is using the portal:
//   EMAIL_LOGIN = false (now, while testing): one shared login, then a screen to pick your name.
//   EMAIL_LOGIN = true  (the plan for go-live): every coach has their own login and their name is the first word of their email (shrutika@... is Shrutika).
const EMAIL_LOGIN = false;
const OWNER = 'Harsh';
const nameOf = email => { const w = String(email || '').split('@')[0].split(/[^A-Za-z]/)[0]; return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ''; };
let LOGIN = '';
const whoNow = () => EMAIL_LOGIN ? ((LOGIN === OWNER && getWho()) || LOGIN) : getWho();
const picking = () => EMAIL_LOGIN ? (LOGIN === OWNER && localStorage.getItem('ttl-pick') === '1') : (!getWho() || localStorage.getItem('ttl-pick') === '1');

async function whoScreen() {
  let team = [], gone = [];
  try { const { data } = await db.from('settings').select('key,value').in('key', ['coaches', 'coaches_removed']);
    for (const r of data || []) if (Array.isArray(r.value)) { if (r.key === 'coaches') team = r.value; else gone = r.value; } } catch (_) {}
  const names = [...new Set([OWNER, 'Shrutika', ...team])].filter(n => n === OWNER || !gone.includes(n));
  const safe = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  app.innerHTML = shell(EMAIL_LOGIN
    ? `<h1>View the portal as</h1><p class="muted">Only you see this screen. Changes are logged under the name you pick.</p>`
    : `<h1>Who's using the portal?</h1><p class="muted">Your changes are logged under this name. You can switch it later.</p>`)
    .replace('</div></div>', names.map((n, i) => `<button ${i ? 'class="ghost" ' : ''}data-w="${safe(n)}">${safe(n)}</button>`).join('') + '</div></div>');
  const enter = n => { setWho(EMAIL_LOGIN && n === OWNER ? '' : n); localStorage.removeItem('ttl-pick'); render(); };
  app.querySelectorAll('[data-w]').forEach(b => b.onclick = () => EMAIL_LOGIN ? enter(b.dataset.w) : pinScreen(b.dataset.w, enter));
}

// ---- Personal PIN on each name (shared login). Set on first use, asked again on any other device. ----
// Stored as a salted SHA-256 hash in settings ('pin:<name>'). A light lock on the screen: it keeps teammates out of
// each other's side of the portal; it is not a replacement for the login itself.
const pinKey = n => 'pin:' + n, okKey = n => 'ttl-pin-ok:' + n;
async function pinHash(name, salt, pin) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ttl:${name}:${salt}:${pin}`));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function pinScreen(name, enter) {
  let rec = null;
  try { const { data } = await db.from('settings').select('value').eq('key', pinKey(name)).maybeSingle(); rec = data && data.value; } catch (_) {}
  if (rec && rec.h && localStorage.getItem(okKey(name)) === rec.h) return enter(name); // this device already unlocked this name
  const safe = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const setting = !(rec && rec.h);
  app.innerHTML = shell(`
    <h1>${setting ? `Set your PIN, ${safe(name)}` : `Hi ${safe(name)}`}</h1>
    <p class="muted">${setting ? 'Choose a 4-digit PIN. You will need it the first time you open the portal on another device.' : 'Enter your 4-digit PIN.'}</p>
    <form id="pinF" autocomplete="off">
      <label for="pin1">${setting ? 'New PIN' : 'PIN'}</label>
      <input id="pin1" class="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off">
      ${setting ? '<label for="pin2">Type it again</label><input id="pin2" class="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off">' : ''}
      <p class="err" id="pinErr" role="alert"></p>
      <button type="submit">${setting ? 'Save PIN and continue' : 'Continue'}</button>
      <button type="button" class="link" id="pinBack">Not ${safe(name)}? Go back</button>
      ${setting ? '' : '<p class="muted small">Forgot it? Ask Harsh to reset your PIN from Manage team.</p>'}
    </form>`);
  const p1 = document.getElementById('pin1'), err = document.getElementById('pinErr');
  p1.focus();
  document.getElementById('pinBack').onclick = () => whoScreen();
  let tries = 0;
  document.getElementById('pinF').onsubmit = async e => {
    e.preventDefault();
    const a = p1.value.trim();
    if (!/^\d{4}$/.test(a)) { err.textContent = 'The PIN is 4 digits.'; return; }
    if (setting) {
      if (a !== document.getElementById('pin2').value.trim()) { err.textContent = 'The two PINs do not match.'; return; }
      const salt = crypto.getRandomValues(new Uint32Array(2)).join('-'), h = await pinHash(name, salt, a);
      const { error } = await db.from('settings').upsert({ key: pinKey(name), value: { h, salt, at: new Date().toISOString() } });
      if (error) { err.textContent = 'Could not save the PIN: ' + error.message; return; }
      localStorage.setItem(okKey(name), h);
      return enter(name);
    }
    if (tries >= 5) { err.textContent = 'Too many wrong tries. Wait a minute and try again.'; return; }
    const h = await pinHash(name, rec.salt, a);
    if (h !== rec.h) { tries++; p1.value = ''; err.textContent = 'Wrong PIN.'; if (tries >= 5) setTimeout(() => { tries = 0; }, 60e3); return; }
    localStorage.setItem(okKey(name), h);
    enter(name);
  };
}

// Log out forgets who was using this device and every PIN unlock on it,
// so the next login always asks for the name and the PIN again.
async function logOut() {
  try {
    setWho('');
    Object.keys(localStorage).filter(k => k.startsWith('ttl-pin-ok:') || k === 'ttl-pick').forEach(k => localStorage.removeItem(k));
  } catch (_) {}
  await db.auth.signOut();
  location.reload();
}

const QUIET = '<div class="boot-q" role="status" aria-label="Loading"><span></span></div>';
let started = false;
async function portal() {
  if (started) return;
  started = true;
  const who = whoNow();
  // A quiet loader in the app's own background: a reload should feel like staying where you were, not like going back to the login card.
  app.innerHTML = QUIET;
  const store = createStore(who);
  try { await store.load(); }
  catch (err) {
    started = false;
    app.innerHTML = shell(`<h1>Could not load the portal</h1><p class="muted">${String(err.message || err).replace(/</g, '&lt;')}</p><button id="again">Try again</button>`);
    document.getElementById('again').onclick = () => portal();
    return;
  }
  window.TTL_STORE = store;
  window.TTL_WHO = who;
  document.title = 'Coach Portal';
  // Keep the loading card on top until Home / Dashboard are ready, so the client list never flashes first on a reload.
  const boot = document.createElement('div');
  boot.id = 'boot';
  boot.innerHTML = QUIET;
  document.body.appendChild(boot);
  app.innerHTML = portalHTML;
  document.getElementById('whoName').textContent = who;
  window.TTL_CAN_SWITCH = !EMAIL_LOGIN || LOGIN === OWNER;
  const sw = document.getElementById('whoSwitch');
  if (window.TTL_CAN_SWITCH) sw.onclick = () => { localStorage.setItem('ttl-pick', '1'); location.reload(); };
  else { if (sw.nextSibling && sw.nextSibling.nodeType === 3) sw.nextSibling.remove(); sw.remove(); }
  if (EMAIL_LOGIN && store.removed().includes(LOGIN)) { // a deleted coach cannot get in, even if their login still exists in Supabase
    boot.remove();
    app.innerHTML = shell(`<h1>Access removed</h1><p class="muted">This login is no longer part of the Twice the Lean portal.</p><button id="bye">Log out</button>`);
    document.getElementById('bye').onclick = logOut;
    return;
  }
  if (EMAIL_LOGIN && !store.coaches().includes(who)) store.addCoach(who).catch(() => {}); // a new login joins the team lists the first time they open the portal
  document.getElementById('logOut').onclick = logOut;

  // Excel export for the Sheet; the library loads only when someone exports.
  window.TTL_EXPORT = async (tabs, fileName) => {
    const { default: writeExcelFile } = await import('write-excel-file/browser');
    await writeExcelFile(tabs.map(t => ({ sheet: t.sheet, stickyRowsCount: 1, stickyColumnsCount: 1,
      data: [t.header.map(h => ({ value: h, fontWeight: 'bold' })), ...t.rows.map(r => r.map(v => v === '' ? null : v))] }))).toFile(fileName);
  };

  // The portal and the Sheet are the demo's own scripts (public/), loaded in order.
  const load = src => new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fail; document.body.appendChild(s); });
  // The login token for the server functions (Brain, Notion). Set before any screen loads, so a Dashboard opened straight after a refresh is already signed in.
  window.TTL_TOKEN = async () => (await db.auth.getSession()).data.session?.access_token || '';
  try {
    await load('/portal.js');
    await load('/sheet.js');
    store.fireAll();
    await load('/hub.js'); // Home screen + Dashboard, on top of the portal and the Sheet
    await load('/brain.js');
  } finally { boot.remove(); }

  // Pick up the other coach's changes when coming back to the tab, and every 5 minutes.
  const refresh = () => { if (document.visibilityState === 'visible') store.reload().catch(() => {}); };
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 5 * 60e3);
}

async function render() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) { if (started) location.reload(); return loginScreen(); }
  LOGIN = nameOf(session.user.email);
  if (EMAIL_LOGIN && !LOGIN) { app.innerHTML = shell(`<h1>This login has no name</h1><p class="muted">The email must start with the coach's first name, like shrutika@…</p>`); return; }
  if (picking() && !started) return whoScreen();
  portal();
}

// Deferred on purpose: Supabase waits for this callback, and render() itself asks Supabase for data, so running it inline would lock up.
db.auth.onAuthStateChange(() => { setTimeout(render, 0); });
render();
