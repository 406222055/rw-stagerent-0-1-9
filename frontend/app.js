const state = {
  inventory: [],
  orders: [],
  dashboard: {},
  blacklist: [],
};

const statusText = {
  reserved: "待出库",
  outbound: "已出库",
  returned: "待结算",
  settled: "已结算",
  canceled: "已取消",
};

const money = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });

document.addEventListener("DOMContentLoaded", () => {
  const start = new Date();
  const end = new Date();
  end.setDate(end.getDate() + 2);
  document.querySelector("[name=startDate]").valueAsDate = start;
  document.querySelector("[name=endDate]").valueAsDate = end;
  document.getElementById("refreshBtn").addEventListener("click", loadOverview);
  document.getElementById("statusFilter").addEventListener("change", renderOrders);
  document.getElementById("blacklistFilter").addEventListener("change", renderBlacklist);
  document.getElementById("orderForm").addEventListener("submit", createOrder);
  document.getElementById("blacklistForm").addEventListener("submit", addBlacklist);
  document.querySelectorAll(".tab").forEach(tab => {
    tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  });
  loadOverview();
});

function switchTab(tabName) {
  document.querySelectorAll(".tab").forEach(tab => {
    tab.classList.toggle("active", tab.dataset.tab === tabName);
  });
  document.getElementById("tab-orders").hidden = tabName !== "orders";
  document.getElementById("tab-blacklist").hidden = tabName !== "blacklist";
  if (tabName === "blacklist") {
    renderBlacklist();
  }
}

async function loadOverview() {
  const data = await request("/api/overview");
  state.inventory = data.inventory;
  state.orders = data.orders;
  state.dashboard = data.dashboard;
  state.blacklist = data.blacklist || [];
  renderMetrics();
  renderInventoryPicker();
  renderOrders();
  renderBlacklist();
}

function renderMetrics() {
  const metrics = [
    ["进行中订单", state.dashboard.activeOrders || 0],
    ["待结算订单", state.dashboard.toSettle || 0],
    ["应收金额", money.format(state.dashboard.monthlyDue || 0)],
    ["占用押金", money.format(state.dashboard.depositHeld || 0)],
  ];
  document.getElementById("metrics").innerHTML = metrics.map(([label, value]) => `
    <article class="metric"><span>${label}</span><strong>${value}</strong></article>
  `).join("");
}

function renderInventoryPicker() {
  document.getElementById("inventoryPicker").innerHTML = state.inventory.map(item => `
    <div class="equip-row">
      <div>
        <strong>${item.name}</strong>
        <small>可用 ${item.available}/${item.stock}，日租 ${money.format(item.dailyRate)}</small>
      </div>
      <input type="number" min="0" max="${item.available}" value="0" data-equipment="${item.id}" aria-label="${item.name} 数量">
    </div>
  `).join("");
}

function renderOrders() {
  const filter = document.getElementById("statusFilter").value;
  const orders = filter ? state.orders.filter(order => order.status === filter) : state.orders;
  document.getElementById("orders").innerHTML = orders.map(order => {
    const items = order.lines.map(line => {
      const equipment = state.inventory.find(item => item.id === line.equipmentId);
      return `<li>${equipment ? equipment.name : line.equipmentId} × ${line.quantity}</li>`;
    }).join("");
    const events = order.events.slice(-4).reverse().map(event => `<li>${event.action}：${event.note}</li>`).join("");
    return `
      <article class="order">
        <div class="order-head">
          <div>
            <h3>${order.id} · ${order.clientName}</h3>
            <p>${order.eventName}｜${order.startDate} 至 ${order.endDate}</p>
          </div>
          <span class="status">${statusText[order.status] || order.status}</span>
        </div>
        <div class="summary">
          <div><span>应收</span><strong>${money.format(order.payableAmount)}</strong></div>
          <div><span>押金</span><strong>${money.format(order.deposit)}</strong></div>
          <div><span>损耗</span><strong>${money.format(order.damageFee)}</strong></div>
          <div><span>退还</span><strong>${money.format(order.refundAmount)}</strong></div>
        </div>
        <ul class="items">${items}</ul>
        <ul class="events">${events}</ul>
        <div class="actions">${renderActions(order)}</div>
      </article>
    `;
  }).join("") || `<p>没有符合条件的订单。</p>`;
}

function renderActions(order) {
  const actions = [];
  if (order.status === "reserved") {
    actions.push(`<button class="secondary" onclick="outbound('${order.id}')">确认出库</button>`);
    actions.push(`<button class="danger" onclick="cancelOrder('${order.id}')">取消订单</button>`);
  }
  if (order.status === "outbound") {
    actions.push(`<button class="secondary" onclick="returnOrder('${order.id}')">登记归还</button>`);
    actions.push(`<button class="danger" onclick="cancelOrder('${order.id}')">取消并回滚库存</button>`);
  }
  if (order.status === "returned") {
    actions.push(`<button class="primary" onclick="settleOrder('${order.id}')">完成结算</button>`);
  }
  return actions.join("");
}

