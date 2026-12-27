
'use strict';

/*
 * Twiggy Genie checkout
 * Original checkout flow retained.
 * Cart, addresses, prices and order creation use the FastAPI backend.
 */

const $ = (id) => document.getElementById(id);

const state = {
  step: 1,
  restaurantId: null,
  cart: { restaurantId: null, items: {} },
  menuItems: [],
  restaurant: null,
  addresses: [],
  selectedAddress: null,
  preview: null,
  payment: 'cod',
  cutlery: false,
  loading: false,
  order: null,
  delivery: 'standard',
  tip: 0,
  carts: [],
  selectedCartId: null,
  deliveryLatitude: null,
  deliveryLongitude: null,
  deliveryLocationConfirmed: false,
};

const money = (value) =>
  '₹' + Number(value || 0).toFixed(2);

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}


function readCart() {
  return { restaurantId: null, items: {} };
}

function saveCart() {
  // Cart contents are stored in the backend database.
  // Do not save cart items in localStorage.
}

function cartLines() {
  return (state.carts || []).flatMap(cart =>
    (cart.items || []).map(line => ({
      id: Number(line.menu_item_id),
      quantity: Number(line.quantity),
      cartId: Number(cart.id),
      restaurantId: Number(cart.restaurant_id),
      restaurantName: cart.restaurant_name || `Restaurant #${cart.restaurant_id}`,
      item: line.menu_item || {}
    }))
  ).filter(line => line.id > 0 && line.quantity > 0);
}

async function loadDatabaseCart() {
  const response = await api.get('/cart');
  const data = unwrap(response);

  state.carts = Array.isArray(data.carts) ? data.carts : [];

  const lines = cartLines();

  state.menuItems = lines.map(line => ({
    ...line.item,
    id: line.id,
    restaurant_id: line.restaurantId
  }));

  state.cart = {
    restaurantId: null,
    items: Object.fromEntries(
      lines.map(line => [String(line.id), line.quantity])
    )
  };

  state.restaurantId = state.carts.find(
    cart => (cart.items || []).length > 0
  )?.restaurant_id || null;

  state.selectedCartId = null;
  state.restaurant = null;

  return data;
}

function unwrap(response) {
  return response?.data ?? response ?? {};
}

function flattenMenu(menu) {
  if (!Array.isArray(menu)) return [];

  return menu.flatMap(entry => {
    if (Array.isArray(entry.items)) return entry.items;
    if (Array.isArray(entry.menu_items)) return entry.menu_items;
    return [entry];
  });
}

function getMenuItem(id) {
  return state.menuItems.find(item => Number(item.id) === Number(id));
}

function getAddressText() {
  if (state.selectedAddress) {
    return [
      state.selectedAddress.recipient_name,
      state.selectedAddress.phone,
      state.selectedAddress.address_text
    ].filter(Boolean).join(', ');
  }

  return [
    $('name')?.value.trim(),
    $('phone')?.value.trim(),
    $('house')?.value.trim(),
    $('area')?.value.trim(),
    $('city')?.value.trim(),
    $('pin')?.value.trim()
  ].filter(Boolean).join(', ');
}

let deliveryMap = null;
let deliveryMarker = null;

function updateDeliveryCoordinates(lat, lng) {
  state.deliveryLatitude = Number(lat);
  state.deliveryLongitude = Number(lng);
  state.deliveryLocationConfirmed = false;

  const saveButton = $('saveDeliveryLocation');

  if (saveButton) {
    saveButton.style.display = 'block';
    saveButton.disabled = false;
    saveButton.textContent = 'Save Delivery Location';
  }

  setText(
    'mapLocationStatus',
    `Selected location: ${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}. Please save it.`
  );
}
function saveDeliveryLocation() {
  if (
    state.deliveryLatitude === null ||
    state.deliveryLongitude === null
  ) {
    setText('mapLocationStatus', 'Please select a location on the map first.');
    return;
  }

  state.deliveryLocationConfirmed = true;

  const button = $('saveDeliveryLocation');

  if (button) {
    button.textContent = '✓ Location Saved';
    button.disabled = true;
  }

  setText(
    'mapLocationStatus',
    'Delivery location saved for this order.'
  );
}

