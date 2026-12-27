/**
 * Twiggy Genie — restaurant details: banner, menu with categories,
 * veg-only filter, multi-restaurant cart steppers, sticky cart bar.*/
'use strict';

let RD = {
  restaurant: null,
  cart: null,
  allCarts: [],
  vegOnly: false,
  activeCat: null
};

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
    const carts = Array.isArray(data.carts) ? data.carts : [];
    RD.allCarts = carts;

    // Load only the current restaurant's cart into its menu.
    const currentCart = carts.find(
      (cart) =>
        String(cart.restaurant_id) === String(RD.restaurant?.id)
    );

    RD.cart = {
      restaurantId: currentCart?.restaurant_id || null,
      items: Object.fromEntries(
        (currentCart?.items || []).map((line) => [
          String(line.menu_item_id),
          Number(line.quantity)
        ])
      )
    };

    // Store all restaurant items locally for the global cart badge.
    const allItems = {};

    carts.forEach((cart) => {
      (cart.items || []).forEach((line) => {
        allItems[String(line.menu_item_id)] = Number(line.quantity);
      });
    });

    saveCart({
      restaurantId: null,
      items: allItems
    });

  } catch (error) {
    console.warn('Could not load database cart:', error);

    RD.cart = {
      restaurantId: null,
      items: {}
    };
  }
}




async function addToCart(itemId, qty, button = null) {
  const r = RD.restaurant;
  const item = flatMenuItems(r).find(
    (i) => String(i.id) === String(itemId)
  );

  if (!r || !item) {
    console.error('Restaurant or menu item not found:', itemId);
    return;
  }

  const originalText = button?.textContent;

  if (button) {
    button.disabled = true;
    button.textContent = 'Adding...';
  }

  try {
    // Read all restaurant carts.
    let response = await api.get('/cart');
    let data = response?.data ?? response ?? {};
    let carts = Array.isArray(data.carts) ? data.carts : [];

    const currentCart = carts.find(
      (cart) => String(cart.restaurant_id) === String(r.id)
    );

    const existing = (currentCart?.items || []).find(
      (line) => String(line.menu_item_id) === String(itemId)
    );

    // Update only this menu item. Never clear other restaurant carts.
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

    // Reload all carts from the backend.
    response = await api.get('/cart');
    data = response?.data ?? response ?? {};
    carts = Array.isArray(data.carts) ? data.carts : [];

    const updatedCart = carts.find(
      (cart) => String(cart.restaurant_id) === String(r.id)
    );

    // Current restaurant's items for menu quantity controls.
    RD.cart = {
      restaurantId: updatedCart?.restaurant_id || null,
      items: Object.fromEntries(
        (updatedCart?.items || []).map((line) => [
          String(line.menu_item_id),
          Number(line.quantity)
        ])
      )
    };
    carts = Array.isArray(data.carts) ? data.carts : [];
    RD.allCarts = carts;

    // Keep an aggregate local cart for the global cart badge.
    const allItems = {};

    carts.forEach((cart) => {
      (cart.items || []).forEach((line) => {
        allItems[String(line.menu_item_id)] = Number(line.quantity);
      });
    });

    saveCart({
      restaurantId: null,
      items: allItems
    });

    if (qty > 0) {
      RD.justAddedItemId = String(itemId);
    }

    renderMenu();
    renderCartBar();

    if (qty > 0) {
      setTimeout(() => {
        if (RD.justAddedItemId === String(itemId)) {
          RD.justAddedItemId = null;
          renderMenu();
        }
      }, 1800);
    }

  } catch (error) {
    console.error('Cart update failed:', error);
    alert(error.message || 'Could not update cart. Please try again.');
  } finally {
    if (button?.isConnected) {
      button.disabled = false;
      button.textContent = originalText || 'ADD';
    }
  }
}



function stepperHtml(item) {
  const qty = RD.cart.items[item.id] || 0;

  if (!RD.restaurant.isOpen) {
    return `<button type="button" class="btn btn-ghost btn-sm" disabled>Closed</button>`;
  }

  if (item.available === false || item.is_available === false) {
    return `<button type="button" class="btn btn-ghost btn-sm" disabled>Sold out</button>`;
  }

  if (!qty) {
    return `<button type="button" class="btn btn-outline btn-sm" data-add="${esc(item.id)}">ADD</button>`;
  }

  return `
    <div class="stepper" role="group" aria-label="Quantity for ${esc(item.name)}">
      <button type="button" data-dec="${esc(item.id)}" aria-label="Decrease quantity">−</button>
      <span aria-live="polite">${qty}</span>
      <button type="button" data-inc="${esc(item.id)}" aria-label="Increase quantity">+</button>
    </div>
    ${
      RD.justAddedItemId === String(item.id)
        ? '<span class="cart-added-feedback" role="status">✓ Added to cart</span>'
        : ''
    }`;
}


function menuItemRow(item) {
  const isVeg = item.veg ?? item.is_veg;
  const avail = item.available ?? item.is_available ?? true;

  return `
    <div class="menu-item">
      <div class="mi-info">
        <div class="mi-top">
          <span class="veg-mark ${isVeg ? 'veg' : 'nonveg'}"
                title="${isVeg ? 'Vegetarian' : 'Non-vegetarian'}"></span>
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

  $$('[data-add]').forEach((b) =>
  b.addEventListener('click', () => addToCart(b.dataset.add, 1, b))
);
  $$('[data-inc]').forEach((b) => b.addEventListener('click', () => addToCart(b.dataset.inc, (RD.cart.items[b.dataset.inc] || 0) + 1)));
  $$('[data-dec]').forEach((b) => b.addEventListener('click', () => addToCart(b.dataset.dec, (RD.cart.items[b.dataset.dec] || 0) - 1)));
}


function renderCartBar() {
  const bar = $('#cartBar');
  if (!bar) return;

  const carts = RD.allCarts || [];

  let totalItems = 0;
  let subtotal = 0;

  carts.forEach((cart) => {
    (cart.items || []).forEach((line) => {
      const quantity = Number(line.quantity) || 0;
      const price = Number(line.menu_item?.price) || 0;

      totalItems += quantity;
      subtotal += price * quantity;
    });
  });

  if (!totalItems) {
    bar.classList.remove('show');
    return;
  }

  const restaurantCount = carts.filter(
    (cart) => (cart.items || []).length > 0
  ).length;

  bar.innerHTML = `
    <div class="cb-left">
      <strong>${totalItems} item${totalItems !== 1 ? 's' : ''}</strong>
      · ${formatINR(subtotal)}
      <small class="muted">
        (${restaurantCount} restaurant${restaurantCount !== 1 ? 's' : ''})
      </small>
    </div>
    <a class="btn btn-primary btn-sm" href="checkout.html">
      Proceed to Checkout →
    </a>
  `;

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