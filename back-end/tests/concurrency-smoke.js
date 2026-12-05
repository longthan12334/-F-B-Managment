
//
//  Mỗi kịch bản gửi hai request song song nhiều vòng, rồi kiểm BẤT BIẾN —
//  điều phải luôn đúng dù request nào thắng:
//    • Đơn "completed"  ⇔ có đúng một hoá đơn.
//    • Hoá đơn khớp đơn: cùng số dòng món tính tiền, cùng tổng tiền món.
//    • Đơn đã thanh toán không còn món chờ duyệt.
//    • Không bao giờ vừa huỷ thành công vừa thanh toán thành công.
//
//  Chạy:  node tests/concurrency-smoke.js   (cần backend đang chạy ở TEST_BASE)
// =============================================================================
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:3000';
const ROUNDS = Number(process.env.CONCURRENCY_ROUNDS || 30);

let passed = 0; let failed = 0;
const G = '\x1b[32m'; const R = '\x1b[31m'; const Y = '\x1b[33m'; const D = '\x1b[2m'; const N = '\x1b[0m';

function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ${G}✓${N} ${name}`); }
  else { failed++; console.log(`  ${R}✗${N} ${name}${detail ? `\n      ${D}${detail}${N}` : ''}`); }
}

function section(title) { console.log(`\n${Y}${title}${N}`); }

async function api(method, path, { token, guestToken, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (guestToken) headers['X-Guest-Token'] = guestToken;
  const res = await fetch(`${BASE}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Đăng nhập, thử lại một lần sau 1,1 giây nếu gặp 500: hai lần đăng nhập cùng
 * tài khoản trong cùng một giây đang sinh refresh token trùng (lỗi T12-H5,
 * chưa sửa). Bộ e2e/realtime chạy ngay trước có thể vừa đăng nhập các tài khoản này.
 */
async function login(username) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await api('POST', '/api/auth/login', { body: { username, password: '123' } });
    if (r.status === 200) return r.body.data.token;
    if (attempt === 1 && r.status === 500) { await sleep(1100); continue; }
    throw new Error(`Không đăng nhập được ${username}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  return null;
}

let ADMIN; let CASHIER; let WAITER; let MENU;
const line = (i, quantity = 1) => ({ menu_item_id: MENU[i % MENU.length].id, quantity });
const BILLABLE = ['confirmed', 'served'];

async function newTable(prefix) {
  const code = `${prefix}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const r = await api('POST', '/api/tables', { token: ADMIN, body: { code, zone: 'indoor', capacity: 4 } });
  if (r.status !== 201) throw new Error(`Không tạo được bàn: ${JSON.stringify(r.body)}`);
  return r.body.data;
}