function openDeliveryMap() {
  const status = $('mapLocationStatus');
  const mapElement = $('deliveryMap');

  if (!navigator.geolocation) {
    setText('mapLocationStatus', 'GPS location is not supported by this browser.');
    return;
  }

  setText('mapLocationStatus', 'Getting your current GPS location...');

  navigator.geolocation.getCurrentPosition(
    position => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;

      mapElement.style.display = 'block';

      if (!deliveryMap) {
        deliveryMap = L.map('deliveryMap').setView([lat, lng], 17);

        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap contributors'
        }).addTo(deliveryMap);

        deliveryMarker = L.marker([lat, lng], {
          draggable: true
        }).addTo(deliveryMap);

        deliveryMarker.bindPopup('Your delivery location').openPopup();

        deliveryMarker.on('dragend', () => {
          const point = deliveryMarker.getLatLng();
          updateDeliveryCoordinates(point.lat, point.lng);
        });

        deliveryMap.on('click', event => {
          deliveryMarker.setLatLng(event.latlng);
          updateDeliveryCoordinates(event.latlng.lat, event.latlng.lng);
        });
      } else {
        deliveryMap.setView([lat, lng], 17);
        deliveryMarker.setLatLng([lat, lng]);
      }

      updateDeliveryCoordinates(lat, lng);

      setTimeout(() => deliveryMap.invalidateSize(), 200);
    },
    error => {
      const messages = {
        1: 'Location permission denied. Please allow location access in your browser.',
        2: 'Your current location could not be determined.',
        3: 'GPS request timed out. Please try again.'
      };

      setText(
        'mapLocationStatus',
        messages[error.code] || 'Unable to get your GPS location.'
      );
    },
    {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 0
    }
  );
}
/* -------------------- Load actual backend data -------------------- */

async function loadCheckoutData() {
  if (typeof CONFIG === 'undefined' || CONFIG.MOCK_MODE) {
    showCheckoutError(
      'Real checkout requires CONFIG.MOCK_MODE = false.'
    );
    return;
  }

  try {
    await loadDatabaseCart();

    renderCartItems();

    if (!cartLines().length) {
      showCheckoutError(
        'Your cart is empty. Add items before checkout.'
      );
      return;
    }

    try {
      await loadAddresses();
    } catch (error) {
      console.warn('Saved addresses could not be loaded:', error);
    }

    await refreshBill();

  } catch (error) {
    console.error('Checkout loading failed:', error);
    showCheckoutError(error.message || 'Unable to load checkout.');
  }
}


/* -------------------- Cart rendering -------------------- */

function getCartItemsHost() {
  let host =
    $('checkoutCartItems') ||
    $('cartItemsList') ||
    $('cartItemsContainer');

  if (host) return host;

  const panel = $('cartPage')?.querySelector('.panel');

  if (!panel) {
    throw new Error(
      'Could not find the original cart panel in checkout.html.'
    );
  }

  host = document.createElement('div');
  host.id = 'checkoutCartItems';
  panel.appendChild(host);

  return host;
}


function renderCartItems() {
  const hosts = [
    $('cartPageCartItems'),
    $('checkoutCartItems')
  ].filter(Boolean);

  hosts.forEach(host => host.replaceChildren());

  const lines = cartLines();

  if (!lines.length) {
    hosts.forEach(host => {
      const message = document.createElement('p');
      message.className = 'muted';
      message.textContent = 'Your cart is empty. Add items to continue.';
      host.appendChild(message);
    });

    ['cartQty', 'qty'].forEach(id => setText(id, '0'));

    [
      'cartPrice', 'itemPrice', 'cartSubtotal',
      'bagItems', 'bagDelivery', 'bagTax', 'bagDiscount',
      'bagTotal', 'paymentTotal', 'reviewItems',
      'finalItems', 'finalDiscount', 'finalDelivery',
      'finalTax', 'finalTip', 'finalTotal', 'placeAmount',
      'successTotal'
    ].forEach(id => setText(id, money(0)));

    return;
  }

  const totalQuantity = lines.reduce(
    (sum, line) => sum + line.quantity,
    0
  );

  const subtotal = lines.reduce(
    (sum, line) =>
      sum + Number(line.item?.price || 0) * line.quantity,
    0
  );

  hosts.forEach(host => {
    let currentRestaurant = null;
    let restaurantGroup = null;

    lines.forEach(line => {
      const item = line.item || {};
      const price = Number(item.price || 0);
      const quantity = line.quantity;
      const lineTotal = price * quantity;

      if (currentRestaurant !== line.restaurantId) {
        currentRestaurant = line.restaurantId;

        restaurantGroup = document.createElement('section');
        restaurantGroup.className = 'panel';

        const restaurantHeading = document.createElement('h3');
        restaurantHeading.textContent = line.restaurantName;

        restaurantGroup.appendChild(restaurantHeading);
        host.appendChild(restaurantGroup);
      }

      const row = document.createElement('article');
      row.className = 'panel item';

      const details = document.createElement('div');

      const heading = document.createElement('h3');
      heading.textContent = item.name || `Item #${line.id}`;

      const description = document.createElement('p');
      description.className = 'muted';
      description.textContent = item.description || '';

      const controls = document.createElement('div');
      controls.className = 'qty';

      const minus = document.createElement('button');
      minus.type = 'button';
      minus.textContent = '-';
      minus.addEventListener('click', () => {
        changeItemQty(line.id, -1);
      });

      const count = document.createElement('span');
      count.textContent = String(quantity);

      const plus = document.createElement('button');
      plus.type = 'button';
      plus.textContent = '+';
      plus.addEventListener('click', () => {
        changeItemQty(line.id, 1);
      });

      controls.append(minus, count, plus);
      details.append(heading, description, controls);

      const amount = document.createElement('b');
      amount.textContent = money(lineTotal);

      row.append(details, amount);
      restaurantGroup.appendChild(row);
    });
  });

  setText('cartQty', totalQuantity);
  setText('qty', totalQuantity);
  setText('cartPrice', money(subtotal));
  setText('itemPrice', money(subtotal));
  setText('cartSubtotal', money(subtotal));
}


