
/* ==========================================================
   TWIGGY GENIE DELIVERY PARTNER APP
   Vanilla JavaScript ES Modules
   ========================================================== */

/* ---------------- CONFIGURATION ---------------- */
console.log("TWIGGY RIDER JS FILE LOADED");
const DEMO_MODE = false;

const API_MODE = "rest"; // Connected to FastAPI backend

const REST_API_URL =
  (typeof window !== "undefined" && window.CONFIG && window.CONFIG.API_BASE_URL)
    ? window.CONFIG.API_BASE_URL
    : "http://127.0.0.1:8000/api";

const TOKEN_KEY =
  (typeof window !== "undefined" && window.CONFIG && window.CONFIG.TOKEN_KEY)
    ? window.CONFIG.TOKEN_KEY
    : "fh_token";

const supabase = window.supabaseClient || null;

const money = value =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR"
  }).format(Number(value || 0));

const $ = selector => document.querySelector(selector);

const today = new Date().toISOString().slice(0, 10);

const formatDate = date =>
  new Date(date).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short"
  });

const escapeHTML = value =>
  String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);

/* ---------------- LIVE BACKEND DATA (NO DEMO DATA) ---------------- */

/* ---------------- APPLICATION STATE ---------------- */

const state = {
  rider: null,
  online: false,
  gpsActive: false,
  currentLocation: null,
  activeOrder: null,
  availableOrders: [],
  completedOrders: [],
  selectedTab: "available",
  selectedPayment: null,
  earningToday: 0,
  countdowns: {},
  locationWatchId: null,
  lastLocationUpdate: 0,
  lastBroadcastLocation: null,
  demoGpsTimer: null,
  realtimeChannel: null,
  toastTimer: null,
  soundContext: null,
  additionalOrders: [],
  incomingOffers: [],
  currentOffer: null,
  offerChannel: null
};

/* ==========================================================
   DELIVERY API ADAPTER
   All backend/database communication belongs here.
   ========================================================== */

