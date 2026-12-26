'use strict';

function openTrackingPopup(orderId, restaurantLoc, deliveryLoc) {
  // Remove old popup if exists
  document.getElementById('fh-track-popup')?.remove();

  const popup = document.createElement('div');
  popup.id = 'fh-track-popup';
  popup.style.cssText = `
    position: fixed; inset: 0; background: rgba(20,10,12,.65);
    display: flex; align-items: center; justify-content: center; z-index: 500;
  `;

  popup.innerHTML = `
    <div id="fh-track-card" style="
      background:#fff; width:min(680px,92%); border-radius:16px; overflow:hidden;
      box-shadow:0 12px 40px rgba(0,0,0,.35); transition:all .2s ease;
    ">
      <div style="display:flex; justify-content:space-between; align-items:center;
                  padding:.9rem 1.1rem; border-bottom:1px solid #eee;">
        <strong>Track order #${orderId}</strong>
        <div style="display:flex; gap:.4rem;">
          <button id="fh-track-min" title="Minimize"
            style="border:none;background:#f2f2f2;border-radius:6px;width:30px;height:30px;cursor:pointer;font-size:1rem;">–</button>
          <button id="fh-track-max" title="Maximize"
            style="border:none;background:#f2f2f2;border-radius:6px;width:30px;height:30px;cursor:pointer;font-size:1rem;">⛶</button>
          <button id="fh-track-close" title="Close"
            style="border:none;background:#f2f2f2;border-radius:6px;width:30px;height:30px;cursor:pointer;font-size:1rem;">×</button>
        </div>
      </div>
      <div id="fh-track-map" style="height:360px; width:100%;"></div>
      <div style="padding:.85rem 1.1rem; font-size:.86rem; color:#555;">
        <span id="fh-track-status">Waiting for rider location…</span>
      </div>
    </div>
  `;
  document.body.appendChild(popup);

  const card = popup.querySelector('#fh-track-card');
  const mapDiv = popup.querySelector('#fh-track-map');

  // Init map
  const map = L.map(mapDiv).setView(
    [restaurantLoc?.lat || 12.9716, restaurantLoc?.lng || 77.5946], 13
  );
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap contributors'
  }).addTo(map);

  // Markers
  const homeIcon = L.divIcon({ html: '🏠', className: '', iconSize: [24,24] });
  const restIcon = L.divIcon({ html: '🍽️', className: '', iconSize: [24,24] });
  const riderIcon = L.divIcon({ html: '🛵', className: '', iconSize: [28,28] });

  if (restaurantLoc) {
    L.marker([restaurantLoc.lat, restaurantLoc.lng], { icon: restIcon }).addTo(map).bindPopup('Restaurant');
  }
  if (deliveryLoc) {
    L.marker([deliveryLoc.lat, deliveryLoc.lng], { icon: homeIcon }).addTo(map).bindPopup('Delivery address');
  }
  const riderMarker = L.marker(
    [restaurantLoc?.lat || 12.9716, restaurantLoc?.lng || 77.5946],
    { icon: riderIcon }
  ).addTo(map).bindPopup('Rider');

  const statusEl = popup.querySelector('#fh-track-status');
  const STATUS_LABEL = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

  // ---- minimize / maximize / close ----
  let state = 'normal';   // 'normal' | 'min' | 'max'

  function applyState() {
    if (state === 'min') {
      popup.style.background = 'transparent';
      popup.style.alignItems = 'flex-end';
      popup.style.justifyContent = 'flex-end';
      popup.style.padding = '1rem';
      card.style.width = '260px';
      card.style.borderRadius = '12px';
      mapDiv.style.height = '0px';
      card.querySelector('.fh-track-status')?.style.setProperty('display','none');
      statusEl.parentElement.style.display = 'none';
    } else if (state === 'max') {
      popup.style.background = 'rgba(20,10,12,.75)';
      popup.style.alignItems = 'center';
      popup.style.justifyContent = 'center';
      popup.style.padding = '0';
      card.style.width = '96vw';
      card.style.height = '92vh';
      card.style.display = 'flex';
      card.style.flexDirection = 'column';
      card.style.borderRadius = '12px';
      mapDiv.style.height = 'auto';
      mapDiv.style.flex = '1';
      statusEl.parentElement.style.display = 'block';
    } else {
      popup.style.background = 'rgba(20,10,12,.65)';
      popup.style.alignItems = 'center';
      popup.style.justifyContent = 'center';
      popup.style.padding = '0';
      card.style.width = 'min(680px,92%)';
      card.style.height = 'auto';
      card.style.display = 'block';
      card.style.borderRadius = '16px';
      mapDiv.style.height = '360px';
      mapDiv.style.flex = '';
      statusEl.parentElement.style.display = 'block';
    }
    setTimeout(() => map.invalidateSize(), 200);
  }

  popup.querySelector('#fh-track-min').onclick = () => {
    state = (state === 'min') ? 'normal' : 'min';
    applyState();
  };
  popup.querySelector('#fh-track-max').onclick = () => {
    state = (state === 'max') ? 'normal' : 'max';
    applyState();
  };
  popup.querySelector('#fh-track-close').onclick = () => {
    popup.remove();
    if (window._fhTrackWs) { try { window._fhTrackWs.close(); } catch(e){} }
    if (window._fhTrackPoll) { clearInterval(window._fhTrackPoll); window._fhTrackPoll = null; }
  };

  // ---- WebSocket live updates ----
  const token = localStorage.getItem(CONFIG.TOKEN_KEY) || '';
  const wsUrl = CONFIG.API_BASE_URL.replace(/^http/, 'ws').replace(/\/api$/, '') +
                `/api/tracking/ws/${encodeURIComponent(orderId)}?token=${encodeURIComponent(token)}`;

  const refreshLoc = () => {
    api.get(`/tracking/orders/${orderId}/location`).then(res => {
      const loc = res?.data ?? res;
      if (loc && loc.latitude && loc.longitude) {
        riderMarker.setLatLng([loc.latitude, loc.longitude]);
        map.panTo([loc.latitude, loc.longitude]);
        statusEl.textContent = `Rider at ${Number(loc.latitude).toFixed(4)}, ${Number(loc.longitude).toFixed(4)}`;
      }
    }).catch(() => {});
  };

  try {
    const ws = new WebSocket(wsUrl);
    window._fhTrackWs = ws;
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'rider_location') {
        riderMarker.setLatLng([msg.latitude, msg.longitude]);
        map.panTo([msg.latitude, msg.longitude]);
        statusEl.textContent =
          `Rider at ${Number(msg.latitude).toFixed(4)}, ${Number(msg.longitude).toFixed(4)}`;
      }
      if (msg.type === 'order_status') {
        statusEl.textContent = `Status: ${STATUS_LABEL[msg.status] || msg.status}`;
      }
    };
    ws.onerror = () => { statusEl.textContent = 'Live tracking (polling) — showing last known location.'; };
  } catch (err) {
    statusEl.textContent = 'Live tracking (polling): ' + err.message;
  }

  refreshLoc();
  if (window._fhTrackPoll) clearInterval(window._fhTrackPoll);
  window._fhTrackPoll = setInterval(refreshLoc, 5000);
}