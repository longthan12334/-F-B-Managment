// =============================================================================
//  API client — gọn, có refresh-token & support cho POS + Admin
//
//  Envelope:
//     success: { success:true, data, message?, meta? }
//     fail   : { success:false, message, error:{ code, details? } }
//
//  Auto-refresh: 401 + TOKEN_EXPIRED → POST /auth/refresh → retry 1 lần.
//                Nếu refresh cũng hỏng → AuthEvents.emit('session-expired').
// =============================================================================
const ORIGIN_API = '/api';
const FALLBACK_API = 'http://localhost:3000/api';
const API_BASE =
  typeof window !== 'undefined' &&
  (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    ? ORIGIN_API
    : FALLBACK_API;

const TOKEN_KEY   = 'rm_token';
const REFRESH_KEY = 'rm_refresh';
const USER_KEY    = 'rm_user';

export const tokenStore = {
  get token()    { return localStorage.getItem(TOKEN_KEY); },
  set token(t)   { t ? localStorage.setItem(TOKEN_KEY, t)   : localStorage.removeItem(TOKEN_KEY); },
  get refresh()  { return localStorage.getItem(REFRESH_KEY); },
  set refresh(t) { t ? localStorage.setItem(REFRESH_KEY, t) : localStorage.removeItem(REFRESH_KEY); },
  get user()     { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; } },
  set user(u)    { u ? localStorage.setItem(USER_KEY, JSON.stringify(u))     : localStorage.removeItem(USER_KEY); },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_KEY);
    localStorage.removeItem(USER_KEY);
  },
};

// Pub/sub đơn giản — AuthContext lắng nghe để force-logout khi refresh hỏng.
const _listeners = { 'session-expired': [] };
export const AuthEvents = {
  on(ev, fn)  { (_listeners[ev] = _listeners[ev] || []).push(fn); return () => AuthEvents.off(ev, fn); },
  off(ev, fn) { if (_listeners[ev]) _listeners[ev] = _listeners[ev].filter(f => f !== fn); },
  emit(ev, p) { (_listeners[ev] || []).forEach(fn => { try { fn(p); } catch (_) {} }); },
};

// Sơ đồ bàn: API v3 trả state / current_amount / minutes_occupied / current_order_id,
// còn các màn hình (CashierTables, WaiterTables, TableContextMenu, CashierDetail)
// đọc status / spent / mins / open_order_id. Chuyển đổi tại đây để mọi nơi
// gọi listTables đều nhận đúng tên trường (T12-H1).
export const toTableVM = (t) => ({ ...t,
  status: t.is_active === false ? 'inactive'
        : t.state === 'awaiting_payment' ? 'pay'
        : ['ordering', 'serving'].includes(t.state) ? 'busy' : 'empty',
  spent: t.current_amount, mins: t.minutes_occupied, open_order_id: t.current_order_id });

let _refreshing = null;

/** true nếu refresh token trong localStorage đã được tab khác thay (chờ tối đa 3 giây khi server báo REFRESH_ROTATED). */
async function _otherTabRotated(usedToken, code) {
  const changed = () => Boolean(tokenStore.refresh) && tokenStore.refresh !== usedToken;
  if (changed()) return true;
  if (code !== 'REFRESH_ROTATED') return false;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (changed()) return true;
  }
  return false;
}

