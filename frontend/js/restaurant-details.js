/**
 * Twiggy Genie — restaurant details: banner, menu with categories,
 * veg-only filter, cart steppers with restaurant lock, sticky cart bar.
 */
'use strict';

let RD = { restaurant: null, cart: null, vegOnly: false, activeCat: null };

function getCart() { return storage.get(CONFIG.CART_KEY, { restaurantId: null, items: {} }); }
function saveCart(c) { storage.set(CONFIG.CART_KEY, c); updateCartBadge(); }

function flatMenuItems(r) {
  if (!r || !Array.isArray(r.menu)) return [];
  // Support both flat menu (FastAPI) and grouped menu (mock)
  return r.menu.flatMap((c) => (Array.isArray(c.items) ? c.items : [c]));
}

function groupedMenu(r) {
  if (!r || !Array.isArray(r.menu)) return [];
  if (r.menu.length && Array.isArray(r.menu[0].items)) {
    return r.menu; // already grouped (mock)
  }
  // Flat FastAPI menu → single category "Menu"
  return [{ category: 'Menu', items: r.menu }];
}


async function loadRestaurantCart() {
  try {
    const response = await api.get('/cart');
    const data = response?.data ?? response ?? {};

    RD.cart = {
      restaurantId: data.restaurant_id || null,
      items: Object.fromEntries(
        (data.items || []).map((line) => [
          String(line.menu_item_id),
          Number(line.quantity)
        ])
      )
    };

    saveCart(RD.cart);
  } catch (error) {
    console.warn('Could not load database cart:', error);
    RD.cart = getCart();
  }
}



async function addToCart(itemId, qty) {
  const r = RD.restaurant;
  const item = flatMenuItems(r).find(
    (i) => String(i.id) === String(itemId)
  );

  if (!item) return;

  try {
    let response = await api.get('/cart');
    let data = response?.data ?? response ?? {};

    // If the cart belongs to another restaurant, ask before clearing it.
    if (
      data.restaurant_id &&
      String(data.restaurant_id) !== String(r.id) &&
      Array.isArray(data.items) &&
      data.items.length
    ) {
      const yes = await confirmDialog(
        'Your cart contains items from another restaurant. Clear it and continue?'
      );

      if (!yes) return;

      await api.delete('/cart');
      data = { restaurant_id: null, items: [] };
    }

    const existing = (data.items || []).find(
      (line) => String(line.menu_item_id) === String(itemId)
    );

    if (qty <= 0) {
      if (existing) {
        await api.delete('/cart/items/' + itemId);
      }
    } else if (existing) {
      await api.patch('/cart/items/' + itemId, {
        quantity: Number(qty)
      });
    } else {
      await api.post('/cart/items', {
        menu_item_id: Number(itemId),
        quantity: Number(qty)
      });
    }

    // Reload the authoritative cart from the backend.
    response = await api.get('/cart');
    data = response?.data ?? response ?? {};

    RD.cart = {
      restaurantId: data.restaurant_id || null,
      items: Object.fromEntries(
        (data.items || []).map((line) => [
          String(line.menu_item_id),
          Number(line.quantity)
        ])
      )
    };

    saveCart(RD.cart);
    renderMenu();
    renderCartBar();

  } catch (error) {
    console.error('Cart update failed:', error);
    alert(error.message || 'Could not update cart. Please try again.');
  }
}


function stepperHtml(item) {
  const qty = RD.cart.items[item.id] || 0;
  if (!RD.restaurant.isOpen) return `<button type="button" class="btn btn-ghost btn-sm" disabled>Closed</button>`;
  if (item.available === false || item.is_available === false) return `<button type="button" class="btn btn-ghost btn-sm" disabled>Sold out</button>`;
  if (!qty) return `<button type="button" class="btn btn-outline btn-sm" data-add="${esc(item.id)}">ADD</button>`;
  return `
    <div class="stepper" role="group" aria-label="Quantity for ${esc(item.name)}">
      <button type="button" data-dec="${esc(item.id)}" aria-label="Decrease quantity">−</button>
      <span aria-live="polite">${qty}</span>
      <button type="button" data-inc="${esc(item.id)}" aria-label="Increase quantity">+</button>
    </div>`;
}

