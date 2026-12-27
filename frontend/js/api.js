/**
 * Twiggy Genie — API layer.
 * Single `api` interface used by every page. In MOCK_MODE it routes to an
 * in-browser mock of a REST backend (latency + auth + validation included).
 * With MOCK_MODE=false it performs real fetch() calls to API_BASE_URL.
 */
'use strict';

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mockLatency = () => CONFIG.MOCK_LATENCY[0] + Math.random() * (CONFIG.MOCK_LATENCY[1] - CONFIG.MOCK_LATENCY[0]);

/* ------------------------------ tokens ------------------------------ */
function makeToken(user) {
  const payload = {
    uid: user.id, role: user.role, name: user.name,
    exp: Date.now() + CONFIG.SESSION_TTL_HOURS * 3600 * 1000,
  };
  const body = b64encode(JSON.stringify(payload)).replace(/=+$/, '');
  const sig = demoHash(body + '.Twiggy Genie-demo-secret');
  return `fh.${body}.${sig}`;
}
function tokenPayload() {
  const t = storage.get(CONFIG.TOKEN_KEY);
  if (!t) return null;
  try {
    const p = String(t).split('.');
    if (p.length !== 3 || demoHash(p[1] + '.Twiggy Genie-demo-secret') !== p[2]) return null;
    const payload = JSON.parse(b64decode(p[1]));
    return payload.exp > Date.now() ? payload : null;
  } catch { return null; }
}
const publicUser = (u) => { const { passwordHash, ...safe } = u; return safe; };

/* ------------------------- pricing (server-side) ------------------------- */
function computeBill(items) {
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const gst = Math.round(subtotal * CONFIG.GST_PERCENT / 100);
  const deliveryFee = subtotal >= CONFIG.FREE_DELIVERY_ABOVE || subtotal === 0 ? 0 : CONFIG.DELIVERY_FEE;
  const platformFee = CONFIG.PLATFORM_FEE;
  return { subtotal, gst, deliveryFee, platformFee, total: subtotal + gst + deliveryFee + platformFee };
}

