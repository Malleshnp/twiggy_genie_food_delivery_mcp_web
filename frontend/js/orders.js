/**
 * Twiggy Genie — orders page: full lifecycle tracking (PLACED → DELIVERED),
 * live status updates, mutual delivery-partner contact, cancel, and reorder.
 */
'use strict';

let ORDERS_POLL_TIMER = null;

function normalizeOrder(raw) {
  const items = (raw.items || []).map((i) => ({
    itemId: i.itemId ?? i.menu_item_id,
    name: i.name || 'Item',
    qty: i.qty ?? i.quantity ?? 1,
    price: i.price ?? 0,
  }));
  const createdAt = raw.createdAt || raw.created_at;
  const deliveredAt = raw.deliveredAt || raw.delivered_at;
  const cancelledAt = raw.cancelledAt || raw.cancelled_at;
  const history = Array.isArray(raw.history) ? raw.history : [
    { status: 'PLACED', at: createdAt },
    ...(deliveredAt ? [{ status: 'DELIVERED', at: deliveredAt }] : []),
    ...(cancelledAt ? [{ status: 'CANCELLED', at: cancelledAt }] : []),
  ];
  return {
    ...raw,
    id: String(raw.id),
    restaurantId: raw.restaurantId ?? raw.restaurant_id,
    restaurantName: raw.restaurantName || raw.restaurant_name || raw.restaurant?.name || null,
    restaurantPhone: raw.restaurantPhone || raw.restaurant_phone || raw.restaurant?.phone || null,
    deliveryPartnerName: raw.deliveryPartnerName || raw.delivery_partner_name || null,
    deliveryPartnerPhone: raw.deliveryPartnerPhone || raw.delivery_partner_phone || null,
    deliveryAddress: raw.deliveryAddress || raw.delivery_address || '',
    status: String(raw.status || 'PLACED').toUpperCase(),
    createdAt,
    deliveredAt,
    cancelledAt,
    history,
    items,
  };
}

async function fetchOrders() {
  const res = await api.get('/orders');
  const list = Array.isArray(res?.data) ? res.data : (res?.data?.orders || res?.orders || []);
  return list.map(normalizeOrder);
}

function timelineHtml(order) {
  if (order.status === 'CANCELLED') {
    const at = order.cancelledAt || order.history[order.history.length - 1]?.at || order.createdAt;
    return `<div class="timeline cancelled"><div class="tl-item done"><span class="tl-dot"></span><span>Cancelled</span><small>${at ? formatDate(at) : ''}</small></div></div>`;
  }
  const idx = ORDER_FLOW.indexOf(order.status);
  return `<ol class="timeline" aria-label="Order progress">
    ${ORDER_FLOW.map((s, i) => {
      const hist = order.history.find((h) => h.status === s);
      const stamp = hist?.at || (s === 'PLACED' ? order.createdAt : (s === 'DELIVERED' ? order.deliveredAt : null));
      return `
      <li class="tl-item ${i <= idx ? 'done' : ''} ${s === order.status ? 'current' : ''}">
        <span class="tl-dot"></span>
        <span class="tl-label">${STATUS_LABEL[s] || s}</span>
        <small>${i <= idx && stamp ? formatDate(stamp) : ''}</small>
      </li>`;
    }).join('')}
  </ol>`;
}

function contactHtml(o) {
  if (!o.deliveryPartnerName && !o.deliveryPartnerPhone && !o.restaurantPhone) return '';
  const riderBlock = (o.deliveryPartnerName || o.deliveryPartnerPhone)
    ? `<div class="oc-contact-row">
         <span>🛵 Delivery Partner: <strong>${esc(o.deliveryPartnerName || 'Assigned Rider')}</strong></span>
         ${o.deliveryPartnerPhone
           ? `<a class="btn btn-outline btn-sm" href="tel:${esc(o.deliveryPartnerPhone)}">📞 Call ${esc(o.deliveryPartnerPhone)}</a>`
           : ''}
       </div>`
    : '';
  const restBlock = o.restaurantPhone
    ? `<div class="oc-contact-row muted" style="margin-top:4px">
         <span>🍽️ Restaurant: <a href="tel:${esc(o.restaurantPhone)}">${esc(o.restaurantPhone)}</a></span>
       </div>`
    : '';
  return `<div class="oc-contact" style="margin:10px 0;padding:10px 12px;border-radius:10px;background:var(--surface-2,#f8fafc);font-size:0.9rem;">${riderBlock}${restBlock}</div>`;
}