async function changeItemQty(itemId, change) {
  const line = cartLines().find(
    item => Number(item.id) === Number(itemId)
  );

  if (!line) return;

  const next = line.quantity + change;

  if (next > 50) return;

  try {
    if (next <= 0) {
      await api.delete('/cart/items/' + encodeURIComponent(itemId));
    } else {
      await api.patch(
        '/cart/items/' + encodeURIComponent(itemId),
        { quantity: next }
      );
    }

    await loadDatabaseCart();

    renderCartItems();
    await refreshBill();

  } catch (error) {
    console.error('Cart update failed:', error);
    showCheckoutError(error.message || 'Could not update your cart.');
  }
}

/* -------------------- Backend addresses -------------------- */

async function loadAddresses() {
  const response = await api.get('/addresses');
  const data = unwrap(response);

  state.addresses = data.addresses || [];
  renderSavedAddresses();

  const defaultAddress =
    state.addresses.find(address => address.is_default) ||
    state.addresses[0];

  if (defaultAddress) {
    selectSavedAddress(defaultAddress.id);
  }
}

function renderSavedAddresses() {
  const deliveryPanel =
    $('step2') || $('deliveryDetails') || $('checkoutPage');

  if (!deliveryPanel) return;

  let select = $('savedAddressSelect');

  if (!select) {
    select = document.createElement('select');
    select.id = 'savedAddressSelect';
    select.className = 'field';

    const label = document.createElement('label');
    label.textContent = 'Choose a saved address';
    label.htmlFor = 'savedAddressSelect';

    const firstField = $('name')?.closest('.field') ||
      $('name')?.parentElement;

    if (firstField?.parentElement) {
      firstField.parentElement.insertBefore(label, firstField);
      firstField.parentElement.insertBefore(select, firstField);
    } else {
      deliveryPanel.prepend(label, select);
    }
  }

  select.replaceChildren();

  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = 'Enter a new address';
  select.appendChild(blank);

  for (const address of state.addresses) {
    const option = document.createElement('option');
    option.value = String(address.id);
    option.textContent =
      `${address.label || 'Address'} — ${address.address_text}`;
    select.appendChild(option);
  }

  select.addEventListener('change', () => {
    if (!select.value) {
      state.selectedAddress = null;
      return;
    }

    selectSavedAddress(Number(select.value));
  });
}

function selectSavedAddress(addressId) {
  const address = state.addresses.find(
    item => Number(item.id) === Number(addressId)
  );

  if (!address) return;

  state.selectedAddress = address;

  if ($('name')) $('name').value = address.recipient_name || '';
  if ($('phone')) $('phone').value = address.phone || '';
  if ($('house')) $('house').value = address.address_text || '';

  const select = $('savedAddressSelect');
  if (select) select.value = String(address.id);
}

/* -------------------- Backend price preview -------------------- */
function orderPayload() {
  return {
    delivery_address: getAddressText(),
    payment_method: state.payment
  };
}