async function _doRefresh() {
  if (_refreshing) return _refreshing;
  const rt = tokenStore.refresh;
  if (!rt) return false;
  _refreshing = (async () => {
    try {
      const res = await fetch(API_BASE + '/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rt }),
      });
      const text = await res.text();
      let json; try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
      if (!res.ok || json.success === false) {
        // Tab khác cùng làm mới bằng token này và đã thắng (server trả
        // REFRESH_ROTATED, T12-H5): chờ tab đó lưu token mới vào localStorage
        // rồi dùng luôn, KHÔNG xoá — xoá sẽ đăng xuất cả tab vừa làm mới xong.
        if (await _otherTabRotated(rt, json.error && json.error.code)) return true;
        tokenStore.clear();
        AuthEvents.emit('session-expired', { reason: (json.error && json.error.code) || 'REFRESH_FAILED' });
        return false;
      }
      const d = json.data || {};
      if (d.token)         tokenStore.token   = d.token;
      if (d.refresh_token) tokenStore.refresh = d.refresh_token;
      if (d.user)          tokenStore.user    = d.user;
      return true;
    } catch {
      tokenStore.clear();
      AuthEvents.emit('session-expired', { reason: 'NETWORK_ERROR' });
      return false;
    } finally { _refreshing = null; }
  })();
  return _refreshing;
}

