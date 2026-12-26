/**
 * Twiggy Genie — restaurant discovery page: search, cuisine filters, veg toggle,
 * sorting, skeleton loading and result rendering.
 */
'use strict';

const state = { q: '', cuisine: '', veg: false, open: false, sort: 'popular', minPrice: '', maxPrice: '', minRating: '' };

function restaurantCard(r) {
  return `
  <article class="r-card" data-id="${esc(r.id)}">
    <a href="restaurant-details.html?id=${encodeURIComponent(r.id)}" class="r-card-link" aria-label="View ${esc(r.name)}">
      ${coverHtml(r)}
      ${r.promoted ? '<span class="ribbon">Promoted</span>' : ''}
      <div class="r-offer">${r.isOpen && r.offer ? esc(r.offer) : r.isOpen ? '' : '<span class="closed-tag">Closed</span>'}</div>
      <div class="r-body">
        <div class="r-title-row">
          <h3 class="r-name">${esc(r.name)}</h3>
          ${ratingPill(r.rating)}
        </div>
        <p class="r-meta">${esc(r.cuisines.join(' · '))}</p>
        <div class="r-foot">
          <span class="${r.isOpen ? 'dot dot-green' : 'dot dot-red'}"></span>
          <span>${r.isOpen ? 'Open now' : 'Closed'}</span>
          <span class="sep">•</span><span>${formatINR(r.costForTwo)} for two</span>
          <span class="sep">•</span><span>${r.deliveryTimeMin} min</span>
          <span class="sep">•</span><span>${r.distanceKm} km</span>
          ${r.veg ? '<span class="veg-dot" title="Pure veg">🌱</span>' : ''}
        </div>
      </div>
    </a>
  </article>`;
}

const skeletonCard = () => `
  <div class="r-card skeleton-card" aria-hidden="true">
    <div class="sk sk-cover"></div>
    <div class="r-body"><div class="sk sk-line w70"></div><div class="sk sk-line w40"></div><div class="sk sk-line w60"></div></div>
  </div>`;

function normalizeRestaurant(r) {
  return {
    ...r,
    cuisines: Array.isArray(r.cuisines)
      ? r.cuisines
      : (r.cuisine
          ? String(r.cuisine).split(',').map((s) => s.trim()).filter(Boolean)
          : []),

    area: r.area || r.address || '',
    rating: r.rating ?? 4.2,
    ratingCount: r.rating_count ?? 0,
    prepTimeMin: r.prep_time_min ?? 15,

    deliveryTimeMin: r.delivery_time_min ?? r.deliveryTimeMin ?? 30,

    distanceKm: r.distance_km ?? r.distanceKm ??
      (1.2 + ((Number(r.id) || 1) % 7) * 0.4),

    costForTwo: r.costForTwo ??
      (r.menu && r.menu.length
        ? Math.round(r.menu.reduce((s, m) => s + (m.price || 0), 0) / 2)
        : 400),

    veg: r.veg ??
      (Array.isArray(r.menu) && r.menu.length > 0 &&
       r.menu.every((m) => m.is_veg)),

    promoted: r.promoted ?? false,
    offer: r.offer ?? '',
    isOpen: r.is_open ?? r.isOpen ?? true,
    image: r.image_url || r.image || '',
  };
}

async function loadCuisines() {
  const res = await api.get('/restaurants');
  const payload = res?.data ?? res;
  const list = Array.isArray(payload) ? payload : (payload?.restaurants || []);
  const set = new Set();
  list.map(normalizeRestaurant).forEach((r) => r.cuisines.forEach((c) => set.add(c)));
  const chips = ['<button type="button" class="chip active" data-cuisine="">All</button>']
    .concat([...set].sort().map((c) => `<button type="button" class="chip" data-cuisine="${esc(c)}">${esc(c)}</button>`));
  $('#cuisineChips').innerHTML = chips.join('');
  $$('#cuisineChips .chip').forEach((ch) => ch.addEventListener('click', () => {
    state.cuisine = ch.dataset.cuisine;
    $$('#cuisineChips .chip').forEach((x) => x.classList.toggle('active', x === ch));
    loadRestaurants();
  }));
}