async function refreshBill() {
  const carts = (state.carts || []).filter(
    cart => (cart.items || []).length > 0
  );

  if (!carts.length) {
    state.preview = null;
    renderBill({});
    return;
  }

  try {
    const bills = await Promise.all(
      carts.map(async cart => {
        const response = await api.post('/orders/preview', {
          restaurant_id: Number(cart.restaurant_id),
          items: (cart.items || []).map(line => ({
            menu_item_id: Number(line.menu_item_id),
            quantity: Number(line.quantity)
          })),
          delivery_address: getAddressText() || 'Address pending',
          payment_method: state.payment
        });

        return unwrap(response);
      })
    );

    const combined = bills.reduce((total, bill) => {
      total.subtotal += Number(bill.subtotal || 0);
      total.gst += Number(bill.gst || 0);
      total.delivery_fee += Number(bill.delivery_fee || 0);
      total.platform_fee += Number(bill.platform_fee || 0);
      total.total += Number(bill.total || 0);
      return total;
    }, {
      subtotal: 0,
      gst: 0,
      delivery_fee: 0,
      platform_fee: 0,
      total: 0
    });

    state.preview = combined;
    renderBill(combined);

  } catch (error) {
    state.preview = null;
    showCheckoutError(
      error.message || 'Could not calculate your combined order total.'
    );
  }
}

function renderBill(bill) {
  const subtotal = Number(bill.subtotal || 0);
  const delivery = Number(bill.delivery_fee || 0);
  const gst = Number(bill.gst || 0);
  const platform = Number(bill.platform_fee || 0);
  const total = Number(bill.total || 0);

  // The backend currently supports GST and platform fee.
  // Show both under the original "Taxes & charges" line.
  const charges = gst + platform;

  setText('cartPrice', money(subtotal));
  setText('itemPrice', money(subtotal));
  setText('cartSubtotal', money(subtotal));
  setText('bagItems', money(subtotal));
  setText('bagDelivery', money(delivery));
  setText('bagTax', money(charges));
  setText('bagDiscount', money(0));
  setText('bagTotal', money(total));

  setText('paymentTotal', money(total));
  setText('reviewItems', money(subtotal));
  setText('finalItems', money(subtotal));
  setText('finalDiscount', money(0));
  setText('finalDelivery', money(delivery));
  setText('finalTax', money(charges));
  setText('finalTip', money(0));
  setText('finalTotal', money(total));
  setText('placeAmount', money(total));
  setText('successTotal', money(total));
}

/* -------------------- Original checkout steps -------------------- */