const DeliveryAPI = {

  
async getSession() {
  if (DEMO_MODE) {
    return {
      user: { id: demoRider.id },
      profile: demoRider
    };
  }

  if (API_MODE === "rest") {
    const response = await this.request("/auth/me");

    // FastAPI returns { user: {...} }
    const user = response?.user || response?.data?.user || response;

    if (!user || !user.id || !user.role) {
      throw new Error("Invalid login session. Please log in again.");
    }

    return {
      user,
      profile: user
    };
  }

  if (!supabase) {
    throw new Error("Supabase client is not configured.");
  }

  const { data: { user }, error } = await supabase.auth.getUser();

  if (error || !user) {
    throw new Error("Please log in.");
  }

  const { data: profile, error: profileError } =
    await supabase.from("profiles")
      .select("*")
      .eq("id", user.id)
      .single();

  if (profileError) throw profileError;

  return { user, profile };
},


  async updateDuty(isOnline) {
    if (DEMO_MODE) {
      demoRider.is_online = isOnline;
      return { is_online: isOnline };
    }

    if (API_MODE === "rest") {
      return this.request("/rider/duty", {
        method: "PATCH",
        body: JSON.stringify({ is_online: isOnline })
      });
    }

    const { error } = await supabase
      .from("profiles")
      .update({ is_online: isOnline })
      .eq("id", state.rider.id);

    if (error) throw error;
    return { is_online: isOnline };
  },

  async getAvailableOrders() {
    if (DEMO_MODE) {
      return demoOrders.filter(order => order.status === "ready");
    }

    if (API_MODE === "rest") {
      return this.request("/delivery/orders/available");
    }

    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .eq("status", "ready")
      .is("driver_id", null)
      .order("created_at", { ascending: true });

    if (error) throw error;
    return data || [];
  },

  async acceptOrder(orderId) {
    if (DEMO_MODE) {
      const order = demoOrders.find(item => item.id === orderId);

      if (!order || order.status !== "ready") {
        throw new Error("This order is no longer available.");
      }

      order.status = "assigned";
      order.driver_id = state.rider.id;
      return order;
    }

    if (API_MODE === "rest") {
      return this.request(`/delivery/orders/${encodeURIComponent(orderId)}/accept`, {
        method: "POST"
      });
    }

    /*
      IMPORTANT:
      Use a PostgreSQL RPC function for atomic assignment.
      A simple select-then-update is vulnerable to race conditions.

      Suggested RPC:
      accept_delivery_order(p_order_id uuid)

      The function should:
      1. Verify auth.uid() is a delivery partner.
      2. Verify profile is_online = true.
      3. Lock the order using SELECT ... FOR UPDATE.
      4. Verify status = 'ready' and driver_id IS NULL.
      5. Assign driver_id and set status = 'assigned'.
      6. Return the updated order.
    */

    const { data, error } = await supabase.rpc(
      "accept_delivery_order",
      { p_order_id: orderId }
    );

    if (error) throw error;
    if (!data) throw new Error("Order is no longer available.");

    return data;
  },

  async updateOrderStatus(orderId, status, extra = {}) {
    if (DEMO_MODE) {
      const order = state.activeOrder;
      if (!order || order.id !== orderId) {
        throw new Error("Active order not found.");
      }

      order.status = status;
      Object.assign(order, extra);
      return order;
    }

    if (API_MODE === "rest") {
      return this.request(`/delivery/orders/${encodeURIComponent(orderId)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status, ...extra })
      });
    }

    /*
      For production, replace this direct update with a secured
      PostgreSQL RPC that validates allowed state transitions.
      Never allow the client to mark arbitrary orders delivered.
    */

    const { data, error } = await supabase
      .from("orders")
      .update({ status, ...extra })
      .eq("id", orderId)
      .eq("driver_id", state.rider.id)
      .select()
      .single();

    if (error) throw error;
    return data;
  },

  async updateDriverLocation(payload) {
    if (DEMO_MODE) return true;

    if (API_MODE === "rest") {
      return this.request("/delivery/location", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    }

    /*
      Example:
      await supabase.from("driver_locations").upsert(payload);

      Ensure customers can read only the location for their own
      active order. Avoid public access to rider coordinates.
    */

    const { error } = await supabase
      .from("driver_locations")
      .upsert(payload, { onConflict: "driver_id" });

    if (error) throw error;
    return true;
  },

  async getCompletedOrders() {
    if (DEMO_MODE) return state.completedOrders;

    if (API_MODE === "rest") {
      return this.request("/delivery/orders/completed");
    }

    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .eq("driver_id", state.rider.id)
      .eq("status", "delivered")
      .gte("delivered_at", `${today}T00:00:00`);

    if (error) throw error;
    return data || [];
  },

  subscribeToOrders(callback) {
    if (DEMO_MODE) {
      return null;
    }

    if (API_MODE === "rest") {
      const token = localStorage.getItem(TOKEN_KEY) || "";
      const wsBase = REST_API_URL.replace(/^http/, "ws");
      const wsUrl = `${wsBase}/delivery/ws?token=${encodeURIComponent(token)}`;
      try {
        const ws = new WebSocket(wsUrl);
        ws.onmessage = event => {
          try {
            const msg = JSON.parse(event.data);
            if (msg && (msg.type === "order_ready" || msg.type === "new_order" || msg.order)) {
              callback(msg.order || msg);
            }
          } catch (_) {}
        };
        ws.onclose = () => {
          if (state.online && state.realtimeChannel === ws) {
            state.realtimeChannel = null;
          }
        };
        state.realtimeChannel = ws;
        return ws;
      } catch (_) {
        return null;
      }
    }

    /*
      Supabase Realtime:
      Subscribe to orders with status = ready.
      Realtime payload filters may require server-side configuration.
      Always re-fetch and validate the order before accepting it.
    */

    const channel = supabase
      .channel("delivery-ready-orders")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          filter: "status=eq.ready"
        },
        async payload => {
          if (payload.eventType === "INSERT" ||
              payload.new?.status === "ready") {
            callback(payload.new);
          }
        }
      )
      .subscribe();

    state.realtimeChannel = channel;
    return channel;
  },

  async unsubscribe() {
    if (state.realtimeChannel) {
      if (typeof state.realtimeChannel.close === "function") {
        state.realtimeChannel.close();
      } else if (supabase) {
        await supabase.removeChannel(state.realtimeChannel);
      }
      state.realtimeChannel = null;
    }
  },

  async request(path, options = {}) {
    const token = localStorage.getItem(TOKEN_KEY);
    const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};
    const response = await fetch(`${REST_API_URL}${path}`, {
      ...options,
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
        ...options.headers
      }
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(result.detail || result.message || "API request failed");
    }

    return result;
  }
};


// =========================================
// MULTI-ORDER OFFER MANAGEMENT
// =========================================

const MAX_ACTIVE_ORDERS = 3;

// Distance between two GPS coordinates, in kilometres.
function offerDistance(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = value => value * Math.PI / 180;

  const dLat = toRad(Number(lat2) - Number(lat1));
  const dLon = toRad(Number(lon2) - Number(lon1));

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(Number(lat1))) *
    Math.cos(toRad(Number(lat2))) *
    Math.sin(dLon / 2) ** 2;

  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getActiveOrderCount() {
  const firstOrder = state.activeOrder &&
    !["delivered", "cancelled"].includes(state.activeOrder.status)
    ? 1 : 0;

  const additionalCount = (state.additionalOrders || []).filter(order =>
    !["delivered", "cancelled"].includes(order.status)
  ).length;

  return firstOrder + additionalCount;
}

function getAllActiveOrders() {
  return [
    ...(state.activeOrder ? [state.activeOrder] : []),
    ...(state.additionalOrders || [])
  ].filter(order =>
    !["delivered", "cancelled"].includes(order.status)
  );
}

// Determines whether a new order is reasonably close
// to the rider's existing route.
function isSuitableOffer(order) {
  if (getActiveOrderCount() >= MAX_ACTIVE_ORDERS) {
    return false;
  }

  const activeOrders = getAllActiveOrders();

  if (!activeOrders.length) {
    return true;
  }

  const existing = activeOrders[0];

  // Same restaurant is the preferred batch.
  if (
    existing.restaurant_id &&
    order.restaurant_id &&
    String(existing.restaurant_id) === String(order.restaurant_id)
  ) {
    return true;
  }

  // For other restaurants, compare the new pickup with
  // the current delivery destination.
  const currentDropLat = Number(existing.delivery_lat);
  const currentDropLng = Number(existing.delivery_lng);
  const newPickupLat = Number(order.restaurant_lat);
  const newPickupLng = Number(order.restaurant_lng);

  if (
    !Number.isFinite(currentDropLat) ||
    !Number.isFinite(currentDropLng) ||
    !Number.isFinite(newPickupLat) ||
    !Number.isFinite(newPickupLng)
  ) {
    return false;
  }

  const detour = offerDistance(
    currentDropLat,
    currentDropLng,
    newPickupLat,
    newPickupLng
  );

  return detour <= 2;
}

function showNextOffer() {
  if (state.currentOffer || !state.incomingOffers.length) return;

  if (getActiveOrderCount() >= MAX_ACTIVE_ORDERS) return;

  const offer = state.incomingOffers.shift();

  state.currentOffer = offer;

  const overlay = document.getElementById("offerOverlay");
  const details = document.getElementById("offerDetails");

  const existing = getAllActiveOrders()[0];

  const sameRestaurant = existing &&
    existing.restaurant_id &&
    offer.restaurant_id &&
    String(existing.restaurant_id) === String(offer.restaurant_id);

  const distance = existing
    ? offerDistance(
        Number(existing.delivery_lat),
        Number(existing.delivery_lng),
        Number(offer.restaurant_lat),
        Number(offer.restaurant_lng)
      )
    : null;

  details.innerHTML = `
    <div class="offer-details-card">
      <span class="offer-match">
        ${sameRestaurant ? "Same restaurant pickup" : "Nearby delivery offer"}
      </span>

      <div class="offer-detail-row">
        <span>Restaurant</span>
        <strong>${escapeOfferText(offer.restaurant_name || "Restaurant")}</strong>
      </div>

      <div class="offer-detail-row">
        <span>Customer area</span>
        <strong>${escapeOfferText(offer.delivery_address || "Address unavailable")}</strong>
      </div>

      <div class="offer-detail-row">
        <span>Additional distance</span>
        <strong>${distance === null ? "Route check required" : distance.toFixed(1) + " km"}</strong>
      </div>

      <div class="offer-detail-row">
        <span>Additional payout</span>
        <strong>₹${Number(offer.payout || 0).toFixed(0)}</strong>
      </div>
    </div>
  `;

  overlay.classList.remove("hidden");
}

function escapeOfferText(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function hideCurrentOffer() {
  document.getElementById("offerOverlay").classList.add("hidden");
  state.currentOffer = null;

  setTimeout(showNextOffer, 300);
}

async function acceptAdditionalOffer() {
  const offer = state.currentOffer;
  const button = document.getElementById("acceptOfferBtn");

  if (!offer || button.disabled) return;

  if (getActiveOrderCount() >= MAX_ACTIVE_ORDERS) {
    alert("You have reached your maximum active order limit.");
    hideCurrentOffer();
    return;
  }

  button.disabled = true;
  button.textContent = "Assigning...";

  try {
    if (DEMO_MODE) {
      // Demo only. No real backend assignment occurs in demo mode.
      const demoOrder = {
        ...offer,
        status: "assigned",
        driver_id: state.activeOrder?.driver_id || "rider-demo-01"
      };

      state.additionalOrders.push(demoOrder);
    } else {
      const client = window.supabaseClient;

      if (!client) {
        throw new Error("Supabase client is not connected.");
      }

      // The server checks availability, role and active-order limit.
      const { data, error } = await client.rpc(
        "accept_delivery_offer",
        { p_order_id: offer.id }
      );

      if (error) throw error;

      const acceptedOrder = Array.isArray(data) ? data[0] : data;

      if (!acceptedOrder) {
        throw new Error("The order is no longer available.");
      }

      state.additionalOrders.push(acceptedOrder);
    }

    renderAdditionalOrders();
    hideCurrentOffer();

  } catch (error) {
    console.error("Offer acceptance failed:", error);
    alert(error.message || "Could not accept this order. It may have been assigned to another rider.");
  } finally {
    button.disabled = false;
    button.textContent = "Accept offer";
  }
}

function renderAdditionalOrders() {
  const container = document.getElementById("additionalOrdersList");

  if (!container) {
    console.error("additionalOrdersList not found");
    return;
  }

  const orders = (state.additionalOrders || []).filter(order =>
    !["delivered", "cancelled"].includes(order.status)
  );

  container.innerHTML = "";

  orders.forEach(order => {
    const card = document.createElement("div");

    card.className = "active-delivery-card";
    card.innerHTML = `
      <div class="active-delivery-header">
        <h3>Order #${escapeOfferText(order.order_number || order.id)}</h3>
        <span class="status-pill ${escapeOfferText(order.status)}">
          ${escapeOfferText(order.status)}
        </span>
      </div>

      <div class="active-delivery-details">
        <p><strong>Restaurant:</strong>
          ${escapeOfferText(order.restaurant_name || "FOODPOINT")}
        </p>

        <p><strong>Customer:</strong>
          ${escapeOfferText(order.delivery_address || "Address unavailable")}
        </p>

        <p><strong>Payment:</strong>
          ${escapeOfferText(order.payment_method || "Not specified")}
        </p>

        <p><strong>Earning:</strong>
          ₹${Number(order.payout || 0).toFixed(0)}
        </p>
      </div>
    `;

    container.appendChild(card);
  });

  // Keep the original active delivery section visible.
  if (orders.length && state.activeOrder) {
    document.getElementById("activeDelivery")
      .classList.remove("hidden");
  }
}

// Subscribe to newly ready orders.
function startAdditionalOfferSubscription() {
  if (DEMO_MODE) {
    startDemoOfferTesting();
    return;
  }

  const client = window.supabaseClient;

  if (!client || state.offerChannel) return;

  state.offerChannel = client
    .channel("additional-delivery-offers")
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "orders"
      },
      payload => {
        const order = payload.new;

        if (!order || order.status !== "ready") return;
        if (getActiveOrderCount() >= MAX_ACTIVE_ORDERS) return;
        if (!isSuitableOffer(order)) return;

        const alreadyQueued =
          state.incomingOffers.some(item => item.id === order.id);

        const alreadyAccepted =
          getAllActiveOrders().some(item => item.id === order.id);

        if (alreadyQueued || alreadyAccepted) return;

        state.incomingOffers.push(order);
        showNextOffer();
      }
    )
    .subscribe();
}
function startDemoOfferTesting() {
  if (window.demoOfferTimer) return;

  console.log("Demo offer testing enabled.");

  window.demoOfferTimer = setInterval(() => {
    if (!state.isOnline) return;
    if (state.currentOffer) return;
    if (getActiveOrderCount() >= MAX_ACTIVE_ORDERS) return;

    const current = getAllActiveOrders()[0];

    const demoOffer = {
      id: "DEMO-" + Date.now(),
      order_number: "DEMO-" + Math.floor(1000 + Math.random() * 9000),

      restaurant_id: current?.restaurant_id || "foodpoint-demo",
      restaurant_name: "FOODPOINT Indiranagar",

      restaurant_lat: 12.9784,
      restaurant_lng: 77.6408,

      delivery_address: "Domlur, Bengaluru",
      delivery_lat: 12.9611,
      delivery_lng: 77.6387,

      payout: 45,
      payment_method: "online",
      status: "ready",

      items: [
        { name: "Chicken Biryani", quantity: 1 },
        { name: "Fresh Lime Soda", quantity: 1 }
      ]
    };

    if (!isSuitableOffer(demoOffer)) return;

    state.incomingOffers.push(demoOffer);
    showNextOffer();

    console.log("Demo offer generated:", demoOffer);

  }, 15000);
}


async function stopAdditionalOfferSubscription() {
  if (!state.offerChannel || !window.supabaseClient) return;

  await window.supabaseClient.removeChannel(state.offerChannel);
  state.offerChannel = null;
}

// Popup buttons.
document.getElementById("acceptOfferBtn")
  .addEventListener("click", acceptAdditionalOffer);

document.getElementById("skipOfferBtn")
  .addEventListener("click", hideCurrentOffer);

document.getElementById("closeOfferBtn")
  .addEventListener("click", hideCurrentOffer);


async function updateAdditionalOrderStatus(orderId, newStatus) {
  const order = state.additionalOrders.find(
    item => String(item.id) === String(orderId)
  );

  if (!order) return;

  const allowedTransitions = {
    assigned: ["arrived"],
    arrived: ["picked_up"],
    picked_up: ["delivered"]
  };

  if (!(allowedTransitions[order.status] || []).includes(newStatus)) {
    throw new Error("Invalid delivery status transition.");
  }

  if (!DEMO_MODE) {
    const { error } = await window.supabaseClient.rpc(
      "update_delivery_order_status",
      {
        p_order_id: orderId,
        p_new_status: newStatus
      }
    );

    if (error) throw error;
  }

  order.status = newStatus;
  renderAdditionalOrders();
}


/* ==========================================================
   INITIALIZATION AND ROLE GUARD
   ========================================================== */

async function initializeApp() {
  try {
    console.log("[RIDER DEBUG] Initialization started");

    const session = await DeliveryAPI.getSession();

    console.log("[RIDER CHECK] Session:", session);
    console.log("[RIDER CHECK] User:", session?.user);
    console.log("[RIDER CHECK] User role:", session?.user?.role);
    console.log("[RIDER CHECK] Profile role:", session?.profile?.role);

    console.log("[RIDER DEBUG] Session:", session);
    console.log("[RIDER DEBUG] User role:", session?.user?.role);
    console.log("[RIDER DEBUG] Profile role:", session?.profile?.role);



    if (
      !session?.user ||
      !["delivery_partner", "delivery"].includes(
        session.user.role || session.profile?.role
      )
    ) {
      window.location.href = "login.html";
      return;
    }

    state.rider = {
      ...session.profile,
      id: session.user.id
    };

    $("#riderName").textContent = state.rider.name || "Delivery Partner";
    $("#riderAvatar").textContent =
      (state.rider.name || "R").trim().charAt(0).toUpperCase();

    $("#demoBadge")?.classList.toggle("hidden", !DEMO_MODE);
    $("#demoTools")?.classList.toggle("hidden", !DEMO_MODE);

    $("#todayDate").textContent =
      new Date().toLocaleDateString("en-IN", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric"
      });

    console.log("[RIDER DEBUG] Loading completed orders");

    state.completedOrders = await DeliveryAPI.getCompletedOrders();

    console.log("[RIDER DEBUG] Completed orders loaded:", state.completedOrders);

    renderAll();
    console.log("[RIDER DEBUG] renderAll completed");

    bindEvents();
    console.log("[RIDER DEBUG] bindEvents completed");

    if (DEMO_MODE) {
      state.availableOrders = await DeliveryAPI.getAvailableOrders();
      renderAll();
    } else {
      DeliveryAPI.subscribeToOrders(handleIncomingOrder);
    }

} catch (error) {
    console.error("Twiggy Genie delivery initialization failed:", error);
    console.error("[RIDER DEBUG] Actual error:", error?.message);
    console.error("[RIDER DEBUG] Stack:", error?.stack);

    showToast(error.message || "Unable to load dashboard.");

    // Do not redirect based on error-message keywords.
    // Authentication and role validation are handled separately.
  }
} // Closes initializeApp()

/* ==========================================================
   UI RENDERING
   ========================================================== */
function renderAll() {
  renderHeader();
  renderSummary();
  renderRequests();
  renderActiveDelivery();
  renderCompleted();
  renderTabs();
}

function renderHeader() {
  $("#dutyToggle").classList.toggle("online", state.online);
  $("#dutyToggle").setAttribute("aria-pressed", String(state.online));

  $("#dutyLabel").textContent = state.online ? "Online" : "Offline";

  $("#gpsStatus").className =
    `gps-status ${state.gpsActive ? "gps-on" : "gps-off"}`;

  $("#gpsStatus").innerHTML =
    `<i></i> ${state.gpsActive ? "GPS Active" : "GPS Off"}`;

  $("#headerEarnings").textContent = money(state.earningToday);
  $("#headerTrips").textContent = state.completedOrders.length;
}

function renderSummary() {
  $("#todayEarnings").textContent = money(state.earningToday);
  $("#completedTrips").textContent = state.completedOrders.length;
  $("#activeCount").textContent = state.activeOrder ? "1" : "0";
  $("#availabilityText").textContent = state.online ? "Online" : "Offline";
}

function renderTabs() {
  $("#availableCount").textContent =
    state.activeOrder ? "1" : state.availableOrders.length;

  $("#completedCount").textContent = state.completedOrders.length;

  document.querySelectorAll(".tab").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.tab === state.selectedTab
    );
  });

  $("#availableView").classList.toggle(
    "hidden",
    state.selectedTab !== "available"
  );

  $("#completedView").classList.toggle(
    "hidden",
    state.selectedTab !== "completed"
  );
}

function renderRequests() {
  const feed = $("#requestFeed");
  feed.innerHTML = "";

  $("#offlineState").classList.toggle(
    "hidden",
    state.online || !!state.activeOrder
  );

  $("#waitingState").classList.toggle(
    "hidden",
    !state.online ||
    !!state.activeOrder ||
    state.availableOrders.length > 0
  );

  if (!state.online || state.activeOrder) return;

  state.availableOrders.forEach(order => {
    const card = document.createElement("article");
    card.className = "request-card";

    const remaining = state.countdowns[order.id] ?? 30;

    card.innerHTML = `
      <div class="request-top">
        <div>
          <h3>${escapeHTML(order.restaurant?.name || "Restaurant")}</h3>
          <div class="request-id">Order #${escapeHTML(order.id)}</div>
        </div>
        <span class="status-pill">New Request</span>
      </div>

      <div class="request-info">
        <div>
          <span>Estimated distance</span>
          <strong>${Number(order.distance_km || 0).toFixed(1)} km</strong>
        </div>
        <div>
          <span>Your payout</span>
          <strong>${money(order.payout)}</strong>
        </div>
        <div>
          <span>Drop area</span>
          <strong>${escapeHTML(order.customer?.landmark || order.customer?.address || "Customer location")}</strong>
        </div>
        <div>
          <span>Payment</span>
          <strong>${order.payment_method === "cod" ? "Cash on Delivery" : "Online Paid"}</strong>
        </div>
      </div>

      <div class="countdown-label">
        <span>Request expires in</span>
        <strong class="timer-text">${remaining}s</strong>
      </div>
      <div class="countdown">
        <div class="countdown-bar" style="width:${remaining / 30 * 100}%"></div>
      </div>

      <div class="request-actions">
        <button class="danger-btn reject-order" type="button">Skip</button>
        <button class="primary-btn accept-order" type="button">Accept Order</button>
      </div>
    `;

    card.querySelector(".reject-order").addEventListener("click", () => {
      rejectOrder(order.id);
    });

    card.querySelector(".accept-order").addEventListener("click", () => {
      acceptOrder(order.id);
    });

    feed.appendChild(card);
  });
}

function renderActiveDelivery() {
  const order = state.activeOrder;

  $("#activeDelivery").classList.toggle("hidden", !order);
  $("#bottomAction").classList.toggle("hidden", !order);

  if (!order) {
    return;
  }

  $("#activeOrderId").textContent = `#${order.id}`;
  $("#activeEarning").textContent = money(order.payout);

  $("#activeStatus").textContent =
    order.status.replace("_", " ").toUpperCase();

  $("#activeStatus").className =
    `status-pill ${order.status}`;

  const isCOD = order.payment_method === "cod";

  $("#paymentBanner").className =
    `payment-banner ${isCOD ? "cod" : "paid"}`;

  $("#paymentBanner").textContent = isCOD
    ? `CASH ON DELIVERY — COLLECT ${money(order.cash_to_collect || order.total_amount)}`
    : "PAID ONLINE — DO NOT COLLECT CASH";

  $("#restaurantName").textContent = order.restaurant?.name || "Restaurant";
  $("#restaurantAddress").textContent = order.restaurant?.address || "Address unavailable";

  $("#customerName").textContent = order.customer?.name || "Customer";

  $("#customerAddress").textContent =
    `${order.customer?.address || ""} ${order.customer?.landmark || ""}`;

  $("#deliveryInstructions").textContent =
    order.customer?.instructions || "No special delivery instructions.";

  $("#restaurantCall").href = order.restaurant?.phone
    ? `tel:${order.restaurant.phone}` : "#";

  $("#customerCall").href = order.customer?.phone
    ? `tel:${order.customer.phone}` : "#";

  $("#restaurantNavigate").href = mapsUrl(order.restaurant);
  $("#customerNavigate").href = mapsUrl(order.customer);

  const step = order.status === "assigned" ? 1 :
               order.status === "picked_up" ? 2 : 3;

  document.querySelectorAll(".step").forEach(element => {
    const number = Number(element.dataset.step);
    element.classList.toggle("completed", number < step);
    element.classList.toggle("active", number === step);
    element.querySelector("span").textContent =
      number < step ? "✓" : number;
  });

  const actionButton = $("#workflowAction");

  if (order.status === "assigned") {
    actionButton.textContent = "Confirm Order Picked Up";
    actionButton.style.background = "var(--primary)";
    actionButton.disabled = false;
    $("#workflowNotice").textContent =
      "Verify the package and confirm pickup from the restaurant.";
  } else if (order.status === "picked_up") {
    actionButton.textContent = "Mark as Delivered";
    actionButton.style.background = "var(--green)";
    actionButton.disabled = false;
    $("#workflowNotice").textContent =
      "Travel to the customer and complete the delivery.";
  }

  renderVerification(order);
  updateDistance();
}

function renderVerification(order) {
  const container = $("#verificationItems");
  container.innerHTML = "";

  order.items = order.items || [];

  order.items.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "verify-item";

    const checked = item.verified === true;

    row.innerHTML = `
      <input
        type="checkbox"
        id="verify-${index}"
        ${checked ? "checked" : ""}
      >
      <label for="verify-${index}">
        ${Number(item.quantity || 1)}x ${escapeHTML(item.name)}
      </label>
    `;

    row.querySelector("input").addEventListener("change", event => {
      item.verified = event.target.checked;
      updateVerificationCount();
    });

    container.appendChild(row);
  });

  updateVerificationCount();
}

function updateVerificationCount() {
  if (!state.activeOrder) return;

  const items = state.activeOrder.items || [];
  const verified = items.filter(item => item.verified).length;

  $("#verificationCount").textContent =
    `${verified} / ${items.length} verified`;
}

function renderCompleted() {
  const container = $("#completedFeed");
  container.innerHTML = "";

  $("#completedEmpty").classList.toggle(
    "hidden",
    state.completedOrders.length > 0
  );

  state.completedOrders.forEach(order => {
    const card = document.createElement("article");
    card.className = "completed-card";

    card.innerHTML = `
      <div class="completed-card-top">
        <h3>#${escapeHTML(order.id)}</h3>
        <span class="status-pill delivered">Delivered</span>
      </div>
      <p>${escapeHTML(order.customer?.name || "Customer")}</p>
      <p>${escapeHTML(order.restaurant?.name || "Restaurant")}</p>
      <div class="completed-card-top">
        <span class="muted">${order.delivered_at ? formatDate(order.delivered_at) : "Completed today"}</span>
        <strong class="completed-earning">${money(order.payout)}</strong>
      </div>
    `;

    container.appendChild(card);
  });
}

/* ==========================================================
   ORDER MANAGEMENT
   ========================================================== */

function handleIncomingOrder(order) {
  if (!state.online || state.activeOrder) return;
  if (!order || order.status !== "ready") return;

  if (state.availableOrders.some(item => item.id === order.id)) return;

  state.availableOrders.unshift(order);
  state.countdowns[order.id] = 30;

  renderAll();
  playAlert();
  showBrowserNotification(order);
  startCountdown(order.id);
}

async function acceptOrder(orderId) {
  if (!state.online) {
    showToast("Go online before accepting orders.");
    return;
  }

  if (state.activeOrder) {
    showToast("Complete your active delivery first.");
    return;
  }

  const button = [...document.querySelectorAll(".accept-order")]
    .find(item => item.closest(".request-card") &&
      item.closest(".request-card").querySelector(".request-id")
        ?.textContent.includes(orderId));

  if (button) button.disabled = true;

  try {
    const accepted = await DeliveryAPI.acceptOrder(orderId);

    const original = state.availableOrders.find(
      item => item.id === orderId
    );

    state.activeOrder = {
      ...original,
      ...accepted,
      status: "assigned"
    };

    state.availableOrders =
      state.availableOrders.filter(item => item.id !== orderId);

    clearCountdown(orderId);
    state.selectedTab = "available";

    renderAll();
    showToast("Delivery accepted successfully!");

    if (DEMO_MODE) {
      startDemoGPS();
    }

  } catch (error) {
    if (button) button.disabled = false;
    showToast(error.message || "Unable to accept this order.");
    await refreshAvailableOrders();
  }
}

function rejectOrder(orderId) {
  state.availableOrders =
    state.availableOrders.filter(item => item.id !== orderId);

  clearCountdown(orderId);
  renderAll();
  showToast("Request skipped.");
}

async function refreshAvailableOrders() {
  try {
    state.availableOrders = await DeliveryAPI.getAvailableOrders();
    renderAll();
  } catch (error) {
    showToast(error.message);
  }
}

function startCountdown(orderId) {
  clearCountdown(orderId);

  state.countdowns[orderId] = 30;

  const timer = setInterval(() => {
    const orderStillAvailable =
      state.availableOrders.some(item => item.id === orderId);

    if (!orderStillAvailable) {
      clearCountdown(orderId);
      return;
    }

    state.countdowns[orderId]--;

    const card = [...document.querySelectorAll(".request-card")]
      .find(item => item.querySelector(".request-id")
        ?.textContent.includes(orderId));

    if (card) {
      const remaining = Math.max(0, state.countdowns[orderId]);

      card.querySelector(".timer-text").textContent = `${remaining}s`;
      card.querySelector(".countdown-bar").style.width =
        `${remaining / 30 * 100}%`;
    }

    if (state.countdowns[orderId] <= 0) {
      clearCountdown(orderId);
      rejectOrder(orderId);
    }
  }, 1000);

  state.countdowns[`${orderId}_timer`] = timer;
}

function clearCountdown(orderId) {
  clearInterval(state.countdowns[`${orderId}_timer`]);
  delete state.countdowns[`${orderId}_timer`];
  delete state.countdowns[orderId];
}

/* ==========================================================
   DELIVERY WORKFLOW
   ========================================================== */

async function advanceDelivery() {
  const order = state.activeOrder;
  if (!order) return;

  const button = $("#workflowAction");
  button.disabled = true;

  try {
    if (order.status === "assigned") {
      /*
        Require the rider to check every item before pickup.
        Remove this check if package verification is not required.
      */
      const items = order.items || [];
      const allVerified = items.every(item => item.verified === true);

      if (!allVerified) {
        button.disabled = false;
        showToast("Please verify all order items first.");
        return;
      }

      await DeliveryAPI.updateOrderStatus(
        order.id,
        "picked_up",
        { picked_up_at: new Date().toISOString() }
      );

      order.status = "picked_up";
      order.picked_up_at = new Date().toISOString();

      renderAll();
      showToast("Order pickup confirmed.");

    } else if (order.status === "picked_up") {
      openDeliveryModal();
    }

  } catch (error) {
    showToast(error.message || "Unable to update delivery.");
  } finally {
    button.disabled = false;
  }
}

function openDeliveryModal() {
  const order = state.activeOrder;
  if (!order) return;

  const isCOD = order.payment_method === "cod";

  $("#modalTitle").textContent = "Confirm Delivery?";

  $("#modalMessage").textContent = isCOD
    ? `Confirm order delivered and ${money(order.cash_to_collect || order.total_amount)} cash collected?`
    : "Confirm that the order has been successfully delivered to the customer?";

  $("#deliveryModal").classList.remove("hidden");
}

async function confirmDelivered() {
  const order = state.activeOrder;
  if (!order) return;

  const button = $("#confirmDelivery");
  button.disabled = true;

  try {
    const deliveredAt = new Date().toISOString();

    await DeliveryAPI.updateOrderStatus(
      order.id,
      "delivered",
      {
        delivered_at: deliveredAt,
        cash_collected: order.payment_method === "cod"
      }
    );

    const completedOrder = {
      ...order,
      status: "delivered",
      delivered_at: deliveredAt
    };

    state.completedOrders.unshift(completedOrder);

    /*
      Earnings are credited from the completed order's payout.
      In production, fetch the authoritative payout from the backend.
    */
    state.earningToday += Number(order.payout || 0);

    state.activeOrder = null;
    $("#deliveryModal").classList.add("hidden");

    stopGPS();
    renderAll();

    showToast("Delivery completed. Earnings updated!");

  } catch (error) {
    showToast(error.message || "Unable to complete delivery.");
  } finally {
    button.disabled = false;
  }
}

/* ==========================================================
   DUTY MANAGEMENT
   ========================================================== */

async function toggleDuty() {
  const next = !state.online;

  try {
    await DeliveryAPI.updateDuty(next);

    state.online = next;

    if (next) {
      await requestNotificationPermission();

      if (DEMO_MODE) {
        state.availableOrders = await DeliveryAPI.getAvailableOrders();

        state.availableOrders.forEach(order => {
          if (state.countdowns[order.id] === undefined) {
            startCountdown(order.id);
          }
        });

        startDemoGPS();
      } else {
        DeliveryAPI.subscribeToOrders(handleIncomingOrder);
        startGPS();
        await refreshAvailableOrders();

        state.availableOrders.forEach(order => {
          if (state.countdowns[order.id] === undefined) {
            startCountdown(order.id);
          }
        });
      }

      showToast("You are now online.");
    } else {
      await DeliveryAPI.unsubscribe();
      stopGPS();

      Object.keys(state.countdowns).forEach(key => {
        if (!key.endsWith("_timer")) clearCountdown(key);
      });

      showToast("You are now offline.");
    }

    renderAll();

  } catch (error) {
    state.online = !next;
    showToast(error.message || "Unable to update duty status.");
  }
}

/* ==========================================================
   NOTIFICATIONS AND SOUND
   ========================================================== */

async function requestNotificationPermission() {
  if (!("Notification" in window)) return;

  if (Notification.permission === "default") {
    try {
      await Notification.requestPermission();
    } catch (error) {
      console.warn("Notification permission:", error);
    }
  }
}

function showBrowserNotification(order) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted") return;

  const notification = new Notification("New Twiggy Genie Delivery!", {
    body: `${order.restaurant?.name || "Restaurant"} • ${money(order.payout)} payout`,
    tag: `delivery-${order.id}`,
    requireInteraction: true
  });

  notification.onclick = () => {
    window.focus();
    notification.close();
  };
}

