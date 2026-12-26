/**
 * Twiggy Genie — landing page: location + cuisine tiles + top-rated (chunked 8/page)
 */
'use strict';

const DEFAULT_CITY = 'Bengaluru';
const HOME_PAGE_SIZE = 8;

const homeState = {
  location: localStorage.getItem('fh_home_loc') || DEFAULT_CITY,
  cuisine: localStorage.getItem('fh_home_cuisine') || '',
  page: 0,
  total: 0,
  loading: false,
};

function normalizeHomeRestaurant(r) {
  return {
    ...r,
    cuisines: Array.isArray(r.cuisines)
      ? r.cuisines
      : (r.cuisine ? String(r.cuisine).split(',').map((s) => s.trim()).filter(Boolean) : []),
    isOpen: r.is_open ?? r.isOpen ?? true,
    area: r.area || r.address || '',
    rating: r.rating ?? 4.2,
    deliveryTimeMin: r.deliveryTimeMin ?? 30,
    distanceKm: r.distanceKm ?? 2.5,
    costForTwo: r.costForTwo ?? 400,
    image: r.image_url || r.image || '',
    promoted: r.promoted ?? false,
    offer: r.offer ?? '',
    veg: r.veg ?? false,
  };
}

async function reverseGeocode(lat, lon) {
  const key = `geo_${lat.toFixed(2)}_${lon.toFixed(2)}`;
  const cached = localStorage.getItem(key);
  if (cached) return cached;
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Reverse geocode failed');
  const data = await res.json();
  const a = data.address || {};
  const city = a.city || a.town || a.village || a.suburb || a.state || data.display_name || '';
  if (city) localStorage.setItem(key, city);
  return city;
}

async function saveUserLocation(location) {
  localStorage.setItem('fh_home_loc', location);
  if (typeof isLoggedIn === 'function' && !isLoggedIn()) return;
  try {
    const res = await api.patch('/auth/location', { location });
    const payload = res?.data ?? res;
    if (payload?.user) localStorage.setItem(CONFIG.USER_KEY, JSON.stringify(payload.user));
  } catch (e) { console.warn('save location failed', e); }
}

function updateHomeHeading() {
  const heading = document.getElementById('popularHeading');
  const label = document.getElementById('heroLocLabel');

  if (label) label.textContent = homeState.location;

  const tileText = homeState.cuisine ? ` · ${homeState.cuisine}` : '';
  if (heading) heading.textContent = `Top-rated near you in ${homeState.location}${tileText}`;
}

function homeCardHtml(r) {
  return `
    <article class="r-card" data-id="${esc(r.id)}">
      <a href="pages/restaurant-details.html?id=${encodeURIComponent(r.id)}" class="r-card-link" aria-label="View ${esc(r.name)}">
        ${coverHtml(r)}
        ${r.promoted ? '<span class="ribbon">Promoted</span>' : ''}
        <div class="r-offer">${r.isOpen && r.offer ? esc(r.offer) : r.isOpen ? '' : '<span class="closed-tag">Closed</span>'}</div>
        <div class="r-body">
          <div class="r-title-row"><h3 class="r-name">${esc(r.name)}</h3>${ratingPill(r.rating)}</div>
          <p class="r-meta">${esc(r.cuisines.join(' · '))}</p>
          <div class="r-foot"><span>${formatINR(r.costForTwo)} for two</span><span class="sep">•</span><span>${r.deliveryTimeMin} min</span></div>
        </div>
      </a>
    </article>`;
}