async function loadRestaurants() {
  const grid = $('#restGrid');
  grid.innerHTML = Array.from({ length: 6 }, skeletonCard).join('');
  try {
    const params = {};
    if (state.q) params.q = state.q;
    if (state.cuisine) params.cuisine = state.cuisine;
    if (state.veg) params.veg = 'true';
    if (state.open) params.open = 'true';
    if (state.sort) params.sort = state.sort;
    if (state.minPrice !== '') params.min_price = state.minPrice;
    if (state.maxPrice !== '') params.max_price = state.maxPrice;
    if (state.minRating !== '') params.min_rating = state.minRating;

    const res = await api.get('/restaurants', params);
    const payload = res?.data ?? res;
    const rawList = Array.isArray(payload) ? payload : (payload?.restaurants || []);
    const list = rawList.map(normalizeRestaurant);

    $('#resultCount').textContent = `${list.length} place${list.length === 1 ? '' : 's'} near you`;
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
        <div class="empty-ico">🔍</div><h3>No matches found</h3>
        <p class="muted">Try a different search term or clear the filters.</p>
        <button type="button" class="btn btn-primary" id="clearFilters">Clear filters</button></div>`;
      $('#clearFilters').addEventListener('click', () => {
        Object.assign(state, { q: '', cuisine: '', veg: false, open: false, sort: 'popular' });
        $('#searchInput').value = '';
        $('#vegToggle').checked = false;
        $('#openToggle').checked = false;
        $$('#cuisineChips .chip').forEach((x, i) => x.classList.toggle('active', i === 0));
        loadRestaurants();
      });
      return;
    }
    grid.innerHTML = list.map(restaurantCard).join('');
  } catch (err) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><div class="empty-ico">⚠️</div><h3>Something went wrong</h3><p class="muted">${esc(err.message)}</p></div>`;
  }
}

function initRestaurantsPage() {
  const params = new URLSearchParams(location.search);
  state.q = params.get('q') || '';
  if (params.get('cuisine')) state.cuisine = params.get('cuisine');
  if (params.get('veg') === 'true') state.veg = true;
  if (params.get('sort')) state.sort = params.get('sort');
  $('#searchInput').value = state.q;
  $('#vegToggle').checked = state.veg;

  loadCuisines().then(() => {
    if (state.cuisine) {
      $$('#cuisineChips .chip').forEach((x) => x.classList.toggle('active', x.dataset.cuisine === state.cuisine));
    }
    loadRestaurants();
  });

  // =====================================
// FILTER POPUP FUNCTIONALITY
// =====================================

const filterPopup = document.getElementById('filtersPopup');
const filterBtn = document.getElementById('filterBtn');

const closeFiltersBtn = document.getElementById('closeFiltersBtn');
const filtersOverlay = document.getElementById('filtersOverlay');

const applyFiltersBtn = document.getElementById('applyFiltersBtn');
const resetFiltersBtn = document.getElementById('resetFiltersBtn');

const ratingSlider = document.getElementById('popupRating');
const minPriceSlider = document.getElementById('popupMinPrice');
const maxPriceSlider = document.getElementById('popupMaxPrice');

const ratingValue = document.getElementById('popupRatingValue');
const costValue = document.getElementById('popupCostValue');

const selectedSortText = document.getElementById('selectedSortText');

// Open popup
filterBtn?.addEventListener('click', () => {
    filterPopup.hidden = false;
});

// Close popup
function closeFilters() {
    filterPopup.hidden = true;
}

closeFiltersBtn?.addEventListener('click', closeFilters);
filtersOverlay?.addEventListener('click', closeFilters);

// Switch between Sort, Rating and Cost tabs
document.querySelectorAll('.filter-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        document.querySelectorAll('.filter-tab').forEach(item =>
            item.classList.remove('active')
        );

        document.querySelectorAll('.filter-panel').forEach(panel =>
            panel.classList.remove('active')
        );

        tab.classList.add('active');

        const panel = document.getElementById(
            'panel-' + tab.dataset.tab
        );

        panel?.classList.add('active');
    });
});

// Rating display
ratingSlider?.addEventListener('input', () => {
    ratingValue.textContent =
        Number(ratingSlider.value) === 1
            ? 'Any'
            : Number(ratingSlider.value).toFixed(1) + ' ★';
});

// Cost display
function updateCostDisplay() {
    const max = Number(maxPriceSlider.value);

    costValue.textContent =
        max === 15000
            ? 'Any'
            : 'Up to ₹' + max.toLocaleString('en-IN');
}

maxPriceSlider?.addEventListener('input', updateCostDisplay);