async function request(path, opts = {}) {
  const { method = 'GET', body, query, headers, isForm, full = false, _retry = false } = opts;

  let url = API_BASE + path;
  if (query) {
    const qs = new URLSearchParams(
      Object.entries(query).filter(([_, v]) => v !== undefined && v !== null && v !== '')
    ).toString();
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  const reqOpts = { method, headers: { ...(headers || {}) } };
  if (tokenStore.token) reqOpts.headers['Authorization'] = 'Bearer ' + tokenStore.token;
  if (body !== undefined) {
    if (isForm) reqOpts.body = body;
    else { reqOpts.headers['Content-Type'] = 'application/json'; reqOpts.body = JSON.stringify(body); }
  }

  let res, text, json;
  try {
    res  = await fetch(url, reqOpts);
    text = await res.text();
  } catch (e) {
    const err = new Error('Không thể kết nối tới server');
    err.code = 'NETWORK_ERROR';
    throw err;
  }
  try { json = text ? JSON.parse(text) : {}; }
  catch { json = { success: false, message: text || `HTTP ${res.status}` }; }

  if (!res.ok || json.success === false) {
    const err = new Error((json && json.message) || `HTTP ${res.status}`);
    err.status  = res.status;
    err.code    = (json && json.error && json.error.code) || `HTTP_${res.status}`;
    err.details = json && json.error && json.error.details;

    const isAuthErr = err.status === 401 &&
      (err.code === 'TOKEN_EXPIRED' || err.code === 'INVALID_TOKEN' || err.code === 'jwt expired');
    if (isAuthErr && !_retry && tokenStore.refresh && path !== '/auth/refresh') {
      const ok = await _doRefresh();
      if (ok) return request(path, { ...opts, _retry: true });
    }
    if (err.status === 401) tokenStore.clear();
    throw err;
  }
  // full: trả cả meta (phân trang) thay vì chỉ data
  return full ? { data: json.data, meta: json.meta || null } : json.data;
}

/** Một trang danh sách: { items, meta: { total, page, limit, pages } } (T12-H8). */
async function requestPage(path, query) {
  const { data, meta } = await request(path, { query, full: true });
  return { items: data || [], meta: meta || { total: (data || []).length, page: 1, limit: (data || []).length, pages: 1 } };
}

/**
 * Đọc HẾT các trang của một danh sách — cho màn vận hành (đơn đang mở, hoá đơn
 * hôm nay, đặt bàn trong ngày) vốn không được thiếu dòng nào (T12-H8).
 */
async function requestAll(path, query = {}, pageSize = 200) {
  const seen = new Map();
  let page = 1; let pages = 1;
  do {
    const { items, meta } = await requestPage(path, { ...query, page, limit: pageSize });
    items.forEach((x) => seen.set(x.id ?? `${page}:${seen.size}`, x));
    pages = meta.pages || 1;
    page += 1;
  } while (page <= pages);
  return [...seen.values()];
}

export const Api = {
  base: API_BASE,
  request,

  // ─── Auth ────────────────────────────────────────────────────────────
  login: async (username, password) => {
    const data = await request('/auth/login', { method: 'POST', body: { username, password } });
    if (data?.token)         tokenStore.token   = data.token;
    if (data?.refresh_token) tokenStore.refresh = data.refresh_token;
    if (data?.user)          tokenStore.user    = data.user;
    return data;
  },
  refresh: () => _doRefresh(),
  me:      () => request('/auth/me'),
  // T12-M15: phải gửi refresh_token thì server mới thu hồi được nó; nếu không,
  // ai giữ bản sao token vẫn refresh được tới 30 ngày sau khi đã đăng xuất.
  logout: async () => {
    const sent = tokenStore.refresh;
    await request('/auth/logout', { method: 'POST', body: { refresh_token: sent || undefined } }).catch(() => {});
    // Access token hết hạn → request() tự refresh (token cũ bị xoay thành token mới)
    // rồi gửi lại đúng body cũ → token mới chưa bị thu hồi: thu hồi nốt.
    const rotated = tokenStore.refresh;
    if (rotated && rotated !== sent) {
      await request('/auth/logout', { method: 'POST', body: { refresh_token: rotated } }).catch(() => {});
    }
  },

  // ─── Users (admin) ───────────────────────────────────────────────────
  listUsers:  (q)        => request('/users', { query: q }),
  createUser: (data)     => request('/users', { method: 'POST', body: data }),
  updateUser: (id, data) => request('/users/' + id, { method: 'PUT', body: data }),
  resetPwd:   (id, password) => request('/users/' + id + '/password', { method: 'PUT', body: { password } }),
  deleteUser: (id)       => request('/users/' + id, { method: 'DELETE' }),

  // ─── Menu ────────────────────────────────────────────────────────────
  listCategories:  ()             => request('/menu/categories'),
  listMenu:        (q)            => request('/menu', { query: q }),
  getMenuItem:     (id)           => request('/menu/' + id),
  createMenuItem:  (formData)     => request('/menu',          { method: 'POST', body: formData, isForm: true }),
  updateMenuItem:  (id, formData) => request('/menu/' + id,    { method: 'PUT',  body: formData, isForm: true }),
  deleteMenuItem:  (id)           => request('/menu/' + id,    { method: 'DELETE' }),

  // ─── Tables ──────────────────────────────────────────────────────────
  listTables:    async (q) => ((await request('/tables', { query: q })) || []).map(toTableVM),
  createTable:   (data)    => request('/tables', { method: 'POST', body: data }),
  updateTable:   (id, d)   => request('/tables/' + id, { method: 'PUT', body: d }),
  deleteTable:   (id)      => request('/tables/' + id, { method: 'DELETE' }),
  setTableActive:(id, on)  => request('/tables/' + id + '/active', { method: 'PATCH', body: { is_active: !!on } }),
  listZones:     ()        => request('/tables/zones'),
  // Dữ liệu in mã QR của bàn: { table_code, qr_slug, order_path }
  tableQr:       (id)      => request('/tables/' + id + '/qr'),
  // Cấp mã QR mới (mã cũ lập tức vô hiệu)
  rotateTableQr: (id)      => request('/tables/' + id + '/rotate-qr', { method: 'POST' }),
  // Dọn bàn nay thuộc module ordering (ghi vào bảng orders) — xem báo cáo mục 5.3
  clearTable:    (id, r)   => request('/orders/clear-table/' + id,  { method: 'POST', body: r ? { reason: r } : {} }),

  // ─── Orders ──────────────────────────────────────────────────────────
  // Đủ mọi trang: màn thu ngân không được thiếu đơn đang mở nào (T12-H8)
  listOrders:           (q) => requestAll('/orders', q),
  createOrder:          (d) => request('/orders', { method: 'POST', body: d }),
  getOrder:             (id) => request('/orders/' + id),
  getOpenOrderForTable: (id) => request('/orders/by-table/' + id),
  addOrderItems:        (id, items) => request('/orders/' + id + '/items', { method: 'POST', body: { items } }),
  updateOrderItem:      (oId, iId, p) => request('/orders/' + oId + '/items/' + iId, { method: 'PUT',    body: p }),
  removeOrderItem:      (oId, iId)    => request('/orders/' + oId + '/items/' + iId, { method: 'DELETE' }),
  // Huỷ món đã nấu/đã ra (admin/thu ngân, bắt buộc lý do) — T12-H4
  cancelOrderItem:      (oId, iId, reason) => request('/orders/' + oId + '/items/' + iId + '/cancel', { method: 'POST', body: { reason } }),
  // Huỷ cả đơn (admin/thu ngân); đơn đã có món tính tiền phải có lý do — T12-C2
  cancelOrder:          (id, reason) => request('/orders/' + id, { method: 'DELETE', body: reason ? { reason } : {} }),
  moveOrder:            (id, to) => request('/orders/' + id + '/move', { method: 'POST', body: { to_table_id: to } }),

  // ─── Món khách gọi qua QR chờ duyệt ──────────────────────────────────
  // Hàng đợi yêu cầu (gom theo từng lần khách bấm "Gửi")
  listGuestRequests:   ()    => request('/guest-requests/pending'),
  guestRequestsOfTable:(tId) => request('/guest-requests/by-table/' + tId),
  guestSessionsOfTable:(tId) => request('/guest-requests/sessions/by-table/' + tId),
  // Duyệt / từ chối cả lượt khách gửi
  reviewGuestRequest:  (rId, approve, reason) =>
    request('/orders/guest-requests/' + rId + '/review', { method: 'POST', body: { approve, reason } }),
  // Duyệt / từ chối từng món (khi chỉ hết đúng một món trong lượt gọi)
  confirmOrderItem:    (oId, iId)         => request('/orders/' + oId + '/items/' + iId + '/confirm', { method: 'POST' }),
  rejectOrderItem:     (oId, iId, reason) => request('/orders/' + oId + '/items/' + iId + '/reject',  { method: 'POST', body: { reason } }),
  markItemServed:      (oId, iId)         => request('/orders/' + oId + '/items/' + iId + '/served',  { method: 'POST' }),
  listPendingItems:    ()                 => request('/orders/pending-items'),

  // ─── Thanh toán ──────────────────────────────────────────────────────
  // v3: endpoint chính là POST /invoices (hoá đơn thuộc module billing).
  checkout: (orderId, p) => request('/invoices', { method: 'POST', body: { ...p, order_id: orderId } }),
  // Số tiền phải thu do server tính (chỉ món confirmed/served, thuế suất của server) — T12-H2
  // `extra`: { customer_phone, redeem_points, discount } — server tính luôn phần giảm nhờ điểm
  previewCheckout: (orderId, extra = {}) => request('/invoices/preview', { method: 'POST', body: { ...extra, order_id: orderId } }),

  // ─── Thanh toán online (VNPay / MoMo / cổng giả lập) ─────────────────
  paymentGateways: ()       => request('/payments/gateways'),
  createPayment:   (d)      => request('/payments', { method: 'POST', body: d }),
  getPayment:      (id)     => request('/payments/' + id),
  listPayments:    (q)      => request('/payments', { query: q }),
  cancelPayment:   (id)     => request('/payments/' + id + '/cancel', { method: 'POST' }),
  resolvePayment:  (id, note) => request('/payments/' + id + '/resolve', { method: 'POST', body: { note } }),
  publicPaymentStatus: (ref) => request('/payments/public/status/' + encodeURIComponent(ref)),

  // ─── Màn hình bếp ─────────────────────────────────────────────────────
  kitchenBoard:  (q)            => request('/kitchen/board', { query: q }),
  kitchenStart:  (oId, iId)     => request(`/kitchen/orders/${oId}/items/${iId}/start`, { method: 'POST' }),
  kitchenUndo:   (oId, iId)     => request(`/kitchen/orders/${oId}/items/${iId}/undo`,  { method: 'POST' }),
  kitchenDone:   (oId, iId)     => request(`/kitchen/orders/${oId}/items/${iId}/done`,  { method: 'POST' }),
  kitchenBulk:   (oId, action)  => request(`/kitchen/orders/${oId}/bulk`, { method: 'POST', body: { action } }),

  // ─── Khách hàng thân thiết ────────────────────────────────────────────
  loyaltyProgram:  ()        => request('/loyalty/program'),
  loyaltyMembers:  (q)       => request('/loyalty/members', { query: q }),
  loyaltyLookup:   (phone, subtotal) => request('/loyalty/lookup', { query: { phone, subtotal } }),
  loyaltyRegister: (d)       => request('/loyalty/members', { method: 'POST', body: d }),
  loyaltyUpdate:   (id, d)   => request('/loyalty/members/' + id, { method: 'PUT', body: d }),
  loyaltyTx:       (id)      => request('/loyalty/members/' + id + '/transactions'),
  loyaltyAdjust:   (id, d)   => request('/loyalty/members/' + id + '/adjust', { method: 'POST', body: d }),

  // ─── Đặt bàn (nhân viên) ──────────────────────────────────────────────
  listReservations:    (q)      => requestAll('/reservations', q),
  upcomingReservations:(h)      => request('/reservations/upcoming', { query: { hours: h } }),
  createReservation:   (d)      => request('/reservations', { method: 'POST', body: d }),
  updateReservation:   (id, d)  => request('/reservations/' + id, { method: 'PUT', body: d }),
  setReservationStatus:(id, status, reason) => request('/reservations/' + id + '/status', { method: 'POST', body: { status, reason } }),

  // ─── Kho nguyên liệu ──────────────────────────────────────────────────
  invSummary:      ()        => request('/inventory/summary'),
  invIngredients:  (q)       => request('/inventory/ingredients', { query: q }),
  invCreate:       (d)       => request('/inventory/ingredients', { method: 'POST', body: d }),
  invUpdate:       (id, d)   => request('/inventory/ingredients/' + id, { method: 'PUT', body: d }),
  invRemove:       (id)      => request('/inventory/ingredients/' + id, { method: 'DELETE' }),
  invStockIn:      (id, d)   => request('/inventory/ingredients/' + id + '/stock-in', { method: 'POST', body: d }),
  invWaste:        (id, d)   => request('/inventory/ingredients/' + id + '/waste', { method: 'POST', body: d }),
  invStocktake:    (id, d)   => request('/inventory/ingredients/' + id + '/stocktake', { method: 'POST', body: d }),
  invMovements:    (q)       => request('/inventory/movements', { query: q }),
  invRecipes:      ()        => request('/inventory/recipes'),
  invSetRecipe:    (menuId, lines) => request('/inventory/recipes/' + menuId, { method: 'PUT', body: { lines } }),
  invMenuAvailability: ()    => request('/inventory/menu-availability'),

  // ─── Invoices ────────────────────────────────────────────────────────
  listInvoices: (q)  => requestAll('/invoices', q),
  // Một trang + meta cho màn quản trị có nút chuyển trang (T12-H8)
  listInvoicesPage: (q) => requestPage('/invoices', q),
  getInvoice:   (id) => request('/invoices/' + id),

  // ─── Stats ───────────────────────────────────────────────────────────
  statsOverview: (q) => request('/stats/overview', { query: q }),
  statsDaily:    (q) => request('/stats/daily',    { query: q }),

  // ─── Logs (admin) ────────────────────────────────────────────────────
  listLogs: (q) => request('/logs', { query: q }),
  listLogsPage: (q) => requestPage('/logs', q),

  // ─── Vận hành ────────────────────────────────────────────────────────
  health:       () => request('/health'),
  architecture: () => request('/architecture'),
};

// ─── Format tiền VN ──────────────────────────────────────────────────────
export const fmt = (n) =>
  new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + 'đ';