function playAlert() {
  try {
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    if (!AudioContextClass) return;

    if (!state.soundContext) {
      state.soundContext = new AudioContextClass();
    }

    const context = state.soundContext;

    if (context.state === "suspended") {
      context.resume();
    }

    [0, 0.22, 0.44].forEach((offset, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();

      oscillator.type = "sine";
      oscillator.frequency.value = index === 1 ? 1046 : 880;

      gain.gain.setValueAtTime(.0001, context.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(
        .18, context.currentTime + offset + .03
      );
      gain.gain.exponentialRampToValueAtTime(
        .0001, context.currentTime + offset + .17
      );

      oscillator.connect(gain);
      gain.connect(context.destination);

      oscillator.start(context.currentTime + offset);
      oscillator.stop(context.currentTime + offset + .19);
    });

  } catch (error) {
    console.warn("Audio alert unavailable:", error);
  }
}

/* ==========================================================
   GPS AND DISTANCE
   ========================================================== */

function startGPS() {
  if (!navigator.geolocation) {
    showGPSNotice("Your browser does not support GPS location.");
    return;
  }

  if (state.locationWatchId !== null) return;

  state.locationWatchId = navigator.geolocation.watchPosition(
    position => {
      const coords = position.coords;

      state.currentLocation = {
        lat: coords.latitude,
        lng: coords.longitude,
        heading: coords.heading,
        speed: coords.speed
      };

      state.gpsActive = true;
      hideGPSNotice();
      renderHeader();
      updateDistance();

      const now = Date.now();
      const previous = state.lastBroadcastLocation;

      const moved = previous
        ? haversine(previous.lat, previous.lng, coords.latitude, coords.longitude) * 1000
        : Infinity;

      if (now - state.lastLocationUpdate >= 4500 || moved > 10) {
        state.lastLocationUpdate = now;

        const order = state.activeOrder;

        DeliveryAPI.updateDriverLocation({
          driver_id: state.rider.id,
          order_id: order?.id || null,
          lat: coords.latitude,
          lng: coords.longitude,
          heading: coords.heading,
          speed: coords.speed,
          updated_at: new Date().toISOString()
        }).catch(error => {
          console.error("GPS broadcast failed:", error);
        });

        state.lastBroadcastLocation = {
          lat: coords.latitude,
          lng: coords.longitude
        };
      }
    },
    error => {
      state.gpsActive = false;
      renderHeader();

      const messages = {
        1: "Location permission denied. Enable location access in your browser settings.",
        2: "GPS signal unavailable. Move to an open area and try again.",
        3: "GPS request timed out. Trying again..."
      };

      showGPSNotice(messages[error.code] || "Unable to get GPS location.");
    },
    {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 10000
    }
  );
}

function stopGPS() {
  if (state.locationWatchId !== null) {
    navigator.geolocation.clearWatch(state.locationWatchId);
    state.locationWatchId = null;
  }

  clearInterval(state.demoGpsTimer);
  state.demoGpsTimer = null;

  state.gpsActive = false;
  state.currentLocation = null;
  state.lastBroadcastLocation = null;
  renderHeader();

  hideGPSNotice();
}

function startDemoGPS() {
  if (!DEMO_MODE || !state.online) return;

  if (state.demoGpsTimer) return;

  const target = state.activeOrder?.restaurant || demoRestaurant;

  // Bengaluru demo GPS position near Indiranagar.
  state.currentLocation = {
    lat: 12.9778,
    lng: 77.6398,
    heading: 90,
    speed: 5
  };

  state.gpsActive = true;
  renderHeader();
  updateDistance();

  state.demoGpsTimer = setInterval(() => {
    if (!state.online) return;

    const current = state.currentLocation;
    if (!current) return;

    // Small simulated GPS movement for preview purposes.
    current.lat += 0.000025;
    current.lng += 0.000018;

    updateDistance();
  }, 5000);
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const rad = degrees => degrees * Math.PI / 180;

  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) *
    Math.cos(rad(lat2)) *
    Math.sin(dLon / 2) ** 2;

  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function updateDistance() {
  const order = state.activeOrder;

  if (!order || !state.currentLocation) {
    $("#distanceEta").textContent =
      state.online ? "GPS ready" : "GPS unavailable";
    return;
  }

  const target = order.status === "assigned"
    ? order.restaurant
    : order.customer;

  if (!target?.lat || !target?.lng) {
    $("#distanceEta").textContent = "Route location unavailable";
    return;
  }

  const distance = haversine(
    state.currentLocation.lat,
    state.currentLocation.lng,
    target.lat,
    target.lng
  );

  // Rough estimate for preview. Production should use a routing API.
  const etaMinutes = Math.max(1, Math.ceil(distance / 20 * 60));

  $("#distanceEta").textContent =
    `${distance.toFixed(1)} km • ~${etaMinutes} min`;
}

function mapsUrl(place) {
  if (place?.lat && place?.lng) {
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${place.lat},${place.lng}`)}`;
  }

  const address = place?.address || "";
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

function showGPSNotice(message) {
  $("#gpsNotice").textContent = message;
  $("#gpsNotice").className = "notice error-notice";
  $("#gpsNotice").classList.remove("hidden");
}

function hideGPSNotice() {
  $("#gpsNotice").classList.add("hidden");
}

/* ==========================================================
   DEMO MODE
   ========================================================== */

function generateDemoOrder() {
  if (!DEMO_MODE) return;

  const id = `ORD-${Math.floor(1000 + Math.random() * 9000)}`;

  const order = {
    id,
    status: "ready",
    restaurant: {
      ...demoRestaurant,
      name: "FOODPOINT Demo Kitchen"
    },
    customer: {
      ...demoCustomer,
      name: "Demo Customer",
      address: "Flat 201, Demo Residency, Bengaluru"
    },
    items: [
      { name: "Paneer Tikka Pizza", quantity: 2 },
      { name: "Garlic Bread", quantity: 1 }
    ],
    distance_km: 2.8,
    payout: 45,
    payment_method: Math.random() > .5 ? "cod" : "online",
    total_amount: 480,
    cash_to_collect: 480,
    created_at: new Date().toISOString()
  };

  demoOrders.push(order);
  handleIncomingOrder(order);
  showToast("Demo delivery request generated.");
}

/* ==========================================================
   EVENTS
   ========================================================== */

function bindEvents() {
  $("#dutyToggle").addEventListener("click", toggleDuty);
  $("#goOnlineBtn").addEventListener("click", toggleDuty);

  $("#workflowAction").addEventListener("click", advanceDelivery);

  $("#cancelDelivery").addEventListener("click", () => {
    $("#deliveryModal").classList.add("hidden");
  });

  $("#confirmDelivery").addEventListener("click", confirmDelivered);

  if (DEMO_MODE) {
    $("#generateDemoOrder")?.addEventListener("click", generateDemoOrder);
  }
  document.querySelectorAll(".tab").forEach(button => {
    button.addEventListener("click", () => {
      state.selectedTab = button.dataset.tab;
      renderTabs();
    });
  });

  $("#deliveryModal").addEventListener("click", event => {
    if (event.target.id === "deliveryModal") {
      $("#deliveryModal").classList.add("hidden");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.online && !DEMO_MODE) {
      refreshAvailableOrders();
    }
  });
}

/* ==========================================================
   HELPERS
   ========================================================== */

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(state.toastTimer);

  state.toastTimer = setTimeout(() => {
    toast.classList.remove("show");
  }, 2800);
}

/* ---------------- START APP ---------------- */

initializeApp();

/* Clean up location tracking when the page is closed. */
window.addEventListener("pagehide", () => {
  if (state.locationWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(state.locationWatchId);
  }

  clearInterval(state.demoGpsTimer);
});
// TEMPORARY POPUP TEST
// TEMPORARY DEMO ACCEPTANCE TEST
window.testDeliveryOffer = function () {
  console.log("Creating test delivery offer...");

  const overlay = document.getElementById("offerOverlay");
  const details = document.getElementById("offerDetails");

  if (!overlay || !details) {
    alert("Popup elements not found.");
    return;
  }

  // Create a real test offer in application state
  state.currentOffer = {
    id: "DEMO-ACCEPT-1001",
    order_number: "DEMO-1001",
    restaurant_id: "foodpoint-demo",
    restaurant_name: "FOODPOINT Indiranagar",
    restaurant_lat: 12.9784,
    restaurant_lng: 77.6408,
    delivery_address: "Domlur, Bengaluru",
    delivery_lat: 12.9611,
    delivery_lng: 77.6387,
    payout: 45,
    payment_method: "online",
    status: "ready",
    items: [
      { name: "Chicken Biryani", quantity: 1 },
      { name: "Fresh Lime Soda", quantity: 1 }
    ]
  };

  details.innerHTML = `
    <div class="offer-details-card">
      <span class="offer-match">DEMO TEST OFFER</span>
      <div class="offer-detail-row">
        <span>Restaurant</span>
        <strong>FOODPOINT Indiranagar</strong>
      </div>
      <div class="offer-detail-row">
        <span>Delivery</span>
        <strong>Domlur, Bengaluru</strong>
      </div>
      <div class="offer-detail-row">
        <span>Payout</span>
        <strong>₹45</strong>
      </div>
    </div>
  `;

  overlay.classList.remove("hidden");

  console.log("Test offer ready:", state.currentOffer);
};

window.debugOfferAcceptance = function () {
  console.log("DEMO MODE:", DEMO_MODE);
  console.log("Current offer:", state.currentOffer);
  console.log("Additional orders:", state.additionalOrders);
  console.log("Accept function:", typeof acceptAdditionalOffer);
  console.log(
    "Accept button:",
    document.getElementById("acceptOfferBtn")
  );
};