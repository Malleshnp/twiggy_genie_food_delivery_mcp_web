// owner.js — Twiggy Genie owner dashboard
(function () {
  "use strict";

  const OWNER_NEXT_STATUS = {
  "New": "ACCEPTED",
  "Accepted": "PREPARING",
  "Preparing": "READY"
};

const OWNER_ACTION_LABELS = {
  ACCEPTED: "Accept order",
  PREPARING: "Start preparing",
  READY: "Mark ready"
};

  let orders = [];
  let menu = [];
  let selectedOrder = null;
  let selectedCategory = "All";
  let selectedFilter = "All";
  let selectedPayment = "Cash";
  let cart = [];
  let currentPage = "Dashboard";

  const $  = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);

  // ---------- toast ----------
  let toastTimer;
  function showToast(msg) {
    const t = $("#toast"); if (!t) return;
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
  }

// ---------- load from backend API ----------
let activeRestaurantId = null;

function normalizeOrder(o) {
  const statusMap = {
    PLACED: "New",
    ACCEPTED: "Accepted",
    PREPARING: "Preparing",
    READY: "Ready",
    OUT_FOR_DELIVERY: "Out for delivery",
    DELIVERED: "Delivered",
    CANCELLED: "Cancelled"
  };

  return {
    ...o,
    status: statusMap[o.status] || o.status,
    time: o.created_at ? new Date(o.created_at).toLocaleString() : "",
    customer: o.customer_name || `Customer #${o.customer_id}`,
    payment: o.payment_method || "N/A",
    instructions: o.instructions || "",
    items: (o.items || []).map(i => ({
      ...i,
      qty: i.quantity,
      id: i.menu_item_id
    }))
  };
}

async function loadData() {
  try {
    const restaurantResponse = await api.get("/owner/restaurants");

    const restaurants = restaurantResponse?.data || [];

    console.log("Owner restaurants:", restaurants);

    if (restaurants.length !== 1) {
      throw new Error(
        restaurants.length === 0
          ? "No restaurant linked to this owner account."
          : "Multiple restaurants linked to this owner account."
      );
    }

    activeRestaurantId = restaurants[0].id;

    const [orderResponse, menuResponse] = await Promise.all([
      api.get("/orders"),
      api.get(`/restaurants/${activeRestaurantId}/menu-items`)
    ]);

    orders = (orderResponse?.data || [])
      .filter(o => o.restaurant_id === activeRestaurantId)
      .map(normalizeOrder);

    menu = menuResponse?.data || [];

    if (selectedOrder) {
      selectedOrder =
        orders.find(o => o.id === selectedOrder.id) || null;
    }

  } catch (error) {
    console.error("Owner dashboard loading failed:", error);
    showToast(error.message || "Unable to load dashboard data.");
    orders = [];
    menu = [];
    activeRestaurantId = null;
  }
}

  // ---------- cooking requests derived from orders ----------
  function getCookingRequests() {
    // Any order with a non-empty instruction and status New/Preparing
    return orders
      .filter(o => o.instructions && o.instructions.trim() &&
                   ["New", "Preparing"].includes(o.status))
      .map(o => ({
        id: o.id,
        orderId: o.id,
        customer: o.customer,
        instruction: o.instructions,
        item: o.items.map(i => i.name).join(", "),
        status: o.status
      }));
  }

  function updateNotificationBadge() {
    const btn = $("#notificationBtn"); if (!btn) return;
    const n = getCookingRequests().length;
    let badge = btn.querySelector(".notification-badge");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "notification-badge";
      btn.appendChild(badge);
    }
    badge.textContent = n;
    badge.style.display = n > 0 ? "inline-flex" : "none";
    btn.setAttribute("aria-label", `${n} cooking requests`);
  }

  // ---------- filters ----------
  function updateFilterCounts() {
    const counts = {
      All:       orders.length,
      New:       orders.filter(o => o.status === "New").length,
      Preparing: orders.filter(o => o.status === "Preparing").length,
      Ready:     orders.filter(o => o.status === "Ready").length
    };
    $$("#orderFilters .filter-chip").forEach(chip => {
      const b = chip.querySelector("b");
      if (b) b.textContent = counts[chip.dataset.filter] ?? 0;
    });
  }

  // ---------- orders list ----------
  function renderOrders() {
    const container = $("#orderCards"); if (!container) return;
    const filtered = orders.filter(o =>
      selectedFilter === "All" || o.status === selectedFilter
    );
    container.innerHTML = "";
    if (!filtered.length) {
      container.innerHTML = `<p class="empty-message">No orders found.</p>`;
      return;
    }
    filtered.forEach(order => {
      const card = document.createElement("div");
      card.className = "order-card";
      if (selectedOrder && selectedOrder.id === order.id) card.classList.add("selected");

      const itemCount = order.items.reduce((s, i) => s + i.qty, 0);

      card.innerHTML = `
        <div class="order-meta">
          <strong>#${order.id}</strong>
          <span>${order.time || ""}</span>
        </div>
        <div class="order-bottom">
          <span>${order.customer || "Walk-in"}</span>
          <span class="status ${order.status.toLowerCase().replace(/\s+/g,"-")}">${order.status}</span>
        </div>
        <div class="order-request-note">${itemCount} item(s) · ₹${order.total ?? 0}</div>
      `;

      card.addEventListener("click", () => {
        selectedOrder = order;
        cart = order.items.map(it => ({
          id: it.id ?? it.name,
          name: it.name,
          price: it.price,
          qty: it.qty
        }));
        selectedPayment = order.payment || "Cash";
        syncPaymentUI();
        renderOrders();
        renderReceipt();
      });
      container.appendChild(card);
    });
  }

  // ---------- menu (from API) ----------
  function renderCategories() {
    const container = $("#categories"); if (!container) return;
    const cats = ["All", ...new Set(menu.map(m => m.category).filter(Boolean))];
    container.innerHTML = "";
    cats.forEach(cat => {
      const btn = document.createElement("button");
      btn.className = "category" + (selectedCategory === cat ? " active" : "");
      btn.dataset.category = cat;
      btn.innerHTML = `<span class="food-icon">${cat === "All" ? "🍱" : "🍽️"}</span><b>${cat}</b><i>›</i>`;
      btn.addEventListener("click", () => {
        selectedCategory = cat;
        renderCategories();
        renderMenu();
      });
      container.appendChild(btn);
    });
  }

  function renderMenu() {
    const container = $("#menuGrid"); if (!container) return;
    const q = ($("#searchInput")?.value || "").toLowerCase().trim();
    const filtered = menu.filter(item =>
      item.available !== false &&
      (selectedCategory === "All" || item.category === selectedCategory) &&
      (!q || item.name.toLowerCase().includes(q))
    );
    container.innerHTML = "";
    if (!filtered.length) {
      container.innerHTML = `<p class="empty-message">No menu items.</p>`;
      return;
    }
    filtered.forEach(item => {
      const card = document.createElement("div");
      card.className = "menu-item";
      card.innerHTML = `
        <div class="menu-emoji">${item.image || "🍽️"}</div>
        <div class="menu-info">
          <small>${item.category}</small>
          <strong>${item.name}</strong>
          <span class="menu-price">₹${item.price}</span>
        </div>
        <button class="add-mini" aria-label="Add ${item.name}">+</button>
      `;
      card.querySelector(".add-mini").addEventListener("click", () => addToCart(item));
      container.appendChild(card);
    });
  }

  // ---------- cart / receipt ----------
  function addToCart(item) {
    const found = cart.find(c => c.id === item.id);
    if (found) found.qty++;
    else cart.push({ id: item.id, name: item.name, price: item.price, qty: 1 });
    renderReceipt();
    showToast(`${item.name} added`);
  }

  function updateQty(id, delta) {
    const it = cart.find(c => c.id === id); if (!it) return;
    it.qty += delta;
    if (it.qty <= 0) cart = cart.filter(c => c.id !== id);
    renderReceipt();
  }

  function removeFromCart(id) {
    cart = cart.filter(c => c.id !== id);
    renderReceipt();
  }

  function renderReceipt() {
    const container = $("#receiptItems"); if (!container) return;
    container.innerHTML = "";
    let subtotal = 0, count = 0;

    cart.forEach(item => {
      const line = item.price * item.qty;
      subtotal += line; count += item.qty;

      const row = document.createElement("div");
      row.className = "receipt-item";
      row.innerHTML = `
        <div class="receipt-item-info">
          <strong>${item.name}</strong>
          <small>₹${item.price} each</small>
        </div>
        <div class="receipt-item-controls">
          <button class="qty-btn decrease">−</button>
          <span>${item.qty}</span>
          <button class="qty-btn increase">+</button>
          <button class="remove-btn remove">×</button>
        </div>
        <strong>₹${line.toFixed(2)}</strong>
      `;
      row.querySelector(".decrease").addEventListener("click", () => updateQty(item.id, -1));
      row.querySelector(".increase").addEventListener("click", () => updateQty(item.id,  1));
      row.querySelector(".remove").addEventListener("click", () => removeFromCart(item.id));
      container.appendChild(row);
    });

    const tax = subtotal * 0.05;
    const total = subtotal + tax;
    $("#itemCount").textContent = count;
    $("#subtotal").textContent  = `₹${subtotal.toFixed(2)}`;
    $("#tax").textContent       = `₹${tax.toFixed(2)}`;
    $("#total").textContent     = `₹${total.toFixed(2)}`;

    $("#receiptOrder").textContent    = selectedOrder ? `Order #${selectedOrder.id}` : "New Order";
    $("#receiptCustomer").textContent = selectedOrder ? selectedOrder.customer : "Walk-in Customer";
  }

  function syncPaymentUI() {
    $$(".payment-option").forEach(btn => {
      btn.classList.toggle("selected", btn.dataset.payment === selectedPayment);
    });
  }

  // ---------- secondary pages ----------
  function renderSecondary(page) {
    const heading = $("#secondaryHeading");
    const head    = $("#secondaryTableHead");
    const body    = $("#secondaryTable");
    const action  = $("#secondaryAction");
    const note    = $("#pageNote");
    if (!heading || !head || !body) return;

    heading.textContent = page;
    note.textContent = "";

    // ------- Orders -------
    if (page === "Orders") {
      action.style.display = "none";
      setStats([
        ["Total Orders", orders.length],
        ["In Progress",  orders.filter(o => o.status === "Preparing").length],
        ["Ready",        orders.filter(o => o.status === "Ready").length]
      ]);
      head.innerHTML = `<th>Order</th><th>Customer</th><th>Status</th><th>Total</th><th>Action</th>`;

      body.innerHTML = orders.map(o => {
        const nextStatus = nextStatusFor(o.status);

        const fallbackLabel = {
          "Ready": "Waiting for delivery partner",
          "Out for delivery": "With delivery partner",
          "Delivered": "Delivered",
          "Cancelled": "Cancelled"
        }[o.status] || o.status;

        return `
          <tr>
            <td>#${o.id}<br><small class="table-subtext">${o.time || ""}</small></td>
            <td>${o.customer}</td>
            <td>${o.status}</td>
            <td>₹${Number(o.total ?? 0).toFixed(2)}</td>
            <td>
              ${nextStatus
                ? `<button class="table-action advance-order status-action status-${nextStatus.toLowerCase().replace(/\s+/g, "-")}"
                    data-id="${o.id}"
                    data-next="${nextStatus}">
                    → ${OWNER_ACTION_LABELS[nextStatus]}
                  </button>`
                : `<span class="completed-label">${fallbackLabel}</span>`}
            </td>
          </tr>`;
      }).join("") || `<tr><td colspan="5" class="empty-table">No orders.</td></tr>`;

      body.querySelectorAll(".advance-order").forEach(btn => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.id;
          const next = btn.dataset.next;

          btn.disabled = true;

          try {
            await api.patch(`/orders/${encodeURIComponent(id)}/status`, {
              status: next
            });

            await loadData();
            renderSecondary(page);
            renderOrders();
            updateFilterCounts();
            updateNotificationBadge();

            showToast(`Order #${id} updated successfully.`);
          } catch (error) {
            console.error("Order status update failed:", error);
            btn.disabled = false;
            showToast(error.message || "Could not update order status.");
          }
        });
      });

      return;
    }

    // ------- Menu Management -------
    if (page === "Menu Management") {
      action.style.display = "";
      setStats([
        ["Total Items",    menu.length],
        ["Categories",     new Set(menu.map(m => m.category)).size],
        ["Available",      menu.filter(m => m.available !== false).length]
      ]);
      head.innerHTML = `<th>Item</th><th>Category</th><th>Price</th><th>Status</th><th>Action</th>`;
      body.innerHTML = menu.map(m => `
        <tr>
          <td>${m.name}</td>
          <td>${m.category}</td>
          <td>₹${m.price}</td>
          <td>${m.available !== false ? "Available" : "Hidden"}</td>
          <td>
            <button class="table-action toggle-avail" data-id="${m.id}">${m.available !== false ? "Hide" : "Show"}</button>
            <button class="table-action delete-item" data-id="${m.id}">Delete</button>
          </td>
        </tr>
      `).join("") || `<tr><td colspan="5" class="empty-table">No menu items.</td></tr>`;
      body.querySelectorAll(".toggle-avail").forEach(btn => {
        btn.addEventListener("click", async () => {
          try {
            const id = Number(btn.dataset.id);
            const item = menu.find(m => m.id === id);
            if (!item) return;

            await api.patch(`/menu-items/${id}`, {
              is_available: !item.is_available
            });

            await loadData();
            renderSecondary("Menu Management");
            renderCategories();
            renderMenu();
            showToast("Menu availability updated.");
          } catch (error) {
            console.error(error);
            showToast(error.message || "Update failed.");
          }
        });
      });

      body.querySelectorAll(".delete-item").forEach(btn => {
        btn.addEventListener("click", async () => {
          if (!confirm("Delete this menu item?")) return;

          try {
            const id = Number(btn.dataset.id);
            await api.delete(`/menu-items/${id}`);

            await loadData();
            renderSecondary("Menu Management");
            renderCategories();
            renderMenu();
            showToast("Menu item deleted.");
          } catch (error) {
            console.error(error);
            showToast(error.message || "Delete failed.");
          }
        });
      });

      if (!action.dataset.bound) {
        action.dataset.bound = "1";

        action.addEventListener("click", async () => {
          if (currentPage !== "Menu Management") return;

          try {
            if (!activeRestaurantId) {
              throw new Error("No restaurant linked to this owner.");
            }

            const name = prompt("Item name:");
            if (!name?.trim()) return;

            const category = prompt("Category:") || "Other";
            const price = Number(prompt("Price:"));

            if (!Number.isFinite(price) || price <= 0) {
              throw new Error("Enter a valid price.");
            }

            const response = await api.post(
              `/restaurants/${activeRestaurantId}/menu-items`,
              {
                name: name.trim(),
                description: category.trim(),
                price,
                image_url: null,
                is_veg: true,
                is_available: true
              }
            );

            if (!response?.data?.id) {
              throw new Error("Menu item was not confirmed by the server.");
            }

            await loadData();
            renderSecondary("Menu Management");
            renderCategories();
            renderMenu();
            showToast("Menu item saved.");
          } catch (error) {
            console.error("Menu save failed:", error);
            showToast(error.message || "Menu save failed.");
          }
        });
      }

      return;
    }
    // ------- Cooking Requests -------
    if (page === "Cooking Requests") {
      action.style.display = "none";
      const reqs = getCookingRequests();
      setStats([
        ["Pending Requests", reqs.length],
        ["Orders in Kitchen", orders.filter(o => ["New","Preparing"].includes(o.status)).length],
        ["Ready", orders.filter(o => o.status === "Ready").length]
      ]);
      head.innerHTML = `<th>Order</th><th>Customer</th><th>Item</th><th>Instruction</th><th>Status</th>`;
      body.innerHTML = reqs.map(r => `
        <tr>
          <td>#${r.orderId}</td>
          <td>${r.customer}</td>
          <td>${r.item}</td>
          <td class="instruction-cell">${r.instruction}</td>
          <td>${r.status}</td>
        </tr>
      `).join("") || `<tr><td colspan="5" class="empty-table">No cooking requests.</td></tr>`;
      return;
    }

    // ------- Offers & Discounts -------
    if (page === "Offers & Discounts") {
      action.style.display = "none";
      setStats([["Active Offers", 2], ["Total Offers", 2], ["Expired", 0]]);
      head.innerHTML = `<th>Offer</th><th>Discount</th><th>Status</th>`;
      body.innerHTML = `
        <tr><td>Welcome Offer</td><td>10%</td><td>Active</td></tr>
        <tr><td>Weekend Special</td><td>15%</td><td>Active</td></tr>`;
      note.textContent = "Connect to backend to manage offers.";
      return;
    }

    // ------- Earnings / Payouts -------
    if (page === "Earnings / Payouts") {
      action.style.display = "none";
      const delivered = orders.filter(o => o.status === "Delivered");
      const total = delivered.reduce((s, o) => s + (o.total || 0), 0);
      setStats([
        ["Total Earnings", `₹${total.toFixed(2)}`],
        ["Delivered Orders", delivered.length],
        ["Pending Payouts", "₹0.00"]
      ]);
      head.innerHTML = `<th>Order</th><th>Customer</th><th>Amount</th><th>Status</th>`;
      body.innerHTML = delivered.map(o => `
        <tr><td>#${o.id}</td><td>${o.customer}</td><td>₹${(o.total||0).toFixed(2)}</td><td>${o.status}</td></tr>
      `).join("") || `<tr><td colspan="4" class="empty-table">No delivered orders yet.</td></tr>`;
      return;
    }
  }

  function setStats(pairs) {
    const ids = ["One","Two","Three"];
    pairs.forEach((pair, i) => {
      const [label, val] = pair;
      const l = $("#statLabel" + ids[i]); if (l) l.textContent = label;
      const v = $("#stat" + ids[i]);      if (v) v.textContent = val;
    });
  }

  function nextStatusFor(current) {
  return OWNER_NEXT_STATUS[current] || null;
}

  // ---------- page navigation ----------
  function navigateTo(page) {
    currentPage = page;
    const dash = $("#dashboardPage");
    const sec  = $("#secondaryPage");
    $$(".nav-link").forEach(l => l.classList.toggle("active", l.dataset.page === page));
    if (page === "Dashboard") {
      dash.classList.remove("hidden");
      sec.classList.add("hidden");
      renderAll();
    } else {
      dash.classList.add("hidden");
      sec.classList.remove("hidden");
      renderSecondary(page);
    }
    $("#sidebar")?.classList.remove("open");
  }

  // ---------- render all ----------
  function renderAll() {
    loadData();
    renderCategories();
    renderOrders();
    renderMenu();
    renderReceipt();
    updateFilterCounts();
    updateNotificationBadge();
  }

  // ---------- event wiring ----------
  function wireEvents() {
    $$(".nav-link").forEach(link =>
      link.addEventListener("click", () => navigateTo(link.dataset.page))
    );

    $$("#orderFilters .filter-chip").forEach(chip => {
      chip.addEventListener("click", () => {
        $$("#orderFilters .filter-chip").forEach(c => c.classList.remove("active"));
        chip.classList.add("active");
        selectedFilter = chip.dataset.filter;
        renderOrders();
      });
    });

    $$(".payment-option").forEach(btn => {
      btn.addEventListener("click", () => {
        selectedPayment = btn.dataset.payment;
        syncPaymentUI();
      });
    });

    $("#placeOrderBtn")?.addEventListener("click", () => {
      if (!cart.length) { showToast("No items to confirm"); return; }
      if (selectedOrder) {
        // Update existing order with any added/removed items
        const t = API.calcTotal(cart);
        API.updateOrder(selectedOrder.id, {
          items: cart, payment: selectedPayment,
          subtotal: t.subtotal, tax: t.tax, total: t.total,
          status: "Preparing"
        });
        showToast(`Order #${selectedOrder.id} confirmed`);
      } else {
        // New walk-in order
        const t = API.calcTotal(cart);
        const order = {
          id: API.newOrderId(),
          customer: "Walk-in Customer",
          phone: "", address: "",
          time: new Date().toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"}),
          status: "New", type: "Dine In",
          instructions: "", payment: selectedPayment,
          items: cart, ...t
        };
        API.addOrder(order);
        selectedOrder = order;
        showToast(`Order #${order.id} created`);
      }
      cart = [];
      loadData();
      renderAll();
    });

    $("#printBtn")?.addEventListener("click", () => window.print());

    $("#searchInput")?.addEventListener("input", renderMenu);

    $("#notificationBtn")?.addEventListener("click", () => {
      navigateTo("Cooking Requests");
    });

    $("#profileBtn")?.addEventListener("click", () => {
      window.location.href = "profile.html";
    });
    try {
      const u = JSON.parse(localStorage.getItem((window.CONFIG && CONFIG.USER_KEY) || "fh_user") || "null");
      if (u && u.name) {
        const nameEl = $("#ownerName");
        const avEl = $("#ownerAvatar");
        if (nameEl) nameEl.textContent = u.name;
        if (avEl) avEl.textContent = u.name.trim().split(/\s+/).map(p => p[0]).join("").slice(0, 2).toUpperCase() || "OW";
      }
    } catch (_) {}

    $("#mobileMenu")?.addEventListener("click", () =>
      $("#sidebar")?.classList.toggle("open")
    );

    // scroll arrows
    addScroll("#orderPrev", "#orderCards", -1);
    addScroll("#orderNext", "#orderCards",  1);
    addScroll("#menuPrev",  "#menuGrid",    -1);
    addScroll("#menuNext",  "#menuGrid",     1);

    // live cross-tab refresh
    window.addEventListener("storage", e => {
      if (e.key === "twiggy_orders" || e.key === "twiggy_menu") {
        loadData();
        if (currentPage === "Dashboard") renderAll();
        else renderSecondary(currentPage);
      }
    });
    window.addEventListener("twiggy:orders-changed", () => {
      if (currentPage === "Dashboard") renderAll();
      else renderSecondary(currentPage);
    });
    window.addEventListener("twiggy:menu-changed", () => {
      loadData();
      renderCategories(); renderMenu();
      if (currentPage === "Menu Management") renderSecondary("Menu Management");
    });
  }

  function addScroll(btnSel, containerSel, dir) {
    const b = $(btnSel), c = $(containerSel);
    if (!b || !c) return;
    b.addEventListener("click", () => c.scrollBy({ left: dir * 250, behavior: "smooth" }));
  }

  // ---------- boot ----------
  document.addEventListener("DOMContentLoaded", () => {
    wireEvents();
    renderAll();
  });

})();
