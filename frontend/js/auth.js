/**
 * Twiggy Genie — login & signup page controllers.
 */
'use strict';

function storeAuthSession(payload) {
  if (!payload || !payload.access_token || !payload.user) {
    throw new Error('Invalid auth response');
  }
  localStorage.setItem(CONFIG.TOKEN_KEY, payload.access_token);
  localStorage.setItem(CONFIG.USER_KEY, JSON.stringify(payload.user));
}

function redirectByRole(role) {
  if (role === 'restaurant_owner') {
    location.href = '../pages/owner.html';
  } else if (role === 'delivery_partner' || role === 'delivery') {
    location.href = '../pages/delivery.html';
  } else if (role === 'customer') {
    location.href = '../index.html';
  } else {
    alert('Invalid account role. Please contact support.');
  }
}

function initLogin() {
  const form = $('#loginForm');
  const btn = $('#loginBtn');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#loginEmail');
    const password = $('#loginPassword');
    const okEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.value.trim());
    const errEmail = email.closest('.field')?.querySelector('.field-error');
    const errPw = password.closest('.field')?.querySelector('.field-error');
    if (errEmail) errEmail.textContent = okEmail ? '' : 'Enter a valid email address.';
    if (errPw) errPw.textContent = password.value ? '' : 'Enter your password.';
    if (!okEmail || !password.value) return;

    btn.disabled = true;
    btn.textContent = 'Logging in…';
    try {
      const res = await api.post('/auth/login', {
        email: email.value.trim(),
        password: password.value
      });
      const payload = res?.data ?? res;
      storeAuthSession(payload);
      redirectByRole(payload.user.role);
    } catch (err) {
      alert(err.message || 'Login failed');
      btn.disabled = false;
      btn.textContent = 'Log in';
    }
  });
}

function initSignup() {
  const form = $('#signupForm');
  const btn = $('#signupBtn');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#signupName').value.trim();
    const email = $('#signupEmail').value.trim();
    const phone = $('#signupPhone').value.trim();
    const password = $('#signupPassword').value;
    const roleSelect = $('#signupRole');
const restaurantField = $('#restaurantNameField');
const restaurantInput = $('#signupRestaurantName');

const role = roleSelect.value;

function updateRestaurantField() {
    const isOwner = roleSelect.value === 'restaurant_owner';

    restaurantField.hidden = !isOwner;
    restaurantInput.required = isOwner;

    if (!isOwner) {
        restaurantInput.value = '';
    }
}

roleSelect.addEventListener('change', updateRestaurantField);
updateRestaurantField();

const restaurantName = restaurantInput.value.trim();

if (role === 'restaurant_owner' && restaurantName.length < 2) {
    return alert('Please enter your restaurant name.');
}

    if (name.length < 2) return alert('Please enter your full name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return alert('Enter a valid email.');
    if (!/^\d{10}$/.test(phone.replace(/\D/g, '').slice(-10))) return alert('Enter a valid 10-digit mobile number.');
    if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
      return alert('Password min 8 characters with letter + number.');
    }
    if ($('#terms') && !$('#terms').checked) return alert('Please accept the Terms.');

    btn.disabled = true;
    btn.textContent = 'Creating account…';
    try {
      const res = await api.post('/auth/signup', {
    name,
    email,
    phone,
    password,
    role,
    restaurant_name: role === 'restaurant_owner'
        ? restaurantName
        : null
});

      const payload = res?.data ?? res;
      storeAuthSession(payload);
      redirectByRole(payload.user.role);
    } catch (err) {
      alert(err.message || 'Signup failed');
      btn.disabled = false;
      btn.textContent = 'Create account';
    }
  });
}

// Auto-run when the page loads
document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('loginForm')) initLogin();
  if (document.getElementById('signupForm')) initSignup();
});