async function openOrder(table, items) {
  const r = await api('POST', '/api/orders', { token: WAITER, body: { table_id: table.id, items } });
  if (r.status !== 201) throw new Error(`Không mở được đơn: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
}

const checkout = (orderId) =>
  api('POST', '/api/invoices', { token: CASHIER, body: { order_id: orderId, payment_method: 'cash' } });

/**
 * Bất biến giữa một đơn và hoá đơn của nó (nếu có). Trả về chuỗi mô tả vi phạm
 * hoặc null khi mọi thứ khớp.
 */
async function invariantViolation(orderId) {
  const order = (await api('GET', `/api/orders/${orderId}`, { token: ADMIN })).body?.data;
  const invoices = (await api('GET', `/api/invoices?table_code=${encodeURIComponent(order.table_code)}&limit=200`,
    { token: ADMIN })).body?.data || [];
  const invoice = invoices.find((i) => i.order_id === orderId);
  const billable = order.items.filter((i) => BILLABLE.includes(i.status));
  const pending = order.items.filter((i) => i.status === 'pending_confirm');

  if (order.status === 'completed' && !invoice) return `đơn ${order.code} "completed" nhưng không có hoá đơn`;
  if (invoice && order.status !== 'completed') return `có hoá đơn ${invoice.code} nhưng đơn ${order.code} đang "${order.status}"`;
  if (!invoice) return null;
  if (invoice.items.length !== billable.length || invoice.total_amount !== order.total_amount) {
    return `hoá đơn ${invoice.items.length} dòng/${invoice.total_amount}đ ≠ đơn ${billable.length} dòng/${order.total_amount}đ`;
  }
  if (pending.length) return `đơn đã thanh toán còn ${pending.length} món chờ duyệt`;
  return null;
}

/**
 * Sau mỗi vòng: nếu đơn vẫn còn mở (thanh toán thất bại vì lý do không liên quan
 * tới cuộc đua, ví dụ trùng mã hoá đơn — lỗi T12-L1), huỷ nó để vòng sau mở
 * được đơn mới trên cùng bàn. Trả về true nếu đã phải dọn.
 */
async function releaseIfStillOpen(order) {
  const now = (await api('GET', `/api/orders/${order.id}`, { token: ADMIN })).body?.data;
  if (!['pending', 'serving'].includes(now?.status)) return false;
  await api('POST', `/api/orders/clear-table/${order.table_id}`, { token: CASHIER, body: { reason: 'concurrency-smoke' } });
  return true;
}

/** Chạy một kịch bản đua nhiều vòng; đếm vi phạm bất biến. */
async function race(name, { rounds = ROUNDS, prepare, contender, extraCheck }) {
  let violations = 0; let sample = ''; let bothOk = 0; let leftOpen = 0;
  for (let i = 0; i < rounds; i++) {
    const ctx = await prepare(i);
    const [other, pay] = await Promise.all([contender(ctx), checkout(ctx.order.id)]);
    if (other.status < 300 && pay.status === 201) bothOk++;
    const bad = (await invariantViolation(ctx.order.id)) || (extraCheck ? extraCheck(other, pay) : null);
    if (bad) { violations++; sample ||= bad; }
    if (await releaseIfStillOpen(ctx.order)) leftOpen++;
  }
  check(`${name}: 0/${rounds} vòng vi phạm bất biến`, violations === 0,
    `${violations}/${rounds} vòng vi phạm — ví dụ: ${sample}`);
  console.log(`      ${D}(${bothOk}/${rounds} vòng cả hai request cùng thành công` +
    `${leftOpen ? `; ${leftOpen} vòng thanh toán thất bại không do đua, đã dọn bàn` : ''})${N}`);
}

async function main() {
  console.log(`\n${D}Kiểm thử đồng thời RestoManager — ${BASE} — ${ROUNDS} vòng mỗi kịch bản${N}`);

  section('Chuẩn bị');
  ADMIN = await login('admin');
  CASHIER = await login('cashier');
  WAITER = await login('waiter');
  MENU = (await api('GET', '/api/menu?active=true', { token: WAITER })).body?.data || [];
  check('Có ít nhất 3 món đang bán', MENU.length >= 3, `có ${MENU.length}`);

  section('A. Thêm món ↔ thanh toán (kịch bản R02 của báo cáo)');
  const tA = await newTable('CA');
  await race('Thêm món cùng lúc thanh toán', {
    rounds: Math.max(ROUNDS, 40),
    prepare: async () => ({ order: await openOrder(tA, [line(0)]) }),
    contender: ({ order }) => api('POST', `/api/orders/${order.id}/items`,
      { token: WAITER, body: { items: [line(1), line(2)] } }),
  });

  section('B. Sửa số lượng ↔ thanh toán');
  const tB = await newTable('CB');
  await race('Tăng số lượng cùng lúc thanh toán', {
    prepare: async () => ({ order: await openOrder(tB, [line(0, 1)]) }),
    contender: ({ order }) => api('PUT', `/api/orders/${order.id}/items/${order.items[0].id}`,
      { token: WAITER, body: { quantity: 5 } }),
  });

  section('C. Xoá món ↔ thanh toán');
  const tC = await newTable('CC');
  await race('Xoá món cùng lúc thanh toán', {
    prepare: async () => ({ order: await openOrder(tC, [line(0), line(1)]) }),
    contender: ({ order }) => api('DELETE', `/api/orders/${order.id}/items/${order.items[1].id}`,
      { token: WAITER }),
  });

  section('D. Khách QR gửi món ↔ thanh toán');
  const tD = await newTable('CD');
  await race('Khách gửi món cùng lúc thanh toán', {
    prepare: async () => {
      // Vòng trước khách có thể đã mở đơn mới (gửi món sau khi đơn cũ đã thanh toán)
      await api('POST', `/api/orders/clear-table/${tD.id}`, { token: CASHIER, body: { reason: 'concurrency-smoke' } });
      const order = await openOrder(tD, [line(0)]);
      const s = await api('POST', `/api/public/session/${tD.qr_slug}`, { body: {} });
      if (s.status >= 300) throw new Error(`Không mở được phiên khách: ${JSON.stringify(s.body)}`);
      return { order, guestToken: s.body.data.token };
    },
    contender: ({ guestToken }) => api('POST', '/api/public/orders',
      { guestToken, body: { items: [line(2)] } }),
  });
  // Dọn đơn khách mở mới sau thanh toán (nếu có) để bàn không kẹt đơn mở
  await api('POST', `/api/orders/clear-table/${tD.id}`, { token: CASHIER, body: { reason: 'concurrency-smoke' } });

  section('E. Huỷ đơn ↔ thanh toán');
  const tE = await newTable('CE');
  await race('Huỷ đơn cùng lúc thanh toán', {
    prepare: async () => ({ order: await openOrder(tE, [line(0)]) }),
    contender: ({ order }) => api('DELETE', `/api/orders/${order.id}`,
      { token: CASHIER, body: { reason: 'concurrency-smoke' } }),
    extraCheck: (cancel, pay) => (cancel.status === 200 && pay.status === 201
      ? 'huỷ đơn và thanh toán cùng trả thành công' : null),
  });

  section('F. Thanh toán hai lần cùng lúc');
  const tF = await newTable('CF');
  let doublePaid = 0;
  for (let i = 0; i < 10; i++) {
    const order = await openOrder(tF, [line(0)]);
    const rs = await Promise.all([checkout(order.id), checkout(order.id)]);
    if (rs.filter((r) => r.status === 201).length > 1) doublePaid++;
    await releaseIfStillOpen(order);
  }
  check('Mỗi đơn chỉ thanh toán thành công tối đa một lần', doublePaid === 0, `${doublePaid}/10 vòng thu tiền hai lần`);

  finish();
}

function finish() {
  console.log(`\n${'─'.repeat(60)}`);
  const total = passed + failed;
  if (failed === 0) {
    console.log(`${G}✓ TẤT CẢ ${total} KIỂM THỬ ĐỒNG THỜI ĐỀU ĐẠT${N}\n`);
    process.exit(0);
  }
  console.log(`${R}✗ ${failed}/${total} kiểm thử KHÔNG ĐẠT${N} ${D}(${passed} đạt)${N}\n`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`\n${R}Lỗi khi chạy kiểm thử:${N}`, err);
  process.exit(1);
});