async function loadTopRated(reset = false) {
  const grid = document.getElementById('popularGrid');
  const moreBtn = document.getElementById('homeLoadMore');
  if (!grid) return;
  if (reset) {
    homeState.page = 0;
    homeState.total = 0;
    grid.innerHTML = Array.from({ length: 8 }, () => `
      <div class="r-card skeleton-card" aria-hidden="true">
        <div class="sk sk-cover"></div>
        <div class="r-body"><div class="sk sk-line w70"></div><div class="sk sk-line w40"></div></div>
      </div>`).join('');
  }
  if (homeState.loading) return;
  homeState.loading = true;
  try {
    const params = {
      q: homeState.location,
      limit: HOME_PAGE_SIZE,
      offset: homeState.page * HOME_PAGE_SIZE,
    };
    if (homeState.cuisine) params.cuisine = homeState.cuisine;

    const res = await api.get('/restaurants', params);
    const payload = res?.data ?? res;
    const raw = Array.isArray(payload) ? payload : (payload?.restaurants || []);
    homeState.total = res?.total ?? payload?.total ?? raw.length;
    const list = raw.map(normalizeHomeRestaurant).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));

    if (reset) grid.innerHTML = '';
    if (!list.length && homeState.page === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
        <div class="empty-ico">🔍</div><h3>No restaurants found in ${esc(homeState.location)}${homeState.cuisine ? ' for ' + esc(homeState.cuisine) : ''}</h3>
        <a class="btn btn-primary" href="pages/restaurants.html?q=${encodeURIComponent(homeState.location)}">Browse all</a>
      </div>`;
      if (moreBtn) moreBtn.style.display = 'none';
      return;
    }
    grid.insertAdjacentHTML('beforeend', list.map(homeCardHtml).join(''));
    homeState.page += 1;

    const shown = grid.querySelectorAll('.r-card:not(.skeleton-card)').length;
    if (moreBtn) {
      moreBtn.style.display = shown < homeState.total ? '' : 'none';
    }
  } catch (e) {
    console.error('loadTopRated failed', e);
    if (reset && grid) grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><div class="empty-ico">⚠️</div><h3>Could not load restaurants</h3></div>`;
  } finally {
    homeState.loading = false;
  }
}

function initCuisineTiles() {
  $$('.cuisine-tile').forEach((tile) => {
    const c = tile.dataset.cuisine || '';
    tile.classList.toggle('active', c === homeState.cuisine);

    tile.addEventListener('click', () => {
      homeState.cuisine = (homeState.cuisine === c) ? '' : c;
      localStorage.setItem('fh_home_cuisine', homeState.cuisine);

      $$('.cuisine-tile').forEach((x) => {
        x.classList.toggle('active', (x.dataset.cuisine || '') === homeState.cuisine);
      });

      updateHomeHeading();
      loadTopRated(true);
    });
  });
}

function initHeroSearch() {
  const form = document.getElementById('heroSearchForm');
  const input = document.getElementById('heroSearch');
  const locBtn = document.getElementById('heroLocBtn');
  const locLabel = document.getElementById('heroLocLabel');
  const box = document.getElementById('heroSuggestions');
  if (!form || !input) return;

  if (locLabel) locLabel.textContent = homeState.location;
  if (input) input.value = '';

  let currentList = [];
  const hideBox = () => { if (box) { box.hidden = true; box.innerHTML = ''; } };
 
const showBox = (restaurants, dishes) => {
  if (!box) return;

  currentList = [
    ...restaurants.map(r => ({ ...r, resultType: 'restaurant' })),
    ...dishes.map(d => ({ ...d, resultType: 'dish' }))
  ];

  if (!currentList.length) {
    hideBox();
    return;
  }

  box.innerHTML = currentList.map(item => {
    if (item.resultType === 'dish') {
      return `
        <button type="button" class="suggestion-item"
          data-type="dish" data-id="${esc(item.id)}">
          <strong>${esc(item.name)}</strong>
          <small>Dish · ₹${Number(item.price).toFixed(0)} · ${esc(item.restaurant_name)}</small>
        </button>`;
    }

    return `
      <button type="button" class="suggestion-item"
        data-type="restaurant" data-id="${esc(item.id)}">
        <strong>${esc(item.name).slice(0, 40)}</strong>
        <small>Restaurant · ${esc(item.cuisine || '')}</small>
      </button>`;
  }).join('');

  box.hidden = false;

  box.querySelectorAll('.suggestion-item').forEach(button => {
    button.addEventListener('click', () => {
      const item = currentList.find(
        x => String(x.id) === String(button.dataset.id) &&
             x.resultType === button.dataset.type
      );

      if (!item) return;

      hideBox();

      const restaurantId = item.resultType === 'dish'
        ? item.restaurant_id
        : item.id;

      location.href =
        `pages/restaurant-details.html?id=${encodeURIComponent(restaurantId)}`;
    });
  });
};


  
const runLive = async (q) => {
  const text = (q || '').trim();

  if (text.length < 2) {
    hideBox();
    return;
  }

  try {
    const res = await api.get('/search', {
      q: text,
      limit: 6
    });

    const payload = res?.data ?? res;

    showBox(
      payload?.restaurants || [],
      payload?.dishes || []
    );
  } catch (e) {
    console.error('Live food search failed:', e);
    hideBox();
  }
};


  input.addEventListener('input', debounce(() => runLive(input.value), 300));
  input.addEventListener('focus', () => { if (input.value.trim()) runLive(input.value); });
  document.addEventListener('click', (e) => { if (box && !form.contains(e.target)) hideBox(); });

form.addEventListener('submit', (e) => {
  e.preventDefault();

  const q = input.value.trim();
  if (!q) return;

  hideBox();

  location.href = `pages/restaurants.html?q=${encodeURIComponent(q)}`;
});

  locBtn?.addEventListener('click', () => {
    if (!navigator.geolocation) return alert('Geolocation is not supported.');
    if (locLabel) locLabel.textContent = 'Locating…';
    navigator.geolocation.getCurrentPosition(async (pos) => {
      try {
        const city = await reverseGeocode(pos.coords.latitude, pos.coords.longitude);
        const label = city || DEFAULT_CITY;
        if (locLabel) locLabel.textContent = label;
        homeState.location = label;
        saveUserLocation(label);
        updateHomeHeading();
        loadTopRated(true);
      } catch {
        homeState.location = DEFAULT_CITY;
        if (locLabel) locLabel.textContent = DEFAULT_CITY;
        updateHomeHeading();
        loadTopRated(true);
      }
    }, () => {
      homeState.location = DEFAULT_CITY;
      if (locLabel) locLabel.textContent = DEFAULT_CITY;
      updateHomeHeading();
      loadTopRated(true);
    }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 5000 });
  });
}

