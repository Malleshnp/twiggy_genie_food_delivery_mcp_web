
/**
 * Twiggy Genie — profile page controller: profile, addresses, payments,
 * preferences, notifications, favourites, privacy, order history.
 */
'use strict';

let PROFILE = {};

async function loadProfile() {
  try {
    const cached = JSON.parse(localStorage.getItem(CONFIG.USER_KEY) || 'null');
    if (cached && typeof cached === 'object') {
      PROFILE = { ...cached, ...PROFILE };
      renderProfile();
    }
  } catch (_) {}
  const res = await api.get('/profile');
  const remote = res?.user ?? res?.data?.user ?? res?.data ?? {};
  PROFILE = { ...PROFILE, ...remote };
  try {
    const cached = JSON.parse(localStorage.getItem(CONFIG.USER_KEY) || '{}');
    localStorage.setItem(CONFIG.USER_KEY, JSON.stringify({ ...cached, name: PROFILE.name, email: PROFILE.email, phone: PROFILE.phone, role: PROFILE.role || cached.role }));
  } catch (_) {}
  renderProfile();
}

function renderProfile() {
  $('#profileName').value = PROFILE.name || '';
  $('#profilePhone').value = PROFILE.phone || '';
  $('#profileEmail').value = PROFILE.email || '';

  // Update sidebar name and email
  const miniName = document.getElementById('miniName');
  const miniEmail = document.getElementById('miniEmail');

  if (miniName) miniName.textContent = PROFILE.name || 'User';
  if (miniEmail) miniEmail.textContent = PROFILE.email || '';

  const photo = $('#profilePhoto');
  if (PROFILE.photo_url) {
    photo.src = PROFILE.photo_url;
  } else {
    photo.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(PROFILE.name || 'U')}&background=e23744&color=fff`;
  }

  $('#profileDiet').value = PROFILE.diet || 'non_veg';
  $('#profileAllergens').value = (PROFILE.allergens || []).join(', ');
  $('#profileBudget').value = PROFILE.budget ?? 500;
  $('#profileTheme').value = PROFILE.theme || 'system';
  $('#profileLanguage').value = PROFILE.language || 'en';

  const np = PROFILE.notification_prefs || {};
  $('#notifgeneral').checked = !!np.general;
  $('#notifSms').checked = !!np.sms;

  applyTheme(PROFILE.theme || 'system');
  renderAddresses();
  renderFavourites();
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'dark') root.setAttribute('data-theme', 'dark');
  else if (theme === 'light') root.setAttribute('data-theme', 'light');
  else {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
  }
}

/* ---------- Top profile card ---------- */
function initProfileCard() {
  $('#uploadPhotoBtn').addEventListener('click', () => $('#photoInput').click());
  $('#photoInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return alert('Please select an image');
    if (file.size > 2 * 1024 * 1024) return alert('Image must be under 2MB');
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result;
      $('#profilePhoto').src = dataUrl;
      await api.patch('/profile', { photo_url: dataUrl });
      PROFILE.photo_url = dataUrl;
      toast('Photo updated', 'success');
    };
    reader.readAsDataURL(file);
  });

  $('#saveProfileBtn').addEventListener('click', async () => {
    const payload = {
      name: $('#profileName').value.trim(),
      phone: $('#profilePhone').value.trim(),
    };
    if (payload.name.length < 2) return alert('Name must be at least 2 characters');
    try {
      await api.patch('/profile', payload);
      toast('Profile saved', 'success');
      await loadProfile();
    } catch (err) { alert(err.message); }
  });
}

/* ---------- Addresses ---------- */
function renderAddresses() {
  const list = $('#addressList');
  const addrs = PROFILE.saved_addresses || [];
  if (!addrs.length) {
    list.innerHTML = `<p class="muted">No saved addresses yet.</p>`;
    return;
  }
  list.innerHTML = addrs.map((a, i) => `
    <div class="profile-row">
      <div>
        <strong>${esc(a.label || 'Address')}</strong>
        <small class="muted">${esc(a.line || '')}, ${esc(a.city || '')} ${esc(a.pincode || '')}</small>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" data-remove-addr="${i}">Remove</button>
    </div>`).join('');
  $$('[data-remove-addr]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const res = await api.delete('/profile/addresses/' + b.dataset.removeAddr);
      PROFILE.saved_addresses = res.saved_addresses || res.data?.saved_addresses || [];
      renderAddresses();
      toast('Address removed', 'info');
    } catch (err) { alert(err.message); }
  }));
}

function initAddresses() {
  $('#addAddressBtn').addEventListener('click', async () => {
    const label = prompt('Label (Home / Work / Other):', 'Home');
    if (label === null) return;
    const line = prompt('Address line:');
    if (!line) return;
    const city = prompt('City:', PROFILE.location || 'Bengaluru');
    if (!city) return;
    const pincode = prompt('Pincode (6 digits):');
    try {
      const res = await api.post('/profile/addresses', { label, line, city, pincode });
      PROFILE.saved_addresses = res.saved_addresses || res.data?.saved_addresses || [];
      renderAddresses();
      toast('Address added', 'success');
    } catch (err) { alert(err.message); }
  });
}




/* ---------- Preferences ---------- */
function initPreferences() {
  $('#savePreferencesBtn').addEventListener('click', async () => {
    const diet = $('#profileDiet').value;
    const allergens = $('#profileAllergens').value.split(',').map(s => s.trim()).filter(Boolean);
    const budget = Number($('#profileBudget').value) || 0;
    try {
      await api.patch('/profile', { diet, allergens, budget });
      toast('Preferences saved', 'success');
      await loadProfile();
    } catch (err) { alert(err.message); }
  });
}

/* ---------- Appearance ---------- */
function initAppearance() {
  $('#saveAppearanceBtn').addEventListener('click', async () => {
    const theme = $('#profileTheme').value;
    try {
      await api.patch('/profile', { theme });
      applyTheme(theme);
      toast('Appearance saved', 'success');
    } catch (err) { alert(err.message); }
  });
}

/* ---------- Language ---------- */
function initLanguage() {
  $('#saveLanguageBtn').addEventListener('click', async () => {
    const language = $('#profileLanguage').value;
    try {
      await api.patch('/profile', { language });
      toast('Language saved', 'success');
    } catch (err) { alert(err.message); }
  });
}

/* ---------- Notifications (auto-save on toggle) ---------- */
function initNotifications() {
  const save = async () => {
    const prefs = {
      email: $('#notifgeneral').checked,   // "Notifications" general toggle
      sms: $('#notifSms').checked,
    };
    try {
      await api.patch('/profile/notifications', prefs);
      PROFILE.notification_prefs = prefs;
      toast('Notifications updated', 'success');
    } catch (err) { alert(err.message); }
  };
  $('#notifgeneral').addEventListener('change', save);
  $('#notifSms').addEventListener('change', save);
}

/* ---------- Favourites ---------- */
async function renderFavourites() {
  const list = $('#favouritesList');
  const ids = PROFILE.favourites || [];
  if (!ids.length) {
    list.innerHTML = `<p class="muted">No favourite restaurants yet.</p>`;
    return;
  }
  try {
    const results = await Promise.all(ids.map((id) =>
      api.get('/restaurants/' + encodeURIComponent(id)).then(r => r?.data ?? r).catch(() => null)
    ));
    const restos = results.filter(Boolean);
    list.innerHTML = restos.map((r) => `
      <div class="profile-row">
        <div>
          <strong><a href="restaurant-details.html?id=${encodeURIComponent(r.id)}">${esc(r.name)}</a></strong>
          <small class="muted">${esc(r.cuisine || '')}</small>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-unfav="${r.id}">Remove</button>
      </div>`).join('');
    $$('[data-unfav]').forEach((b) => b.addEventListener('click', async () => {
      try {
        const res = await api.post('/profile/favourites/' + b.dataset.unfav);
        PROFILE.favourites = res.favourites || res.data?.favourites || [];
        renderFavourites();
        toast('Removed from favourites', 'info');
      } catch (err) { alert(err.message); }
    }));
  } catch {
    list.innerHTML = `<p class="muted">Could not load favourites.</p>`;
  }
}

/* ---------- Privacy & Security ---------- */
function initSecurity() {

  // Two-factor authentication
  $('#twoFactorToggle').addEventListener('change', async (e) => {
    try {
      await api.patch('/profile', {
        two_factor_enabled: e.target.checked
      });

      PROFILE.two_factor_enabled = e.target.checked;
      toast(e.target.checked ? '2FA enabled' : '2FA disabled', 'info');

    } catch (err) {
      alert(err.message);
      e.target.checked = !e.target.checked;
    }
  });

  // Delete account
  $('#deleteAccountBtn').addEventListener('click', async () => {
    const yes = await confirmDialog(
      'Delete your account? This will deactivate it.',
      { danger: true, confirmLabel: 'Delete' }
    );

    if (!yes) return;

    try {
      await api.delete('/profile');
      toast('Account deactivated', 'info');
      setTimeout(() => {
        logout();
      }, 800);

    } catch (err) {
      alert(err.message);
    }
  });
}


/* ---------- Boot ---------- */
document.addEventListener('DOMContentLoaded', async () => {
  if (typeof initLayout === 'function') initLayout({ active: '', title: 'Profile' });
  if (typeof isLoggedIn === 'function' && !isLoggedIn()) {
    location.href = 'login.html';
    return;
  }
  (function injectRoleBackLink() {
    try {
      const u = JSON.parse(localStorage.getItem(CONFIG.USER_KEY) || 'null');
      const role = u?.role;
      let href = '../index.html';
      let label = '← Back to Home';
      if (role === 'restaurant_owner') {
        href = 'owner.html';
        label = '← Back to Restaurant Dashboard';
      } else if (role === 'delivery_partner' || role === 'delivery') {
        href = 'delivery.html';
        label = '← Back to Delivery Dashboard';
      }
      const host = document.querySelector('.profile-shell') || document.querySelector('main') || document.body;
      if (host && !document.getElementById('roleBackLink')) {
        const bar = document.createElement('div');
        bar.style.cssText = 'margin: 12px 0 16px; display: flex; justify-content: space-between; align-items: center;';
        bar.innerHTML = `<a id="roleBackLink" href="${href}" class="btn btn-outline btn-sm">${label}</a>`;
        host.prepend(bar);
      }
    } catch (_) {}
  })();
  initProfileCard();
  initAddresses();
  initPayments();
  initPreferences();
  initAppearance();
  initNotifications();
  initSecurity();
  initPrivacyModal();
  initLanguage();
  try {
    await loadProfile();
  } catch (e) {
    console.error('profile load failed', e);
    toast('Could not load profile', 'error');
  }
});


/* ---------- Privacy rules modal (self-contained) ---------- */
(function setupPrivacyModal() {
  function bind() {
    const modal = document.getElementById('privacyModal');
    const openBtn = document.getElementById('privacyRulesBtn');
    const closeX = document.getElementById('privacyCloseX');
    const closeBtn = document.getElementById('privacyCloseBtn');
    const acceptBox = document.getElementById('privacyAccept');
    const acceptBtn = document.getElementById('privacyAcceptBtn');
    if (!modal || !openBtn) return;

    const open = () => {
      modal.hidden = false;
      if (acceptBox) acceptBox.checked = localStorage.getItem('fh_privacy_accepted') === '1';
      if (acceptBtn) acceptBtn.disabled = !(acceptBox && acceptBox.checked);
    };
    const close = () => { modal.hidden = true; };

    openBtn.onclick = open;
    if (closeX) closeX.onclick = close;
    if (closeBtn) closeBtn.onclick = close;
    modal.onclick = (e) => { if (e.target === modal) close(); };
    if (acceptBox) {
      acceptBox.onchange = () => {
        if (acceptBtn) acceptBtn.disabled = !acceptBox.checked;
      };
    }
    if (acceptBtn) {
      acceptBtn.onclick = async () => {
        localStorage.setItem('fh_privacy_accepted', '1');
        try { await api.patch('/profile', { privacy_accepted: true }); } catch {}
        if (typeof toast === 'function') toast('Privacy rules accepted', 'success');
        close();
      };
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();

/* ---------- Change password modal (self-contained) ---------- */
(function setupChangePasswordModal() {
  function bind() {
    const modal = document.getElementById('changePwModal');
    const openBtn = document.getElementById('changePasswordBtn');
    const closeX = document.getElementById('cpwCloseX');
    const closeBtn = document.getElementById('cpwCloseBtn');
    const submitBtn = document.getElementById('cpwSubmitBtn');
    const cur = document.getElementById('currentPassword');
    const nw = document.getElementById('newPassword');
    const cf = document.getElementById('confirmPassword');
    const errEl = document.getElementById('cpwError');
    if (!modal || !openBtn) return;

    const open = () => {
      if (cur) cur.value = '';
      if (nw) nw.value = '';
      if (cf) cf.value = '';
      if (errEl) errEl.textContent = '';
      modal.hidden = false;
      cur?.focus();
    };
    const close = () => { modal.hidden = true; };

    openBtn.onclick = open;
    if (closeX) closeX.onclick = close;
    if (closeBtn) closeBtn.onclick = close;
    modal.onclick = (e) => { if (e.target === modal) close(); };

    if (submitBtn) {
      submitBtn.onclick = async () => {
        const current_password = (cur?.value || '').trim();
        const new_password = (nw?.value || '').trim();
        const confirm = (cf?.value || '').trim();

        if (errEl) errEl.textContent = '';
        if (!current_password) { if (errEl) errEl.textContent = 'Enter your current password.'; return; }
        if (new_password.length < 8 || !/[a-zA-Z]/.test(new_password) || !/\d/.test(new_password)) {
          if (errEl) errEl.textContent = 'New password must be 8+ characters with letters and numbers.';
          return;
        }
        if (new_password !== confirm) {
          if (errEl) errEl.textContent = 'New passwords do not match.';
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Updating…';
        try {
          await api.post('/profile/change-password', { current_password, new_password });
          if (typeof toast === 'function') toast('Password changed', 'success');
          close();
        } catch (e) {
          if (errEl) errEl.textContent = e.message || 'Could not change password.';
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Update password';
        }
      };
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();





(function setupProfileNav() {
  function bind() {
    const items = document.querySelectorAll('.pnav-item');
    const panels = document.querySelectorAll('.profile-panel');
    if (!items.length) return;

    const show = (key) => {
      items.forEach((b) => b.classList.toggle('active', b.dataset.section === key));
      panels.forEach((p) => { p.hidden = p.dataset.panel !== key; });
    };

    items.forEach((b) => {
      b.onclick = () => show(b.dataset.section);
    });

    // optional: open section from hash (#notifications etc.)
    const h = (location.hash || '').replace('#', '');
    if (h && document.querySelector(`.profile-panel[data-panel="${h}"]`)) show(h);
    else show('overview');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();