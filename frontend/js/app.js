/**
 * Twiggy Genie — core runtime: DOM helpers, security utilities, session,
 * shared UI (navbar / footer / toasts / modals) and layout bootstrap.
 */
'use strict';

/* ============================ DOM helpers ============================ */
const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ===================== Security: output encoding =====================
 * Never interpolate user/server data into innerHTML without esc().
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
const esc = escapeHtml;

/* Allow only http/https targets — blocks javascript: / data: URL tricks */
function safeUrl(url, fallback = '#') {
  try {
    const u = new URL(url, location.href);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? url : fallback;
  } catch { return fallback; }
}

/* ============================ utilities ============================ */
const debounce = (fn, ms = 300) => {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
};
const uid = (p = 'id') => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const formatINR = (n) => CONFIG.CURRENCY + Number(n || 0).toLocaleString('en-IN');
const formatDate = (ts) => new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const initials = (name = '?') => name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();

/* Base64 that survives unicode payloads (token + stored data) */
const b64encode = (s) => btoa(unescape(encodeURIComponent(s)));
const b64decode = (s) => decodeURIComponent(escape(atob(s)));

/* ======================= safe localStorage layer ======================= */
const storage = {
  get(key, fallback = null) {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    try { return JSON.parse(raw); } catch { return raw; }
  },
  set(key, value) {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  },
  remove(key) { localStorage.removeItem(key); }
};
/* ============================= toasts ============================= */
function toast(message, type = 'info', ms = 3200) {
  let wrap = $('#toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'toast-wrap';
    document.body.appendChild(wrap);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="toast-ico" aria-hidden="true"></span><span class="toast-msg">${esc(message)}</span>`;
  wrap.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 350); }, ms);
}

/* ============================= modals =============================
 * `body` may be an HTML string (caller MUST pre-escape user data with
 * esc()) or a DOM node. Returns { close, el }.
 */
function openModal({ title, body, actions = [], dismissible = true, wide = false }) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        ${dismissible ? '<button type="button" class="icon-btn" data-close aria-label="Close dialog">&times;</button>' : ''}
      </div>
      <div class="modal-body"></div>
      ${actions.length ? '<div class="modal-foot"></div>' : ''}
    </div>`;
  const bodyEl = $('.modal-body', overlay);
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body instanceof Node) bodyEl.appendChild(body);
  const foot = $('.modal-foot', overlay);
  actions.forEach((a) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${a.class || 'btn-primary'}`;
    btn.textContent = a.label;
    btn.addEventListener('click', () => {
      const keepOpen = a.onClick && a.onClick(bodyEl, close) === false;
      if (!keepOpen) close();
    });
    foot.appendChild(btn);
  });
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && dismissible) close(); };
  if (dismissible) overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  const x = $('[data-close]', overlay);
  if (x) x.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  const first = $('input, select, textarea, button:not([data-close])', bodyEl);
  if (first) first.focus();
  return { close, el: overlay };
}

function confirmDialog(message, { title = 'Please confirm', confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    openModal({
      title,
      body: `<p class="muted">${esc(message)}</p>`,
      actions: [
        { label: 'Cancel', class: 'btn-ghost', onClick: () => resolve(false) },
        { label: confirmLabel, class: danger ? 'btn-danger' : 'btn-primary', onClick: () => resolve(true) },
      ],
    });
  });
}

/* ======================= session & route guards ======================= */
function getSession() {
  const token = storage.get(CONFIG.TOKEN_KEY);
  if (!token) return null;
  try {
    const parts = String(token).split('.');
    if (parts.length !== 3) throw new Error('bad token');
    const payload = JSON.parse(b64decode(parts[1]));
    if (!payload.exp || payload.exp * 1000 < Date.now()) { logout(false); return null; }
    return payload;
  } catch { logout(false); return null; }
}


function getCurrentUser() {
  if (!CONFIG.MOCK_MODE) {
    try {
      const token = localStorage.getItem(CONFIG.TOKEN_KEY || 'fh_token');
      const rawUser = localStorage.getItem(CONFIG.USER_KEY || 'fh_user');
      if (!token || !rawUser) return null;
      return JSON.parse(rawUser);
    } catch { return null; }
  }
  const s = getSession();
  if (!s) return null;
  const db = readDB();
  return db.users.find((x) => x.id === s.uid) || null;
}

function isLoggedIn() {
  if (!CONFIG.MOCK_MODE) {
    return !!(localStorage.getItem(CONFIG.TOKEN_KEY || 'fh_token')
           && localStorage.getItem(CONFIG.USER_KEY || 'fh_user'));
  }
  return !!getSession();
}

function renderNavbar(active) {
  document.querySelectorAll('header.navbar').forEach((n) => n.remove());
  const root = window.FH_ROOT || '';
  const loggedIn = isLoggedIn();
  const user = loggedIn ? getCurrentUser() : null;

  const links = NAV_LINKS.map((l) =>
    `<a class="nav-link ${l.key === active ? 'active' : ''}" href="${root}${l.href}">${l.label}</a>`).join('');

  let right;
  if (!loggedIn || !user) {
    right = `
      <a class="btn btn-ghost btn-sm" href="${root}pages/login.html">Log in</a>
      <a class="btn btn-primary btn-sm" href="${root}pages/signup.html">Sign up</a>`;
  } else {
    const dash = {
      admin: 'dashboards/admin.html',
      restaurant_owner: 'dashboards/owner.html',
      delivery_partner: 'pages/delivery.html',
    }[user.role];
    right = `
      <a class="icon-btn cart-btn" href="${root}pages/checkout.html" aria-label="View cart">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="9" cy="21" r="1.5"/><circle cx="19" cy="21" r="1.5"/><path d="M2 3h3l2.6 12.4a2 2 0 0 0 2 1.6h8.8a2 2 0 0 0 2-1.6L22 7H6"/></svg>
        <span class="cart-badge" id="cartBadge" style="display:${cartCount() ? 'inline-flex' : 'none'}">${cartCount()}</span>
      </a>
      <div class="nav-user">
        <button type="button" class="avatar" id="userMenuBtn" aria-haspopup="true" aria-label="Account menu">${esc(initials(user.name))}</button>
        <div class="user-dropdown" id="userDropdown" hidden>
          <div class="ud-head"><strong>${esc(user.name || '')}</strong><small>${esc(user.email || '')}</small></div>
          <a href="${root}pages/profile.html">My profile</a>
          <a href="${root}pages/orders.html">My orders</a>
          ${dash ? `<a href="${root}${dash}">Dashboard</a>` : ''}
          <a href="#" id="logoutBtn" class="ud-danger">Log out</a>
        </div>
      </div>`;
  }

  const header = document.createElement('header');
  header.className = 'navbar';
  header.innerHTML = `
    <div class="container nav-inner">
      <a class="brand" href="${root}index.html"><span class="brand-mark" aria-hidden="true">🍔</span> Twiggy <span class="brand-red">Genie</span></a>
      <nav class="nav-links" id="navLinks" aria-label="Primary">${links}</nav>
      <div class="nav-actions">${right}</div>
      <button type="button" class="icon-btn nav-burger" id="navBurger" aria-label="Toggle menu" aria-expanded="false">☰</button>
    </div>`;
  document.body.prepend(header);

  $('#navBurger')?.addEventListener('click', () => {
    const linksEl = $('#navLinks');
    const open = linksEl.classList.toggle('open');
    $('#navBurger').setAttribute('aria-expanded', String(open));
  });
  const btn = $('#userMenuBtn');
  const dd = $('#userDropdown');
  if (btn && dd) {
    btn.addEventListener('click', (e) => { e.stopPropagation(); dd.hidden = !dd.hidden; });
    document.addEventListener('click', (e) => { if (!dd.hidden && !dd.contains(e.target)) dd.hidden = true; });
    $('#logoutBtn')?.addEventListener('click', (e) => { e.preventDefault(); logout(); });
  }
}

function initLayout({ active = '', title = '' } = {}) {
  if (title) document.title = `${title} · ${CONFIG.APP_NAME}`;
  renderNavbar(active);
  renderFooter();
}


async function logout(redirect = true) {
  try { await api.post('/auth/logout', {}); } catch {}
  localStorage.removeItem(CONFIG.TOKEN_KEY);
  localStorage.removeItem(CONFIG.USER_KEY);
  localStorage.removeItem(CONFIG.CART_KEY);
  if (redirect) location.href = (window.FH_ROOT || '') + 'pages/login.html';
}

function loginPath()  { return (window.FH_ROOT || '') + 'pages/login.html'; }
function homeForRole(role) {
  const r = window.FH_ROOT || '';
  return {
    customer:          r + 'pages/restaurants.html',
    restaurant_owner:  r + 'pages/owner.html',
    delivery_partner:  r + 'pages/delivery.html',
    admin:             r + 'dashboards/admin.html',
  }[role] || r + 'index.html';
}

/* Redirects to login (or the role home) when the page is protected. */
function requireAuth(roles = []) {
  const s = getSession();
  if (!s) {
    sessionStorage.setItem('fh_redirect', location.pathname);
    location.href = loginPath();
    return null;
  }
  if (roles.length && !roles.includes(s.role)) {
    toast('Your account does not have access to that page.', 'error');
    location.href = homeForRole(s.role);
    return null;
  }
  return s;
}

/* ===================== shared visual fragments ===================== */
const GRADS = [
  ['#e23744', '#f5576c'], ['#f2994a', '#f2c94c'], ['#11998e', '#38ef7d'],
  ['#667eea', '#764ba2'], ['#f857a6', '#ff5858'], ['#4568dc', '#b06ab3'],
  ['#eb3349', '#f45c43'], ['#1f4037', '#99f2c8'],
];
function coverStyle(seed) {
  let h = 0;
  for (const c of String(seed)) h = (Math.imul(31, h) + c.charCodeAt(0)) >>> 0;
  const g = GRADS[h % GRADS.length];
  return `background:linear-gradient(135deg,${g[0]},${g[1]});`;
}
const CUISINE_EMOJI = [
  [/pizza/i, '🍕'], [/burger/i, '🍔'], [/biryani|north indian/i, '🍛'],
  [/chinese|asian|ramen|japanese/i, '🍜'], [/south indian/i, '🥞'],
  [/salad|healthy/i, '🥗'], [/dessert|cake/i, '🍰'], [/chai|beverage|coffee/i, '🍵'],
  [/seafood/i, '🦐'], [/ice cream/i, '🍨'],
];
function emojiFor(r) {
  for (const [re, e] of CUISINE_EMOJI) if (re.test(r.cuisines.join(' '))) return e;
  return '🍽️';
}
const coverHtml = (r, cls = 'cover') =>
  `<div class="${cls}" style="${coverStyle(r.name)}"><span aria-hidden="true">${emojiFor(r)}</span></div>`;

const ratingPill = (rating) => `<span class="rating-pill ${rating >= 4.0 ? 'good' : rating >= 3.0 ? 'avg' : 'bad'}">${Number(rating).toFixed(1)} ★</span>`;

const ORDER_FLOW = ['PLACED', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const STATUS_LABEL = {
  PLACED: 'Placed', CONFIRMED: 'Confirmed', PREPARING: 'Preparing',
  READY: 'Ready for pickup', OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};

/* ======================= navbar & footer ======================= */
const NAV_LINKS = [
  { href: 'index.html',              key: 'home',        label: 'Home' },
  { href: 'pages/restaurants.html',  key: 'restaurants', label: 'Restaurants' },
  
  { href: 'pages/orders.html',       key: 'orders',      label: 'Orders' },
  { href: 'pages/ai-assistant.html', key: 'ai',          label: 'AI Assistant' },
];


function cartCount() {
  const cart = storage.get(CONFIG.CART_KEY, { restaurantId: null, items: {} });
  return Object.values(cart.items || {}).reduce((a, b) => a + b, 0);
}
function updateCartBadge() {
  const badge = $('#cartBadge');
  if (!badge) return;
  const n = cartCount();
  badge.textContent = n;
  badge.style.display = n ? 'inline-flex' : 'none';
}

function renderNavbar(active) {
  const root = window.FH_ROOT || '';
  const s = getSession();
  const user = s ? getCurrentUser() : null;

  const links = NAV_LINKS.map((l) =>
    `<a class="nav-link ${l.key === active ? 'active' : ''}" href="${root}${l.href}">${l.label}</a>`).join('');

  let right;
  if (!s) {
    right = `
      <a class="btn btn-ghost btn-sm" href="${root}pages/login.html">Log in</a>
      <a class="btn btn-primary btn-sm" href="${root}pages/signup.html">Sign up</a>`;
  } else {
    const dash = {
      admin: 'dashboards/admin.html',
      restaurant_owner: 'pages/owner.html',
      delivery_partner: 'pages/delivery.html',
    }[s.role];
    right = `
      ${s.role === 'customer' ? `
      <a class="icon-btn cart-btn" href="${root}pages/checkout.html" aria-label="View cart">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="9" cy="21" r="1.5"/><circle cx="19" cy="21" r="1.5"/><path d="M2 3h3l2.6 12.4a2 2 0 0 0 2 1.6h8.8a2 2 0 0 0 2-1.6L22 7H6"/></svg>
        <span class="cart-badge" id="cartBadge" style="display:${cartCount() ? 'inline-flex' : 'none'}">${cartCount()}</span>
      </a>` : ''}
      <div class="nav-user">
        <button type="button" class="avatar" id="userMenuBtn" aria-haspopup="true" aria-label="Account menu">${esc(initials(user?.name))}</button>
        <div class="user-dropdown" id="userDropdown" hidden>
          <div class="ud-head"><strong>${esc(user?.name || '')}</strong><small>${esc(user?.email || '')}</small></div>
          <a href="${root}pages/profile.html">My profile</a>
          <a href="${root}pages/orders.html">My orders</a>
          ${dash ? `<a href="${root}${dash}">Dashboard</a>` : ''}
          <a href="#" id="logoutBtn" class="ud-danger">Log out</a>
        </div>
      </div>`;
  }

  const header = document.createElement('header');
  header.className = 'navbar';
  header.innerHTML = `
    <div class="container nav-inner">
      <a class="brand" href="${root}index.html"><span class="brand-mark" aria-hidden="true">🍔</span> Twiggy <span class="brand-red">Genie</span></a>
      <nav class="nav-links" id="navLinks" aria-label="Primary">${links}</nav>
      <div class="nav-actions">${right}</div>
      <button type="button" class="icon-btn nav-burger" id="navBurger" aria-label="Toggle menu" aria-expanded="false">☰</button>
    </div>`;
  document.body.prepend(header);

  $('#navBurger')?.addEventListener('click', () => {
    const links = $('#navLinks');
    const open = links.classList.toggle('open');
    $('#navBurger').setAttribute('aria-expanded', String(open));
  });
  const btn = $('#userMenuBtn');
  const dd = $('#userDropdown');
  if (btn && dd) {
    btn.addEventListener('click', (e) => { e.stopPropagation(); dd.hidden = !dd.hidden; });
    document.addEventListener('click', (e) => { if (!dd.hidden && !dd.contains(e.target)) dd.hidden = true; });
    $('#logoutBtn')?.addEventListener('click', (e) => { e.preventDefault(); logout(); });
  }
}

function renderFooter() {
  document.querySelectorAll('footer').forEach((f) => f.remove());

  const root = window.FH_ROOT || '';
  const f = document.createElement('footer');
  f.className = 'footer';
  f.innerHTML = `
    <div class="container footer-grid">
      <div class="f-col f-brand">
        <a class="brand" href="${root}index.html"><span class="brand-mark" aria-hidden="true">🍔</span> Twiggy <span class="brand-red">Genie</span></a>
        <p class="muted">Better food for more people. Discover great places to eat around you and get your favourites delivered hot and fast.</p>
      </div>
      <div class="f-col">
        <h4>Company</h4>
        <a href="${root}pages/restaurants.html">All restaurants</a>
        <a href="${root}pages/ai-assistant.html">AI food assistant</a>
        <a href="${root}pages/orders.html">Track your order</a>
      </div>
      <div class="f-col">
        <h4>For partners</h4>
        <a href="${root}pages/login.html">Restaurant owner login</a>
        <a href="${root}pages/login.html">Delivery partner login</a>
        <a href="${root}pages/login.html">Admin console</a>
      </div>
      <div class="f-col">
        <h4>Legal</h4>
        <a href="#">Terms</a><a href="#">Privacy</a><a href="#">Security</a>
      </div>
    </div>
    <div class="footer-bar"><div class="container">© 2026 Twiggy Genie Technologies Pvt. Ltd.</div></div>`;
  document.body.appendChild(f);
}

/* ======================= page bootstrap ======================= */
function initLayout({ active = '', title = '' } = {}) {
  if (title) document.title = `${title} · ${CONFIG.APP_NAME}`;
  renderNavbar(active);
  renderFooter();
}