function initHome() {
  initCuisineTiles();
  initHeroSearch();
  updateHomeHeading();
  loadTopRated(true);

  const moreBtn = document.getElementById('homeLoadMore');
  if (moreBtn) moreBtn.addEventListener('click', () => loadTopRated(false));
}

document.addEventListener('DOMContentLoaded', () => {
  if (typeof initLayout === 'function') initLayout({ active: 'home', title: 'Home' });
  initHome();
});

function ensureLoadMoreButton(grid, visible) {
  let wrap = grid.querySelector('#homeLoadMoreWrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'homeLoadMoreWrap';
    wrap.className = 'load-more-wrap';
    wrap.innerHTML = `<button type="button" id="homeLoadMore" class="btn btn-ghost">Load more</button>`;
    grid.appendChild(wrap);
    wrap.querySelector('#homeLoadMore').addEventListener('click', () => loadTopRated(false));
  }
  wrap.style.display = visible ? '' : 'none';
}

async function loadTopRated(reset = false) {
  const grid = document.getElementById('popularGrid');
  if (!grid) return;

  if (reset) {
    homeState.page = 0;
    homeState.total = 0;
    grid.innerHTML = Array.from({ length: 8 }, () => `
      <div class="r-card skeleton-card" aria-hidden="true">
        <div class="sk sk-cover"></div>
        <div class="r-body"><div class="sk sk-line w70"></div><div class="sk sk-line w40"></div></div>
      </div>`).join('');
  }
  if (homeState.loading) return;
  homeState.loading = true;

  try {
    const params = {
      q: homeState.location,
      limit: HOME_PAGE_SIZE,              // 8
      offset: homeState.page * HOME_PAGE_SIZE,
    };
    if (homeState.cuisine) params.cuisine = homeState.cuisine;

    const res = await api.get('/restaurants', params);
    const payload = res?.data ?? res;
    const raw = Array.isArray(payload) ? payload : (payload?.restaurants || []);
    homeState.total = res?.total ?? payload?.total ?? raw.length;
    const list = raw.map(normalizeHomeRestaurant).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));

    if (reset) grid.innerHTML = '';

    if (!list.length && homeState.page === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
        <div class="empty-ico">🔍</div><h3>No restaurants found in ${esc(homeState.location)}${homeState.cuisine ? ' for ' + esc(homeState.cuisine) : ''}</h3>
        <a class="btn btn-primary" href="pages/restaurants.html?q=${encodeURIComponent(homeState.location)}">Browse all</a>
      </div>`;
      ensureLoadMoreButton(grid, false);
      return;
    }

    // append before load-more button (if exists)
    const wrap = grid.querySelector('#homeLoadMoreWrap');
    if (wrap) wrap.insertAdjacentHTML('beforebegin', list.map(homeCardHtml).join(''));
    else grid.insertAdjacentHTML('beforeend', list.map(homeCardHtml).join(''));

    homeState.page += 1;

    const shown = grid.querySelectorAll('.r-card:not(.skeleton-card)').length;
    ensureLoadMoreButton(grid, shown < homeState.total);
  } catch (e) {
    console.error('loadTopRated failed', e);
    if (reset) grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><div class="empty-ico">⚠️</div><h3>Could not load restaurants</h3></div>`;
    ensureLoadMoreButton(grid, false);
  } finally {
    homeState.loading = false;
  }
}