// Apply filters
applyFiltersBtn?.addEventListener('click', () => {

    const selectedSort = document.querySelector(
        'input[name="popupSort"]:checked'
    );

    state.sort = selectedSort?.value || 'popular';
    state.minRating = ratingSlider.value;
    state.maxPrice = maxPriceSlider.value;

    selectedSortText.textContent =
        selectedSort?.parentElement.querySelector('span').textContent
        || 'Popularity';

    closeFilters();
    loadRestaurants(true);
});

// Clear all
resetFiltersBtn?.addEventListener('click', () => {

    state.sort = 'popular';
    state.minRating = '1';
    state.minPrice = '0';
    state.maxPrice = '15000';

    document.querySelector(
        'input[name="popupSort"][value="popular"]'
    ).checked = true;

    ratingSlider.value = 1;
    maxPriceSlider.value = 15000;

    ratingValue.textContent = 'Any';
    selectedSortText.textContent = 'Popularity';

    updateCostDisplay();

    loadRestaurants(true);
});


  const debounced = debounce(() => { state.q = $('#searchInput').value.trim(); loadRestaurants(); }, 350);
  $('#searchInput').addEventListener('input', debounced);
  $('#vegToggle').addEventListener('change', () => { state.veg = $('#vegToggle').checked; loadRestaurants(); });
  $('#openToggle').addEventListener('change', () => { state.open = $('#openToggle').checked; loadRestaurants(); });
}

document.addEventListener('DOMContentLoaded', () => {
  if (typeof initLayout === 'function') initLayout({ active: 'restaurants', title: 'Restaurants' });
  initRestaurantsPage();
});

const REST_PAGE_SIZE = 8;
const restState = { page: 0, total: 0, loading: false };

function ensureRestLoadMore(grid, visible) {
  let wrap = grid.querySelector('#restLoadMoreWrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'restLoadMoreWrap';
    wrap.className = 'load-more-wrap';
    wrap.innerHTML = `<button type="button" id="restLoadMore" class="btn btn-ghost">Load more</button>`;
    grid.appendChild(wrap);
    wrap.querySelector('#restLoadMore').addEventListener('click', () => loadRestaurants(false));
  }
  wrap.style.display = visible ? '' : 'none';
}

async function loadRestaurants(reset = true) {
  const grid = $('#restGrid');
  if (!grid) return;

  if (reset) {
    restState.page = 0;
    restState.total = 0;
    grid.innerHTML = Array.from({ length: 6 }, skeletonCard).join('');
  }
  if (restState.loading) return;
  restState.loading = true;

  try {
    const params = {
      limit: REST_PAGE_SIZE,
      offset: restState.page * REST_PAGE_SIZE,
    };
    if (state.q) params.q = state.q;
    if (state.cuisine) params.cuisine = state.cuisine;
    if (state.veg) params.veg = 'true';
    if (state.open) params.open = 'true';
    if (state.sort) params.sort = state.sort;

    const res = await api.get('/restaurants', params);
    const payload = res?.data ?? res;
    const rawList = Array.isArray(payload) ? payload : (payload?.restaurants || []);
    restState.total = res?.total ?? payload?.total ?? rawList.length;
    const list = rawList.map(normalizeRestaurant);

    if (reset) {
      $('#resultCount').textContent = `${restState.total} place${restState.total === 1 ? '' : 's'} near you`;
      grid.innerHTML = '';
    }

    if (!list.length && restState.page === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
        <div class="empty-ico">🔍</div><h3>No matches found</h3>
        <p class="muted">Try a different search term or clear the filters.</p>
        <button type="button" class="btn btn-primary" id="clearFilters">Clear filters</button></div>`;
      ensureRestLoadMore(grid, false);
      // re-attach clearFilters listener if needed (or leave as existing)
      return;
    }

    const wrap = grid.querySelector('#restLoadMoreWrap');
    if (wrap) wrap.insertAdjacentHTML('beforebegin', list.map(restaurantCard).join(''));
    else grid.insertAdjacentHTML('beforeend', list.map(restaurantCard).join(''));

    restState.page += 1;
    const shown = grid.querySelectorAll('.r-card:not(.skeleton-card)').length;
    ensureRestLoadMore(grid, shown < restState.total);
  } catch (err) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><div class="empty-ico">⚠️</div><h3>Something went wrong</h3><p class="muted">${esc(err.message)}</p></div>`;
    ensureRestLoadMore(grid, false);
  } finally {
    restState.loading = false;
  }
}