/* --------------------------- mock router --------------------------- */
function mockRoute(method, path, body = {}, query = {}) {
  const db = readDB();
  const seg = path.split('/').filter(Boolean);
  const authed = () => {
    const t = tokenPayload();
    if (!t) throw new ApiError(401, 'Please log in to continue.');
    return t;
  };
  const mustUser = () => {
    const t = authed();
    const u = db.users.find((x) => x.id === t.uid && x.active !== false);
    if (!u) throw new ApiError(401, 'Account not found or disabled.');
    return u;
  };
  const ok = (data) => ({ data });
  const save = (data) => { writeDB(db); return ok(data); };
  const findRestaurant = (id) => {
    const r = db.restaurants.find((x) => x.id === id);
    if (!r) throw new ApiError(404, 'Restaurant not found.');
    return r;
  };

  /* ------------------------------ auth ------------------------------ */
  if (seg[0] === 'auth' && seg[1] === 'signup' && method === 'POST') {
    const { name, email, phone, password } = body;
    if (!name || name.trim().length < 2) throw new ApiError(422, 'Please enter your full name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email || '')) throw new ApiError(422, 'Please enter a valid email address.');
    if (!/^\d{10}$/.test(String(phone || '').replace(/\D/g, '').slice(-10))) throw new ApiError(422, 'Please enter a valid 10-digit phone number.');
    if (!password || password.length < 8 || !/[a-zA-Z]/.test(password) || !/\d/.test(password)) throw new ApiError(422, 'Password must be 8+ characters with letters and numbers.');
    if (db.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) throw new ApiError(409, 'An account with this email already exists.');
    const user = {
      id: uid('u'), name: name.trim(), email: email.trim().toLowerCase(), phone: phone.trim(),
      passwordHash: demoHash(password), role: 'customer',
      address: { line: '', city: 'Bengaluru', pincode: '' }, active: true, createdAt: Date.now(),
    };
    db.users.push(user);
    storage.set(CONFIG.TOKEN_KEY, makeToken(user));
    return save({ user: publicUser(user), token: storage.get(CONFIG.TOKEN_KEY) });
  }

  if (seg[0] === 'auth' && seg[1] === 'login' && method === 'POST') {
    const { email, password } = body;
    const user = db.users.find((u) => u.email.toLowerCase() === String(email || '').toLowerCase());
    if (!user || user.passwordHash !== demoHash(password || '')) throw new ApiError(401, 'Incorrect email or password.');
    if (user.active === false) throw new ApiError(403, 'This account has been disabled. Contact support.');
    storage.set(CONFIG.TOKEN_KEY, makeToken(user));
    return ok({ user: publicUser(user), token: storage.get(CONFIG.TOKEN_KEY) });
  }

  if (seg[0] === 'auth' && seg[1] === 'me' && method === 'GET') {
    return ok({ user: publicUser(mustUser()) });
  }

  if (seg[0] === 'auth' && seg[1] === 'profile' && method === 'PATCH') {
    const u = mustUser();
    const { name, phone, address } = body;
    if (name && name.trim().length >= 2) u.name = name.trim();
    if (phone && /^\d{10}$/.test(String(phone).replace(/\D/g, '').slice(-10))) u.phone = phone.trim();
    if (address && typeof address === 'object') u.address = { ...u.address, line: String(address.line || '').slice(0, 200), city: String(address.city || '').slice(0, 80), pincode: String(address.pincode || '').slice(0, 6) };
    return save({ user: publicUser(u) });
  }

  if (seg[0] === 'auth' && seg[1] === 'password' && method === 'POST') {
    const u = mustUser();
    const { currentPassword, newPassword } = body;
    if (u.passwordHash !== demoHash(currentPassword || '')) throw new ApiError(401, 'Current password is incorrect.');
    if (!newPassword || newPassword.length < 8 || !/[a-zA-Z]/.test(newPassword) || !/\d/.test(newPassword)) throw new ApiError(422, 'New password must be 8+ characters with letters and numbers.');
    u.passwordHash = demoHash(newPassword);
    return save({ success: true });
  }

  /* --------------------------- restaurants --------------------------- */
  if (seg[0] === 'restaurants' && seg.length === 1 && method === 'GET') {
    let list = [...db.restaurants];
    const q = String(query.q || '').trim().toLowerCase();
    if (q) list = list.filter((r) => r.name.toLowerCase().includes(q) || r.cuisines.join(' ').toLowerCase().includes(q) || r.area.toLowerCase().includes(q));
    if (query.cuisine) list = list.filter((r) => r.cuisines.includes(query.cuisine));
    if (query.veg === 'true') list = list.filter((r) => r.veg);
    if (query.open === 'true') list = list.filter((r) => r.isOpen);
    switch (query.sort) {
      case 'rating':   list.sort((a, b) => b.rating - a.rating); break;
      case 'cost-asc': list.sort((a, b) => a.costForTwo - b.costForTwo); break;
      case 'cost-desc':list.sort((a, b) => b.costForTwo - a.costForTwo); break;
      case 'time':     list.sort((a, b) => a.deliveryTimeMin - b.deliveryTimeMin); break;
      default:         list.sort((a, b) => Number(b.promoted) - Number(a.promoted) || b.rating - a.rating);
    }
    return ok({ restaurants: list });
  }

  if (seg[0] === 'restaurants' && seg.length === 2 && method === 'GET') {
    return ok({ restaurant: findRestaurant(seg[1]) });
  }

  /* ------------------------- owner menu CRUD ------------------------- */
  if (seg[0] === 'restaurants' && seg.length === 3 && seg[2] === 'menu-items' && method === 'POST') {
    const u = mustUser();
    if (u.role !== 'restaurant_owner') throw new ApiError(403, 'Only restaurant owners can manage menus.');
    const r = findRestaurant(seg[1]);
    if (r.ownerId !== u.id) throw new ApiError(403, 'You do not own this restaurant.');
    const { name, price, desc, veg, category } = body;
    if (!name || name.trim().length < 2) throw new ApiError(422, 'Dish name is required.');
    const p = Math.round(Number(price));
    if (!Number.isFinite(p) || p <= 0 || p > 100000) throw new ApiError(422, 'Enter a valid price.');
    const catName = String(category || 'Mains').slice(0, 60);
    let c = r.menu.find((x) => x.category.toLowerCase() === catName.toLowerCase());
    if (!c) { c = { category: catName, items: [] }; r.menu.push(c); }
    const item = { id: uid('mi'), name: name.trim().slice(0, 80), price: p, desc: String(desc || '').slice(0, 200), veg: !!veg, available: true };
    c.items.push(item);
    return save({ item });
  }

  if (seg[0] === 'menu-items' && seg.length === 2) {
    const u = mustUser();
    const id = seg[1];
    for (const r of db.restaurants) {
      for (const c of r.menu) {
        const idx = c.items.findIndex((i) => i.id === id);
        if (idx === -1) continue;
        if (u.role !== 'admin' && r.ownerId !== u.id) throw new ApiError(403, 'You do not own this restaurant.');
        if (method === 'PATCH') {
          const it = c.items[idx];
          const { name, price, desc, veg, available } = body;
          if (name !== undefined) it.name = String(name).trim().slice(0, 80) || it.name;
          if (price !== undefined) { const p = Math.round(Number(price)); if (Number.isFinite(p) && p > 0) it.price = p; }
          if (desc !== undefined) it.desc = String(desc).slice(0, 200);
          if (veg !== undefined) it.veg = !!veg;
          if (available !== undefined) it.available = !!available;
          return save({ item: it });
        }
        if (method === 'DELETE') { c.items.splice(idx, 1); return save({ success: true }); }
      }
    }
    throw new ApiError(404, 'Menu item not found.');
  }

  /* ------------------------------ orders ------------------------------ */
  if (seg[0] === 'orders' && seg.length === 1 && method === 'GET') {
    const u = mustUser();
    if (u.role === 'admin') return ok({ orders: [...db.orders].sort((a, b) => b.createdAt - a.createdAt) });
    if (u.role === 'restaurant_owner') {
      const rid = u.restaurantId;
      return ok({ orders: db.orders.filter((o) => o.restaurantId === rid).sort((a, b) => b.createdAt - a.createdAt) });
    }
    if (u.role === 'delivery_partner') {
      return ok({
        mine: db.orders.filter((o) => o.riderId === u.id && !['DELIVERED', 'CANCELLED'].includes(o.status)).sort((a, b) => b.createdAt - a.createdAt),
        available: db.orders.filter((o) => o.status === 'READY' && !o.riderId).sort((a, b) => b.createdAt - a.createdAt),
        delivered: db.orders.filter((o) => o.riderId === u.id && o.status === 'DELIVERED'),
      });
    }
    return ok({ orders: db.orders.filter((o) => o.userId === u.id).sort((a, b) => b.createdAt - a.createdAt) });
  }

  if (seg[0] === 'orders' && seg[1] === 'preview' && method === 'POST') {
    mustUser();
    const { restaurantId, items } = body;
    const r = findRestaurant(restaurantId);
    const priced = validateAndPrice(r, items);
    return ok({ bill: computeBill(priced), restaurant: { id: r.id, name: r.name, deliveryTimeMin: r.deliveryTimeMin } });
  }

  if (seg[0] === 'orders' && seg.length === 1 && method === 'POST') {
    const u = mustUser();
    if (u.role !== 'customer') throw new ApiError(403, 'Only customers can place orders.');
    const { restaurantId, items, address, payment } = body;
    const r = findRestaurant(restaurantId);
    if (!r.isOpen) throw new ApiError(409, 'This restaurant is currently closed.');
    if (!address || !String(address.line || '').trim() || !String(address.city || '').trim() || !/^\d{6}$/.test(String(address.pincode || ''))) throw new ApiError(422, 'Please provide a complete delivery address with a 6-digit pincode.');
    if (!['card', 'upi', 'cod'].includes(payment?.method)) throw new ApiError(422, 'Please choose a valid payment method.');
    const priced = validateAndPrice(r, items);
    if (!priced.length) throw new ApiError(422, 'Your cart is empty.');
    const bill = computeBill(priced);
    const order = {
      id: uid('o'), userId: u.id, restaurantId: r.id, riderId: null,
      items: priced.map((i) => ({ itemId: i.itemId, name: i.name, price: i.price, qty: i.qty })),
      ...bill,
      address: { line: String(address.line).slice(0, 200), city: String(address.city).slice(0, 80), pincode: String(address.pincode), phone: String(address.phone || u.phone || '').slice(0, 16) },
      payment: { method: payment.method, label: { card: 'Card', upi: 'UPI', cod: 'Cash on delivery' }[payment.method] },
      status: 'PLACED', createdAt: Date.now(),
      history: [{ status: 'PLACED', at: Date.now() }],
      etaMin: r.deliveryTimeMin,
    };
    db.orders.push(order);
    return save({ order });
  }

  if (seg[0] === 'orders' && seg.length === 2 && method === 'GET') {
    const u = mustUser();
    const o = db.orders.find((x) => x.id === seg[1]);
    if (!o) throw new ApiError(404, 'Order not found.');
    const owns = o.userId === u.id || o.riderId === u.id || u.role === 'admin' || (u.role === 'restaurant_owner' && u.restaurantId === o.restaurantId);
    if (!owns) throw new ApiError(403, 'You do not have access to this order.');
    return ok({ order: o });
  }

  /* Demo-only helper: advances an order one step along the happy path
   * (simulates the kitchen + rider) so live tracking is visible. */
  if (seg[0] === 'orders' && seg.length === 3 && seg[2] === 'simulate-next' && method === 'POST') {
    mustUser();
    const o = db.orders.find((x) => x.id === seg[1]);
    if (!o) throw new ApiError(404, 'Order not found.');
    const next = { PLACED: 'CONFIRMED', CONFIRMED: 'PREPARING', PREPARING: 'READY', READY: 'OUT_FOR_DELIVERY', OUT_FOR_DELIVERY: 'DELIVERED' }[o.status];
    if (!next) return ok({ order: o });
    o.status = next;
    o.history.push({ status: next, at: Date.now() });
    if (next === 'OUT_FOR_DELIVERY' && !o.riderId) o.riderId = 'u_rider';
    if (next === 'DELIVERED') o.deliveredAt = Date.now();
    return save({ order: o });
  }

  const NEXT_STATUS = {
    customer:         { PLACED: ['CANCELLED'] },
    restaurant_owner: { PLACED: ['CONFIRMED', 'CANCELLED'], CONFIRMED: ['PREPARING'], PREPARING: ['READY'] },
    delivery_partner: { READY: ['OUT_FOR_DELIVERY'], OUT_FOR_DELIVERY: ['DELIVERED'] },
  };

  if (seg[0] === 'orders' && seg.length === 3 && seg[2] === 'status' && method === 'PATCH') {
    const u = mustUser();
    const o = db.orders.find((x) => x.id === seg[1]);
    if (!o) throw new ApiError(404, 'Order not found.');
    const { status } = body;
    const allowed =
      u.role === 'admin'
        ? Object.values(NEXT_STATUS).flatMap((v) => Object.values(v).flat())
        : (NEXT_STATUS[u.role]?.[o.status] || []);
    const roleOk = u.role === 'admin' || (u.role === 'restaurant_owner' && u.restaurantId === o.restaurantId) || (u.role === 'delivery_partner' && (o.riderId === u.id || status === 'OUT_FOR_DELIVERY'));
    if (!roleOk || !allowed.includes(status)) throw new ApiError(403, 'That status change is not allowed.');
    o.status = status;
    o.history.push({ status, at: Date.now() });
    if (status === 'OUT_FOR_DELIVERY') o.riderId = u.id;
    if (status === 'DELIVERED') o.deliveredAt = Date.now();
    return save({ order: o });
  }

  /* ------------------------------ admin ------------------------------ */
  if (seg[0] === 'admin' && seg[1] === 'stats' && method === 'GET') {
    const u = mustUser();
    if (u.role !== 'admin') throw new ApiError(403, 'Admins only.');
    const delivered = db.orders.filter((o) => o.status === 'DELIVERED');
    const revenue = delivered.reduce((s, o) => s + o.total, 0);
    const last7 = [...Array(7)].map((_, i) => {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (6 - i));
      const next = d.getTime() + 86400000;
      return {
        label: d.toLocaleDateString('en-IN', { weekday: 'short' }),
        revenue: db.orders.filter((o) => o.createdAt >= d.getTime() && o.createdAt < next && o.status !== 'CANCELLED').reduce((s, o) => s + o.total, 0),
      };
    });
    const byStatus = {};
    db.orders.forEach((o) => { byStatus[o.status] = (byStatus[o.status] || 0) + 1; });
    const topRestaurants = [...db.restaurants]
      .map((r) => ({ ...r, orderCount: db.orders.filter((o) => o.restaurantId === r.id).length }))
      .sort((a, b) => b.orderCount - a.orderCount || b.rating - a.rating).slice(0, 5);
    return ok({
      kpis: {
        users: db.users.length,
        restaurants: db.restaurants.length,
        orders: db.orders.length,
        revenue,
        activeOrders: db.orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status)).length,
      },
      last7, byStatus, topRestaurants,
      users: db.users.map(publicUser),
      orders: [...db.orders].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20),
    });
  }

  if (seg[0] === 'admin' && seg[1] === 'users' && seg.length === 3 && method === 'PATCH') {
    const u = mustUser();
    if (u.role !== 'admin') throw new ApiError(403, 'Admins only.');
    const target = db.users.find((x) => x.id === seg[2]);
    if (!target) throw new ApiError(404, 'User not found.');
    if (target.id === u.id) throw new ApiError(422, 'You cannot disable your own account.');
    target.active = body.active !== false;
    return save({ user: publicUser(target) });
  }

  /* --------------------------- AI assistant --------------------------- */
  if (seg[0] === 'ai' && seg[1] === 'chat' && method === 'POST') {
    const t = tokenPayload();
    return ok({ reply: aiReply(String(body.message || ''), t) });
  }

  throw new ApiError(404, `No mock route for ${method} ${path}`);
}