async function createOrder(event) {
  event.preventDefault();
  const errorBox = document.getElementById("orderFormError");
  errorBox.hidden = true;
  const form = new FormData(event.currentTarget);
  const lines = [...document.querySelectorAll("[data-equipment]")]
    .map(input => ({ equipmentId: input.dataset.equipment, quantity: Number(input.value) }))
    .filter(line => line.quantity > 0);
  try {
    await request("/api/orders", {
      method: "POST",
      body: JSON.stringify({
        clientName: form.get("clientName"),
        eventName: form.get("eventName"),
        startDate: form.get("startDate"),
        endDate: form.get("endDate"),
        deposit: Number(form.get("deposit")),
        transportFee: Number(form.get("transportFee")),
        setupFee: Number(form.get("setupFee")),
        discount: Number(form.get("discount")),
        lines,
      }),
    });
    toast("订单已创建，刷新后仍会保留。");
    event.currentTarget.reset();
    loadOverview();
  } catch (err) {
    if (err.data && err.data.blacklisted) {
      showBlacklistBlockedError(err.data);
    }
  }
}

function showBlacklistBlockedError(data) {
  const errorBox = document.getElementById("orderFormError");
  errorBox.innerHTML = `
    <div class="blocked-detail">
      <strong>⛔ 客户已被拦截</strong>
      <p><b>客户名称：</b>${data.clientName}</p>
      <p><b>拦截原因：</b>${data.reason}</p>
      ${data.sourceOrder ? `<p><b>来源订单：</b>${data.sourceOrder}</p>` : ""}
      <p class="blocked-tip">如需继续下单，请先在「客户黑名单」中解除该客户。</p>
    </div>
  `;
  errorBox.hidden = false;
  errorBox.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function outbound(id) {
  await request(`/api/orders/${id}/outbound`, { method: "POST" });
  toast("已出库，库存已扣减。");
  loadOverview();
}

async function returnOrder(id) {
  const order = state.orders.find(item => item.id === id);
  const damaged = [];
  for (const line of order.lines) {
    const equipment = state.inventory.find(item => item.id === line.equipmentId);
    const value = prompt(`${equipment ? equipment.name : line.equipmentId} 损坏数量，订单数量 ${line.quantity}`, "0");
    const quantity = Number(value || 0);
    if (quantity > 0) damaged.push({ equipmentId: line.equipmentId, quantity });
  }
  const actualReturn = prompt("实际归还日期，晚于结束日期会产生逾期费", new Date().toISOString().slice(0, 10));
  await request(`/api/orders/${id}/return`, {
    method: "POST",
    body: JSON.stringify({ damagedItems: damaged, actualReturn, note: "前端登记归还" }),
  });
  toast("归还已登记，库存已恢复并重算损耗/逾期。");
  loadOverview();
}

async function settleOrder(id) {
  const note = prompt("结算备注", "财务确认应收和押金退还");
  await request(`/api/orders/${id}/settle`, { method: "POST", body: JSON.stringify({ note }) });
  toast("订单已结算。");
  loadOverview();
}

async function cancelOrder(id) {
  const fee = Number(prompt("取消费，不能超过押金", "300") || 0);
  const reason = prompt("取消原因", "客户调整活动计划");
  await request(`/api/orders/${id}/cancel`, { method: "POST", body: JSON.stringify({ fee, reason }) });
  toast("订单已取消，已出库订单会恢复库存。");
  loadOverview();
}

function renderBlacklist() {
  const filter = document.getElementById("blacklistFilter").value;
  let list = state.blacklist;
  if (filter === "active") list = list.filter(item => item.active);
  if (filter === "released") list = list.filter(item => !item.active);
  document.getElementById("blacklistRecords").innerHTML = list.map(item => `
    <article class="blacklist-item ${item.active ? "active" : "released"}">
      <div class="blacklist-head">
        <div>
          <h3>${item.clientName}</h3>
          <p class="bl-id">${item.id}</p>
        </div>
        <span class="status bl-status ${item.active ? "active" : "released"}">
          ${item.active ? "生效中" : "已解除"}
        </span>
      </div>
      <div class="bl-info">
        <p><b>拦截原因：</b>${item.reason}</p>
        ${item.sourceOrder ? `<p><b>来源订单：</b>${item.sourceOrder}</p>` : ""}
        <p class="bl-time"><b>加入时间：</b>${formatTime(item.createdAt)}</p>
      </div>
      ${item.active ? "" : `
        <div class="bl-info bl-release">
          <p><b>解除原因：</b>${item.releaseReason}</p>
          <p class="bl-time"><b>解除时间：</b>${formatTime(item.releasedAt)}</p>
        </div>
      `}
      ${item.active ? `
        <div class="actions">
          <button class="secondary" onclick="releaseBlacklist('${item.id}')">解除黑名单</button>
        </div>
      ` : ""}
    </article>
  `).join("") || `<p>没有符合条件的黑名单记录。</p>`;
}

function formatTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  return d.toLocaleString("zh-CN", { hour12: false });
}

async function addBlacklist(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  await request("/api/blacklist", {
    method: "POST",
    body: JSON.stringify({
      clientName: form.get("clientName"),
      reason: form.get("reason"),
      sourceOrder: form.get("sourceOrder"),
    }),
  });
  toast("已加入黑名单。");
  event.currentTarget.reset();
  loadOverview();
}

async function releaseBlacklist(id) {
  const reason = prompt("解除黑名单原因", "客户已赔偿损失，信用恢复");
  if (!reason) return;
  await request(`/api/blacklist/${id}/release`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
  toast("已解除黑名单，该客户可重新下单。");
  loadOverview();
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) {
    if (!data.blacklisted) {
      toast(data.error || "请求失败");
    }
    throw { message: data.error || "request failed", data };
  }
  return data;
}

function toast(message) {
  const box = document.getElementById("toast");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 2600);
}