function orderCard(o, restaurants) {
  const r = restaurants.find((x) => String(x.id) === String(o.restaurantId));
  const isActive = !['DELIVERED', 'CANCELLED'].includes(o.status);
  const highlight = new URLSearchParams(location.search).get('id') === o.id;
  const restName = o.restaurantName || r?.name || 'Restaurant';
  return `
  <article class="card order-card ${highlight ? 'highlight' : ''}" id="order-${esc(o.id)}">
    <div class="oc-head">
      ${r ? coverHtml(r, 'cover cover-sm') : ''}
      <div class="oc-rest">
        <h3>${esc(restName)}</h3>
        <p class="muted" style="margin:0">${o.createdAt ? formatDate(o.createdAt) : ''} · #${esc(o.id.slice(-8).toUpperCase())}</p>
      </div>
      <div class="oc-status">
        <span class="status-badge status-${esc(o.status.toLowerCase())}">${STATUS_LABEL[o.status] || o.status}</span>
        <strong>${formatINR(o.total)}</strong>
      </div>
    </div>
    <div class="oc-items muted">${o.items.map((i) => `${esc(i.name)} × ${i.qty}`).join(' · ')}</div>
    ${isActive ? `<div class="oc-live"><span class="pulse-dot" aria-hidden="true"></span> Live tracking — ${esc(STATUS_LABEL[o.status] || o.status)}</div>` : ''}
    ${contactHtml(o)}
    ${timelineHtml(o)}
    <div class="oc-actions">
      ${isActive && typeof openTrackingPopup === 'function' ? `<button type="button" class="btn btn-primary btn-sm" data-track="${esc(o.id)}">📍 Track Live</button>` : ''}
      ${o.status === 'PLACED' ? `<button type="button" class="btn btn-ghost btn-sm" data-cancel="${esc(o.id)}">Cancel order</button>` : ''}
      <button type="button" class="btn btn-outline btn-sm" data-reorder="${esc(o.id)}">Reorder</button>
    </div>
  </article>`;
}

async function renderOrders() {
  const root = $('#ordersRoot');
  if (!root.innerHTML.trim()) {
    root.innerHTML = Array.from({ length: 2 }, () => `<div class="card order-card"><div class="sk sk-line w40"></div><div class="sk sk-line w80"></div><div class="sk sk-line w60"></div></div>`).join('');
  }
  try {
    const [orders, rres] = await Promise.all([fetchOrders(), api.get('/restaurants')]);
    const restaurants = Array.isArray(rres?.data) ? rres.data : (rres?.data?.restaurants || []);
    if (!orders.length) {
      root.innerHTML = `<div class="empty-state page-empty"><div class="empty-ico">🧾</div><h2>No orders yet</h2><p class="muted">Your delicious history will appear here.</p><a class="btn btn-primary" href="restaurants.html">Find something tasty</a></div>`;
      return;
    }
    root.innerHTML = orders.map((o) => orderCard(o, restaurants)).join('');

    $$('[data-track]').forEach((b) => b.addEventListener('click', () => {
      const o = orders.find((x) => x.id === b.dataset.track);
      const r = o ? restaurants.find((x) => String(x.id) === String(o.restaurantId)) : null;
      const restLoc = r && r.latitude && r.longitude ? { lat: Number(r.latitude), lng: Number(r.longitude) } : null;
      if (typeof openTrackingPopup === 'function') {
        openTrackingPopup(b.dataset.track, restLoc, null);
      }
    }));
    $$('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmDialog('Cancel this order? The restaurant will be notified.', { danger: true, confirmLabel: 'Cancel order' }))) return;
      try { await api.patch(`/orders/${b.dataset.cancel}/status`, { status: 'CANCELLED' }); toast('Order cancelled.', 'info'); renderOrders(); }
      catch (e) { toast(e.message, 'error'); }
    }));
    $$('[data-reorder]').forEach((b) => b.addEventListener('click', () => {
      const o = orders.find((x) => x.id === b.dataset.reorder);
      if (!o) return;
      storage.set(CONFIG.CART_KEY, { restaurantId: o.restaurantId, items: Object.fromEntries(o.items.map((i) => [i.itemId, i.qty])) });
      updateCartBadge();
      toast('Items added back to your cart.', 'success');
      location.href = 'checkout.html';
    }));

    clearInterval(ORDERS_POLL_TIMER);
    const hasActive = orders.some((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));
    if (hasActive) {
      ORDERS_POLL_TIMER = setInterval(() => {
        if (document.visibilityState === 'visible') renderOrders();
      }, 6000);
    }
  } catch (e) {
    root.innerHTML = `<div class="empty-state"><div class="empty-ico">⚠️</div><h3>Could not load orders</h3><p class="muted">${esc(e.message)}</p></div>`;
  }
}

function initOrdersPage() {
  if (!requireAuth()) return;
  renderOrders();
}