function validateAndPrice(restaurant, items) {
  if (!Array.isArray(items) || !items.length) return [];
  const menu = restaurant.menu.flatMap((c) => c.items);
  return items
    .map(({ itemId, qty }) => {
      const item = menu.find((i) => i.id === itemId && i.available !== false);
      const q = Math.min(Math.max(Math.round(Number(qty) || 0), 0), 20);
      if (!item || q < 1) return null;
      return { itemId, name: item.name, price: item.price, qty: q };
    })
    .filter(Boolean);
}

/* --------------------------- AI responder --------------------------- */
function aiReply(message, session) {
  const db = readDB();
  const m = message.toLowerCase();
  const open = db.restaurants.filter((r) => r.isOpen);
  const link = (id, text) => `<a href="${(window.FH_ROOT || '')}pages/restaurant-details.html?id=${encodeURIComponent(id)}">${esc(text)}</a>`;
  const row = (r) => `• ${link(r.id, r.name)} — ${r.cuisines.slice(0, 2).join(', ')} · ${r.rating}★ · ~${r.deliveryTimeMin} min`;

  if (/^\s*(hi|hii+|hello|hey|namaste|yo)\b/.test(m))
    return `Hey${session ? ' ' + esc(session.name.split(' ')[0]) : ''}! 👋 I'm <strong>Foodie</strong>, your AI food assistant. I can recommend restaurants, find offers, or help you track an order. Try:<br>• “best biryani near me”<br>• “veg options”<br>• “track my order”`;

  if (/track|status|where.*order/.test(m)) {
    if (!session) return `You can track orders from the <a href="${(window.FH_ROOT || '')}pages/orders.html">Orders</a> page — log in first and I'll keep an eye on the kitchen for you. 👀`;
    const o = db.orders.filter((x) => x.userId === session.uid && !['DELIVERED', 'CANCELLED'].includes(x.status)).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!o) return `You have no active orders right now. Craving something? ${open[0] ? 'How about ' + link(open[0].id, open[0].name) + '?' : ''}`;
    const r = db.restaurants.find((x) => x.id === o.restaurantId);
    return `Your latest order from <strong>${esc(r?.name || 'the restaurant')}</strong> is currently <strong>${STATUS_LABEL[o.status] || o.status}</strong>. Live tracking is on your <a href="${(window.FH_ROOT || '')}pages/orders.html">Orders</a> page. 🛵`;
  }

  if (/offer|discount|deal|coupon|free/.test(m)) {
    const withOffers = open.filter((r) => r.offer);
    if (!withOffers.length) return `No active offers right now — check back soon!`;
    return `Fresh deals hot off the wok: 🎉<br>` + withOffers.map((r) => `• <strong>${esc(r.offer)}</strong> at ${link(r.id, r.name)}`).join('<br>');
  }

  if (/veg(etarian)?|pure veg/.test(m)) {
    const veg = open.filter((r) => r.veg);
    return `Pure-veg picks around you: 🌱<br>` + veg.map(row).join('<br>');
  }

  if (/best|top|recommend|popular|suggest/.test(m)) {
    const top = [...open].sort((a, b) => b.rating - a.rating).slice(0, 3);
    return `Top-rated places right now: 🏆<br>` + top.map(row).join('<br>');
  }

  const cuisineMap = [
    [/pizza|italian/, 'Pizza'], [/burger|american/, 'Burgers'], [/biryani|north indian|kebab|indian(?!.*south)/, 'North Indian'],
    [/chinese|asian|noodle|momos/, 'Chinese'], [/sushi|ramen|japanese/, 'Japanese'], [/south indian|dosa|idli/, 'South Indian'],
    [/healthy|salad|vegan/, 'Healthy'], [/chaat|snack/, 'Chaat'], [/dessert|cake|sweet/, 'Desserts'],
  ];
  for (const [re, c] of cuisineMap) {
    if (re.test(m)) {
      const hits = open.filter((r) => r.cuisines.includes(c) || r.cuisines.some((x) => x.toLowerCase().includes(c.toLowerCase())));
      if (hits.length) return `Great choice! Here are the best ${c.toLowerCase()} places near you: 🍴<br>` + hits.map(row).join('<br>');
    }
  }

  if (/time|how long|fast|quick/.test(m)) {
    const fast = [...open].sort((a, b) => a.deliveryTimeMin - b.deliveryTimeMin).slice(0, 3);
    return `Need it fast? ⚡<br>` + fast.map(row).join('<br>');
  }

  if (/cheap|budget|affordable|under/.test(m)) {
    const budget = [...open].filter((r) => r.costForTwo <= 400).sort((a, b) => a.costForTwo - b.costForTwo);
    if (budget.length) return `Budget-friendly gems: 💸<br>` + budget.map((r) => `• ${link(r.id, r.name)} — ${formatINR(r.costForTwo)} for two`).join('<br>');
  }

  if (/help|support|human|contact/.test(m))
    return `I can help with restaurant recommendations, offers, order tracking and more. For account issues, reach the (fictional) Twiggy Genie support desk at <strong>care@Twiggy Genie.io</strong>. 💬`;

  const sample = [...open].sort((a, b) => b.rating - a.rating).slice(0, 3);
  return `Hmm, I'm a demo brain so my menu of understanding is limited 😄 — but try asking me things like:<br>• “best pizza near me”<br>• “veg options under ₹400”<br>• “track my order”<br><br>Meanwhile, trending now:<br>` + sample.map(row).join('<br>');
}