function menuItemRow(item) {
  const isVeg = item.veg ?? item.is_veg;
  const avail = item.available ?? item.is_available ?? true;
  return `
    <div class="menu-item">
      <div class="mi-info">
        <div class="mi-top">
          <span class="veg-mark ${isVeg ? 'veg' : 'nonveg'}" title="${isVeg ? 'Vegetarian' : 'Non-vegetarian'}"></span>
          <h4>${esc(item.name)}</h4>
          ${item.bestseller ? '<span class="badge badge-gold">Bestseller</span>' : ''}
          ${item.spicy ? '<span class="badge badge-red">Spicy</span>' : ''}
          ${avail === false ? '<span class="badge badge-grey">Sold out</span>' : ''}
        </div>
        <div class="mi-price">${formatINR(item.price)}</div>
        <p class="mi-desc">${esc(item.desc ?? item.description ?? '')}</p>
      </div>
      <div class="mi-action">${stepperHtml(item)}</div>
    </div>`;
}

function renderMenu() {
  RD.cart = getCart();
  const r = RD.restaurant;
  const groups = groupedMenu(r)
    .map((c) => ({
      ...c,
      items: c.items
        .filter((i) => !RD.vegOnly || (i.veg ?? i.is_veg))
        .map((i) => ({ ...i, veg: i.veg ?? i.is_veg, available: i.available ?? i.is_available })),
    }))
    .filter((c) => c.items.length);

  $('#menuList').innerHTML = groups.length ? groups.map((c) => `
    <section class="menu-cat" id="cat-${esc(String(c.category).replace(/\s+/g, '-'))}">
      <h3 class="menu-cat-title">${esc(c.category)} <span class="muted">(${c.items.length})</span></h3>
      ${c.items.map(menuItemRow).join('')}
    </section>`).join('')
    : `<div class="empty-state"><div class="empty-ico">🥗</div><h3>No dishes match the filter</h3></div>`;

  $('#catNav').innerHTML = groups.map((c) =>
    `<button type="button" class="chip ${RD.activeCat === c.category ? 'active' : ''}" data-cat="${esc(c.category)}">${esc(c.category)}</button>`).join('');

  $$('#catNav .chip').forEach((ch) => ch.addEventListener('click', () => {
    RD.activeCat = ch.dataset.cat;
    $$('#catNav .chip').forEach((x) => x.classList.toggle('active', x === ch));
    const el = $('#cat-' + CSS.escape(ch.dataset.cat.replace(/\s+/g, '-')));
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  $$('[data-add]').forEach((b) => b.addEventListener('click', () => addToCart(b.dataset.add, 1)));
  $$('[data-inc]').forEach((b) => b.addEventListener('click', () => addToCart(b.dataset.inc, (RD.cart.items[b.dataset.inc] || 0) + 1)));
  $$('[data-dec]').forEach((b) => b.addEventListener('click', () => addToCart(b.dataset.dec, (RD.cart.items[b.dataset.dec] || 0) - 1)));
}

function renderCartBar() {
  const bar = $('#cartBar');
  const n = cartCount();
  if (!n || String(RD.cart.restaurantId) !== String(RD.restaurant.id)) { bar.classList.remove('show'); return; }
  const items = flatMenuItems(RD.restaurant);
  const subtotal = Object.entries(RD.cart.items).reduce((s, [id, q]) => {
    const item = items.find((i) => String(i.id) === String(id));
    return s + (item ? item.price * q : 0);
  }, 0);
  bar.innerHTML = `
    <div class="cb-left"><strong>${n} item${n > 1 ? 's' : ''}</strong> · ${formatINR(subtotal)} <small class="muted">(plus taxes)</small></div>
    <a class="btn btn-primary btn-sm" href="checkout.html">Proceed to Checkout →</a>`;
  bar.classList.add('show');
}

async function initRestaurantDetails() {
  const id = new URLSearchParams(location.search).get('id');
  const res = await api.get('/restaurants/' + encodeURIComponent(id || '')).catch((e) => ({ error: e }));
  const payload = res?.data ?? res;
  const data = payload?.id ? payload : (payload?.restaurant || null);
  if (!data) {
    $('#rdRoot').innerHTML = `<div class="empty-state"><div class="empty-ico">😢</div><h3>Restaurant not found</h3><a class="btn btn-primary" href="restaurants.html">Browse restaurants</a></div>`;
    return;
  }

  // Normalize restaurant to UI shape
  data.isOpen = data.is_open ?? data.isOpen ?? true;
  data.image = data.image_url || data.image || '';
  data.cuisines = Array.isArray(data.cuisines)
    ? data.cuisines
    : (data.cuisine ? String(data.cuisine).split(',').map((s) => s.trim()).filter(Boolean) : []);
  data.area = data.area || data.address || '';
  data.city = data.city || '';
  data.costForTwo = data.costForTwo ?? 400;
  data.deliveryTimeMin = data.delivery_time_min ?? data.deliveryTimeMin ?? 30;
  data.distanceKm = data.distance_km ?? data.distanceKm ?? 2.5;
  data.rating = data.rating ?? 4.2;
  data.ratingCount = data.rating_count ?? data.ratingCount ?? 0;
  data.prepTimeMin = data.prep_time_min ?? data.prepTimeMin ?? 15;
  data.veg = data.veg ?? (Array.isArray(data.menu) && data.menu.length > 0 && data.menu.every((m) => m.is_veg));
  data.menu = (data.menu || []).map((m) => ({
    ...m,
    id: m.id,
    veg: m.veg ?? m.is_veg,
    available: m.available ?? m.is_available ?? true,
    desc: m.desc ?? m.description ?? '',
  }));

  RD.restaurant = data;
  await loadRestaurantCart();
  const r = RD.restaurant;
  document.title = `${r.name} · ${CONFIG.APP_NAME}`;

  $('#rdRoot').innerHTML = `
    <div class="rd-banner" style="${coverStyle(r.name)}">
      <div class="container rd-banner-inner">
        <span class="rd-emoji" aria-hidden="true">${emojiFor(r)}</span>
        <div class="rd-banner-offer">${r.isOpen && r.offer ? esc(r.offer) : ''}</div>
      </div>
    </div>
    <div class="container rd-head">
      <div>
        <h1>${esc(r.name)} ${r.veg ? '<span class="veg-dot" title="Pure veg">🌱</span>' : ''}</h1>
        <p class="muted">${esc(r.cuisines.join(' · '))}</p>
        <p class="muted">${esc(r.area)}${r.city ? ', ' + esc(r.city) : ''}</p>
      </div>
      <div class="rd-head-right">
        ${ratingPill(r.rating)}<small class="muted">${Number(r.ratingCount).toLocaleString('en-IN')} ratings</small>
        <span class="${r.isOpen ? 'dot dot-green' : 'dot dot-red'}"></span><span>${r.isOpen ? 'Open now' : 'Currently closed'}</span>
        <span class="muted">${formatINR(r.costForTwo)} for two · ${r.deliveryTimeMin} min · ${r.distanceKm} km</span>
      </div>
    </div>
    <div class="container rd-menu-wrap">
      <aside class="rd-side">
        <div class="rd-filter card">
          <label class="switch-row">
            <span>Veg only</span>
            <span class="switch"><input type="checkbox" id="vegOnly"><span class="slider"></span></span>
          </label>
        </div>
        <nav class="rd-cats card" aria-label="Menu categories">
          <h4>Categories</h4>
          <div id="catNav" class="chip-col"></div>
        </nav>
      </aside>
      <div class="rd-menu">
        <h2 class="section-title">Order Online</h2>
        <div id="menuList"></div>
      </div>
    </div>
    <div class="cart-bar" id="cartBar" role="region" aria-label="Cart summary"></div>`;

  if (!r.isOpen) toast('This restaurant is closed right now — you can browse the menu but cannot order.', 'info', 4500);

  $('#vegOnly').addEventListener('change', (e) => { RD.vegOnly = e.target.checked; renderMenu(); });
  renderMenu();
  renderCartBar();
}

document.addEventListener('DOMContentLoaded', () => {
  if (typeof initLayout === 'function') initLayout({ active: 'restaurants', title: 'Restaurant' });
  initRestaurantDetails();
});