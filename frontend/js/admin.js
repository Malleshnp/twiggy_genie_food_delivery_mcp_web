/**
 * Twiggy Genie — admin dashboard: KPIs, 7-day revenue chart, orders, users.
 */
'use strict';

async function initAdmin() {
  if (!requireAuth(['admin'])) return;
  const { data } = await api.get('/admin/stats');
  const root = $('#adminRoot');

  const maxRev = Math.max(...data.last7.map((d) => d.revenue), 1);

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi card"><span class="kpi-num">${data.kpis.revenue ? formatINR(data.kpis.revenue) : '₹0'}</span><span class="muted">Total revenue</span></div>
      <div class="kpi card"><span class="kpi-num">${data.kpis.orders}</span><span class="muted">Total orders</span></div>
      <div class="kpi card"><span class="kpi-num">${data.kpis.activeOrders}</span><span class="muted">Active orders</span></div>
      <div class="kpi card"><span class="kpi-num">${data.kpis.users}</span><span class="muted">Registered users</span></div>
      <div class="kpi card"><span class="kpi-num">${data.kpis.restaurants}</span><span class="muted">Restaurants</span></div>
    </div>

    <div class="dash-grid">
      <section class="card">
        <h3>Revenue — last 7 days</h3>
        <div class="bar-chart" role="img" aria-label="Bar chart of daily revenue for the last 7 days">
          ${data.last7.map((d) => `
            <div class="bar-col" title="${esc(d.label)}: ${formatINR(d.revenue)}">
              <div class="bar" style="height:${Math.round(d.revenue / maxRev * 100)}%"></div>
              <small>${esc(d.label)}</small>
            </div>`).join('')}
        </div>
        <h4 style="margin-top:1.25rem">Orders by status</h4>
        <div class="chip-row">
          ${Object.entries(data.byStatus).map(([s, n]) => `<span class="badge status-${esc(s.toLowerCase())}">${STATUS_LABEL[s] || s}: ${n}</span>`).join('') || '<span class="muted">No orders yet</span>'}
        </div>
      </section>

      <section class="card">
        <h3>Top restaurants</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>Restaurant</th><th>Cuisines</th><th>Rating</th><th>Orders</th></tr></thead>
          <tbody>
            ${data.topRestaurants.map((r) => `
              <tr><td><strong>${esc(r.name)}</strong><br><small class="muted">${esc(r.area)}</small></td>
              <td class="muted">${esc(r.cuisines.slice(0, 2).join(', '))}</td>
              <td>${ratingPill(r.rating)}</td>
              <td>${r.orderCount}</td></tr>`).join('')}
          </tbody>
        </table></div>
      </section>
    </div>

    <section class="card">
      <h3>Recent orders</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Order</th><th>Customer</th><th>Restaurant</th><th>Items</th><th>Total</th><th>Status</th></tr></thead>
        <tbody id="adminOrdersBody">
          ${data.orders.map((o) => `
            <tr>
              <td>#${esc(o.id.slice(-8).toUpperCase())}<br><small class="muted">${formatDate(o.createdAt)}</small></td>
              <td>${esc(data.users.find((u) => u.id === o.userId)?.name || o.userId)}</td>
              <td>${esc(o.restaurantId)}</td>
              <td class="muted">${o.items.reduce((s, i) => s + i.qty, 0)} items</td>
              <td>${formatINR(o.total)}</td>
              <td><span class="status-badge status-${esc(o.status.toLowerCase())}">${STATUS_LABEL[o.status] || o.status}</span></td>
            </tr>`).join('') || '<tr><td colspan="6" class="muted">No orders yet.</td></tr>'}
        </tbody>
      </table></div>
    </section>

    <section class="card">
      <h3>User management</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>User</th><th>Role</th><th>Phone</th><th>Joined</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${data.users.map((u) => `
            <tr>
              <td><strong>${esc(u.name)}</strong><br><small class="muted">${esc(u.email)}</small></td>
              <td><span class="badge badge-grey">${esc(u.role.replace(/_/g, ' '))}</span></td>
              <td class="muted">${esc(u.phone)}</td>
              <td class="muted">${formatDate(u.createdAt)}</td>
              <td>${u.active === false ? '<span class="badge badge-red">Disabled</span>' : '<span class="badge badge-green">Active</span>'}</td>
              <td>${u.role !== 'admin' ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-user="${esc(u.id)}" data-active="${u.active !== false}">${u.active === false ? 'Enable' : 'Disable'}</button>` : '<span class="muted">—</span>'}</td>
            </tr>`).join('')}
        </tbody>
      </table></div>
    </section>`;

  $$('[data-toggle-user]').forEach((b) => b.addEventListener('click', async () => {
    const active = b.dataset.active !== 'true';
    try {
      await api.patch('/admin/users/' + b.dataset.toggleUser, { active });
      toast(active ? 'User enabled.' : 'User disabled.', 'success');
      initAdmin();
    } catch (e) { toast(e.message, 'error'); }
  }));
}