/* ------------------------- request wrapper ------------------------- */

async function apiRequest(method, path, body = null, query = null) {
  if (!CONFIG.MOCK_MODE) {
    let qs = '';
    if (query) {
      const clean = {};
      Object.entries(query).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') clean[k] = v;
      });
      const str = new URLSearchParams(clean).toString();
      if (str) qs = '?' + str;
    }
    let res;

    try {
      const token = localStorage.getItem(CONFIG.TOKEN_KEY);

      res = await fetch(CONFIG.API_BASE_URL + path + qs, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
} catch (error) {
  console.error('Actual API request failure:', error);
  throw new ApiError(
    0,
    'API request failed: ' + (error.message || String(error))
  );
}

    const payload = await res.json().catch(() => ({}));

    if (!res.ok) {
      const detail = payload.detail || payload.message || 'Something went wrong.';
      const message = Array.isArray(detail)
        ? detail.map((e) => e.msg).join(', ')
        : detail;

      throw new ApiError(res.status, message);
    }

    // Save real authentication details after login/signup.
    if (payload.access_token) {
      localStorage.setItem(CONFIG.TOKEN_KEY, payload.access_token);
    }

    if (payload.user) {
      localStorage.setItem(CONFIG.USER_KEY, JSON.stringify(payload.user));
    }
    // Handle both wrapped and unwrapped FastAPI responses.
    return {
      ...payload,
      data: Object.prototype.hasOwnProperty.call(payload, 'data')
        ? payload.data
        : payload,
    };
  }

  await sleep(mockLatency());
  return mockRoute(method, path, body || {}, query || {});
}


const api = {
  get:    (path, query)  => apiRequest('GET', path, null, query),
  post:   (path, body)   => apiRequest('POST', path, body),
  patch:  (path, body)   => apiRequest('PATCH', path, body),
  put:    (path, body)   => apiRequest('PUT', path, body),
  delete: (path)         => apiRequest('DELETE', path),
};