function showStep(number) {
  state.step = number;

  document.querySelectorAll('.step').forEach(element => {
    element.classList.remove('active');
  });

  const target = $(number === 4 ? 'success' : 'step' + number);
  if (target) target.classList.add('active');

  const titles = {
    1: 'Your Bag',
    2: 'Delivery Details',
    3: 'Payment & Review',
    4: 'Order Confirmed'
  };

  setText('checkoutTitle', titles[number] || 'Checkout');
  setText(
    'stepLabel',
    number === 4 ? 'Completed' : `Step ${number} of 3`
  );

  for (let i = 1; i <= 3; i++) {
    $('bar' + i)?.classList.toggle('on', i <= number);
  }

  if (number === 3) updateReview();

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function openCheckout() {
  $('cartPage')?.classList.add('hidden');
  $('checkoutPage')?.classList.remove('hidden');

  showStep(1);

  await loadCheckoutData();
}

function goBack() {
  if (state.step === 3) showStep(2);
  else if (state.step === 2) showStep(1);
  else if (state.step === 1) {
    $('checkoutPage')?.classList.add('hidden');
    $('cartPage')?.classList.remove('hidden');
    state.step = 0;
  }
}

function validateDelivery() {
  const fields = [
    ['name', 'Enter your full name.'],
    ['phone', 'Enter a valid 10-digit Indian mobile number.']
  ];

  for (const [id, message] of fields) {
    const value = $(id)?.value.trim() || '';

    if (!value) {
      setText('deliveryError', message);
      $(id)?.focus();
      return false;
    }
  }

  if (!/^[6-9]\d{9}$/.test($('phone').value.trim())) {
    setText('deliveryError', 'Enter a valid 10-digit Indian mobile number.');
    $('phone').focus();
    return false;
  }

  if (state.selectedAddress) {
    if (!state.selectedAddress.address_text ||
        state.selectedAddress.address_text.length < 10) {
      setText('deliveryError', 'Please select a valid saved address.');
      return false;
    }
  } else {
    const required = [
      ['house', 'Enter your house, flat or building.'],
      ['area', 'Enter your street or area.'],
      ['city', 'Enter your city.'],
      ['pin', 'Enter a valid 6-digit PIN code.']
    ];

    for (const [id, message] of required) {
      const value = $(id)?.value.trim() || '';

      if (!value) {
        setText('deliveryError', message);
        $(id)?.focus();
        return false;
      }
    }

    if (!/^\d{6}$/.test($('pin').value.trim())) {
      setText('deliveryError', 'Enter a valid 6-digit PIN code.');
      $('pin').focus();
      return false;
    }
  }

  setText('deliveryError', '');
  state.preview = null;
  showStep(3);
  refreshBill();
  return true;
}

function updateReview() {
  setText(
  'reviewDelivery',
  state.delivery === 'express'
    ? 'Express selected (standard backend charges apply)'
    : 'Standard delivery'
);

  const lines = cartLines().map(line => {
    const item = getMenuItem(line.id);
    return item ? `${item.name} × ${line.quantity}` : '';
  }).filter(Boolean);

  setText('reviewItem', lines.join(', '));
  setText('reviewDelivery', 'Standard delivery');
  setText('reviewEta', 'Shown when delivery tracking is available');
}

/* -------------------- Payment selection -------------------- */

function configurePayments() {
  document.querySelectorAll('[data-payment]').forEach(button => {
    button.disabled = false;

    button.addEventListener('click', event => {
      event.preventDefault();
      choosePayment(button.dataset.payment);
    });
  });

  state.payment = 'cod';

  document.querySelectorAll('[data-payment]').forEach(button => {
    button.classList.toggle(
      'selected',
      button.dataset.payment.toLowerCase() === 'cod'
    );
  });
}

function chooseDelivery(type) {
  state.delivery = type;

  document.querySelectorAll('[data-delivery]').forEach(button => {
    button.classList.toggle(
      'selected',
      button.dataset.delivery === type
    );
  });

  if (type === 'express') {
    setText(
      'deliveryError',
      'Express selection is saved, but express pricing is not yet supported by the backend. Standard delivery charges will apply.'
    );
  } else {
    setText('deliveryError', '');
  }

  updateReview();
}

function chooseTip(amount) {
  state.tip = Number(amount) || 0;

  document.querySelectorAll('[data-tip]').forEach(button => {
    button.classList.toggle(
      'selected',
      Number(button.dataset.tip) === state.tip
    );
  });

  setText(
    'couponMsg',
    state.tip > 0
      ? 'Tip selected. It will not be charged until backend tip support is added.'
      : ''
  );
}

function choosePayment(method) {
  method = String(method).toLowerCase();

  if (method !== 'cod') {
    setText(
      'paymentError',
      'Online payment is not configured yet. Please choose Cash on Delivery.'
    );
    return;
  }

  state.payment = 'cod';
  setText('paymentError', '');

  document.querySelectorAll('[data-payment]').forEach(button => {
    button.classList.toggle(
      'selected',
      button.dataset.payment.toLowerCase() === 'cod'
    );
  });
}

function applyCoupon() {
  const code = $('coupon')?.value.trim();

  setText(
    'couponMsg',
    code
      ? 'Coupon validation is not yet connected to the backend. No discount has been applied.'
      : 'Please enter a coupon code.'
  );
}


/* -------------------- Place actual backend order -------------------- */
async function placeOrder() {
  if (state.loading) return;

  if (!cartLines().length) {
    setText('paymentError', 'Your cart is empty.');
    return;
  }

  if (state.payment !== 'cod') {
    setText('paymentError', 'Only Cash on Delivery is currently available.');
    return;
  }

  const address = getAddressText();

  // Map is optional. Use coordinates only if the customer saved the pin.
  if (!state.deliveryLocationConfirmed) {
    state.deliveryLatitude = null;
    state.deliveryLongitude = null;
  }

  if (!address || address.length < 5) {
    setText('paymentError', 'Please enter a valid delivery address.');
    showStep(2);
    return;
  }

  state.loading = true;

  const button = $('placeOrder');

  if (button) {
    button.disabled = true;
    button.textContent = 'Placing orders...';
  }

  try {
    // Backend creates one order per restaurant in one transaction.
    const response = await api.post(
      '/orders/multi-checkout',
      {
        delivery_address: address,
        payment_method: 'cod',
        delivery_latitude: state.deliveryLatitude,
        delivery_longitude: state.deliveryLongitude
      }
    );

    const result = unwrap(response);
    const orders = Array.isArray(result.orders) ? result.orders : [];
    const orderIds = Array.isArray(result.order_ids)
      ? result.order_ids
      : orders.map(order => order.id);

    if (!orders.length || !orderIds.length) {
      throw new Error('The backend did not return the created orders.');
    }

    state.order = orders[0];

    setText(
      'orderId',
      orderIds.map(id => '#' + id).join(', ')
    );

    setText('successPayment', 'Cash on Delivery');

    const combinedTotal = Number(
      result.total ??
      orders.reduce((sum, order) => sum + Number(order.total || 0), 0)
    );

    setText('successTotal', money(combinedTotal));

    const statusElement =
      $('success')?.querySelector('.panel .row:last-child b');

    if (statusElement) {
      statusElement.textContent = 'Orders placed';
    }

    // Backend has confirmed all orders and cleared the database carts.
    state.carts = [];
    state.cart = { restaurantId: null, items: {} };
    state.restaurantId = null;
    state.menuItems = [];
    state.preview = null;

    renderCartItems();
    showStep(4);

  } catch (error) {
    console.error('Multi-restaurant checkout failed:', error);

    setText(
      'paymentError',
      error.message || 'Orders could not be placed. Please try again.'
    );

  } finally {
    state.loading = false;

    if (button) {
      button.disabled = false;
      button.innerHTML = 'Place Order · <span id="placeAmount"></span>';

      if (state.preview) {
        setText('placeAmount', money(state.preview.total));
      }
    }
  }
}
/* -------------------- Other original interactions -------------------- */

function goToMenu() {
  const restaurantId = state.restaurantId || state.cart.restaurantId;

  if (restaurantId) {
    window.location.href =
      'restaurant-details.html?id=' + encodeURIComponent(restaurantId);
  } else {
    window.location.href = 'restaurants.html';
  }
}

function bind(id, event, callback) {
  $(id)?.addEventListener(event, callback);
}

function bindCheckoutEvents() {
  bind('checkoutButton', 'click', openCheckout);
  bind('backButton', 'click', goBack);
  bind('chooseOnMap', 'click', openDeliveryMap);
  bind('saveDeliveryLocation', 'click', saveDeliveryLocation);



  bind('addItems', 'click', goToMenu);

  bind('cookingToggle', 'click', () => {
    $('cookingBox')?.classList.toggle('hidden');
  });

  bind('cutlery', 'click', () => {
    state.cutlery = !state.cutlery;
    $('cutlery')?.classList.toggle('selected', state.cutlery);
    setText(
      'cutlery',
      state.cutlery ? '✓ Cutlery needed' : '□ Cutlery needed'
    );
  });


    // Original delivery options
  document.querySelectorAll('[data-delivery]').forEach(button => {
    button.addEventListener('click', event => {
      event.preventDefault();
      chooseDelivery(button.dataset.delivery);
    });
  });

  // Original tip options
  document.querySelectorAll('[data-tip]').forEach(button => {
    button.addEventListener('click', event => {
      event.preventDefault();
      chooseTip(button.dataset.tip);
    });
  });

  // Coupon button
  bind('applyCoupon', 'click', event => {
    event.preventDefault();
    applyCoupon();
  });

  bind('toDelivery', 'click', () => showStep(2));
  bind('toPayment', 'click', validateDelivery);
  bind('editAddress', 'click', () => showStep(2));
  bind('placeOrder', 'click', placeOrder);

  bind('backToCart', 'click', () => {
    $('checkoutPage')?.classList.add('hidden');
    $('cartPage')?.classList.remove('hidden');
    state.step = 0;
  });

  // Editing address fields means the user is entering a new address.
  ['name', 'phone', 'house', 'area', 'city', 'pin'].forEach(id => {
    bind(id, 'input', () => {
      state.selectedAddress = null;

      if ($('savedAddressSelect')) {
        $('savedAddressSelect').value = '';
      }
    });
  });
}

function showCheckoutError(message) {
  setText('deliveryError', message);
  setText('paymentError', message);

  let error = $('checkoutLoadError');

  if (!error && $('cartPage')) {
    error = document.createElement('p');
    error.id = 'checkoutLoadError';
    error.className = 'error';
    $('cartPage').prepend(error);
  }

  if (error) error.textContent = message;
}

/* -------------------- Initialize -------------------- */

document.addEventListener('DOMContentLoaded', async () => {
  bindCheckoutEvents();
  configurePayments();

  await loadCheckoutData();
});
