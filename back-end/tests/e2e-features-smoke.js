// =============================================================================
//  KIỂM THỬ ĐẦU-CUỐI — 5 TÍNH NĂNG MỚI (phiên bản 3.1)
// -----------------------------------------------------------------------------
//    K. Màn hình bếp     : chờ nấu → đang nấu → xong, phân quyền vai trò bếp
//    L. Khách thân thiết : tích điểm sau hoá đơn, đổi điểm trừ tiền, hạn mức
//    P. Thanh toán online: cổng giả lập + VNPay (IPN ký thật bằng khoá test),
//                          chống giả chữ ký, chống xử lý hai lần
//    R. Đặt bàn trước    : khung giờ trống, đặt online, tra cứu, chống đặt chồng
//    I. Kho nguyên liệu  : định mức, tự trừ kho khi bán, cảnh báo, kiểm kê
//
//  Chạy:  node tests/e2e-features-smoke.js
//  Cần backend đang chạy ở TEST_BASE. Phần VNPay cần backend đặt
//  VNPAY_TMN_CODE / VNPAY_HASH_SECRET và test này biết cùng giá trị qua
//  TEST_VNPAY_HASH_SECRET (mặc định khớp script chạy thử trong tài liệu).
// =============================================================================
const crypto = require('crypto');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:3000';
const VNP_SECRET = process.env.TEST_VNPAY_HASH_SECRET || 'E2ETESTSECRETVNPAY0123456789ABCD';
const VNP_TMN = process.env.TEST_VNPAY_TMN_CODE || 'RMTEST01';

let passed = 0; let failed = 0;
const G = '\x1b[32m'; const R = '\x1b[31m'; const Y = '\x1b[33m'; const D = '\x1b[2m'; const N = '\x1b[0m';

function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ${G}✓${N} ${name}`); }
  else { failed++; console.log(`  ${R}✗${N} ${name}${detail ? `\n      ${D}${detail}${N}` : ''}`); }
}
const section = (t) => console.log(`\n${Y}${t}${N}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (o) => JSON.stringify(o).slice(0, 240);

async function api(method, path, { token, body, raw = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  if (raw) return res;
  let json = null;
  try { json = await res.json(); } catch { /* 204 / html */ }
  return { status: res.status, body: json, data: json?.data };
}

/** Chờ một điều kiện bất đồng bộ (sự kiện xử lý sau khi API trả về). */
async function eventually(fn, { tries = 20, delay = 150 } = {}) {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(delay);
  }
  return fn();
}

const login = async (username) => (await api('POST', '/api/auth/login', { body: { username, password: '123' } })).data;

/** Lấy một bàn trống còn hoạt động (khác các bàn đã dùng). */
async function freeTable(token, used) {
  const tables = (await api('GET', '/api/tables?with_status=true', { token })).data || [];
  const t = tables.find((x) => x.state === 'empty' && x.is_active && !used.has(x.id));
  if (t) used.add(t.id);
  return t;
}

/** Ký tham số giống hệt VNPay (dùng để giả lập IPN hợp lệ). */
function vnpSign(params) {
  const data = Object.keys(params).filter((k) => params[k] !== '' && params[k] !== undefined).sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k])).replace(/%20/g, '+')}`).join('&');
  return crypto.createHmac('sha512', VNP_SECRET).update(Buffer.from(data, 'utf-8')).digest('hex');
}
const qs = (o) => new URLSearchParams(o).toString();

async function main() {
  console.log(`\n${D}Kiểm thử tính năng mới RestoManager — ${BASE}${N}`);
  const used = new Set();

  const admin = await login('admin');
  const cashier = await login('cashier');
  const waiter = await login('waiter');
  const kitchen = await login('kitchen');

  const arch = await api('GET', '/api/architecture');
  const names = (arch.data?.modules || []).map((m) => m.name);
  check('Nạp đủ 13 module (thêm kitchen, loyalty, payment-gateway, reservation, inventory)',
    ['kitchen', 'loyalty', 'payment-gateway', 'reservation', 'inventory'].every((n) => names.includes(n)) && arch.data?.count === 13,
    names.join(','));
  check('billing nạp SAU loyalty (billing phụ thuộc loyalty)',
    arch.data.loadOrder.indexOf('loyalty') < arch.data.loadOrder.indexOf('billing'));

  const menu = (await api('GET', '/api/menu?is_active=true', { token: admin.token })).data || [];
  const items = (Array.isArray(menu) ? menu : menu.items || []).filter((m) => m.is_active !== false);
  check('Có món để kiểm thử', items.length >= 3);
  const [dishA, dishB, dishC] = items;
  const priceOf = (d) => Math.round(Number(d.price));

  /** Mở đơn nhân viên cho một bàn trống. */
  async function openOrder(lines) {
    const t = await freeTable(waiter.token, used);
    const r = await api('POST', '/api/orders', { token: waiter.token, body: { table_id: t.id, items: lines } });
    return { table: t, order: r.data, status: r.status };
  }

  // ─── K. Màn hình bếp ──────────────────────────────────────────────────────
  section('K. Màn hình bếp (vai trò kitchen)');
  check('Tài khoản bếp đăng nhập được', Boolean(kitchen?.token) && kitchen?.user?.role === 'kitchen');

  const k = await openOrder([{ menu_item_id: dishA.id, quantity: 2 }, { menu_item_id: dishB.id, quantity: 1 }]);
  check('Phục vụ mở đơn cho bếp', k.status === 201, short(k.order));
  const itemA = k.order.items.find((i) => i.menu_item_id === dishA.id);

  let board = (await api('GET', '/api/kitchen/board', { token: kitchen.token })).data;
  const qTicket = board?.queued?.find((t) => t.order_id === k.order.id);
  check('Phiếu của bàn xuất hiện ở cột "chờ nấu"', Boolean(qTicket) && qTicket.items.length === 2, short(board?.stats));
  check('Tổng hợp theo món có số lượng cần làm', board?.by_dish?.some((d) => d.item_name === dishA.name && d.queued >= 2));

  const kitchenSeesInvoices = await api('GET', '/api/invoices', { token: kitchen.token });
  check('Bếp không xem được hoá đơn → 403', kitchenSeesInvoices.status === 403);
  const waiterStarts = await api('POST', `/api/kitchen/orders/${k.order.id}/items/${itemA.id}/start`, { token: waiter.token });
  check('Phục vụ không thao tác được màn hình bếp → 403', waiterStarts.status === 403);

  const start = await api('POST', `/api/kitchen/orders/${k.order.id}/items/${itemA.id}/start`, { token: kitchen.token });
  check('Bếp bắt đầu nấu → cooking', start.status === 200 && start.data?.item?.status === 'cooking', short(start.body));
  const startAgain = await api('POST', `/api/kitchen/orders/${k.order.id}/items/${itemA.id}/start`, { token: kitchen.token });
  check('Nấu lại món đang nấu → 409', startAgain.status === 409);

  const orderView = (await api('GET', `/api/orders/${k.order.id}`, { token: cashier.token })).data;
  check('Món đang nấu vẫn được tính tiền', orderView.total_amount === priceOf(dishA) * 2 + priceOf(dishB),
    `tổng ${orderView.total_amount}`);

  const done = await api('POST', `/api/kitchen/orders/${k.order.id}/items/${itemA.id}/done`, { token: kitchen.token });
  check('Bếp báo xong → served', done.data?.item?.status === 'served');
  const bulk = await api('POST', `/api/kitchen/orders/${k.order.id}/bulk`, { token: kitchen.token, body: { action: 'done' } });
  check('Ra cả phiếu một lần', bulk.data?.updated === 1, short(bulk.body));
  board = (await api('GET', '/api/kitchen/board', { token: kitchen.token })).data;
  check('Phiếu chuyển sang cột "vừa xong"',
    !board.queued.some((t) => t.order_id === k.order.id) && board.done.some((t) => t.order_id === k.order.id));
  const afterServe = (await api('GET', `/api/orders/${k.order.id}`, { token: cashier.token })).data;
  check('Có món ra → đơn chuyển "đang phục vụ"', afterServe.status === 'serving');

  // ─── L. Khách hàng thân thiết ────────────────────────────────────────────
  section('L. Khách hàng thân thiết (tích & đổi điểm)');
  const phone = `09${String(Date.now()).slice(-8)}`;
  const badPhone = await api('POST', '/api/loyalty/members', { token: cashier.token, body: { phone: '12345' } });
  check('SĐT sai định dạng → 422', badPhone.status === 422);
  const reg = await api('POST', '/api/loyalty/members', { token: cashier.token, body: { phone: `+84 ${phone.slice(1)}`, full_name: 'Chị Hoa' } });
  check('Đăng ký thành viên, SĐT được chuẩn hoá', reg.status === 201 && reg.data?.phone === phone, short(reg.body));
  check('Thành viên mới hạng "member", 0 điểm', reg.data?.tier === 'member' && reg.data?.points_balance === 0);

  const pay1 = await api('POST', '/api/invoices', {
    token: cashier.token, body: { order_id: k.order.id, payment_method: 'cash', customer_phone: phone },
  });
  check('Thanh toán kèm SĐT khách', pay1.status === 201, short(pay1.body));
  check('Hoá đơn lưu SĐT khách', pay1.data?.customer_phone === phone);
  const expectedPoints = Math.floor(pay1.data.final_amount / 10000);
  const member1 = await eventually(async () => {
    const m = (await api('GET', `/api/loyalty/lookup?phone=${phone}`, { token: cashier.token })).data?.member;
    return m && m.points_balance > 0 ? m : null;
  });
  check(`Tự cộng ${expectedPoints} điểm sau khi hoá đơn phát hành`, member1?.points_balance === expectedPoints,
    `nhận ${member1?.points_balance}`);
  check('Ghi nhận lượt ghé và tổng chi tiêu', member1?.visit_count === 1 && member1?.total_spent === pay1.data.final_amount);

  const l2 = await openOrder([{ menu_item_id: dishC.id, quantity: 1 }]);
  const sub2 = priceOf(dishC);
  const preview = await api('POST', '/api/invoices/preview', {
    token: cashier.token, body: { order_id: l2.order.id, customer_phone: phone, redeem_points: 1 },
  });
  check('Xem trước hoá đơn có thông tin điểm', preview.data?.loyalty?.member?.phone === phone && preview.data?.loyalty?.discount === 1000,
    short(preview.data?.loyalty));
  const overMax = Math.floor((sub2 * 0.5) / 1000) + 1;
  const tooMany = await api('POST', '/api/invoices', {
    token: cashier.token, body: { order_id: l2.order.id, customer_phone: phone, redeem_points: Math.max(overMax, member1.points_balance + 1) },
  });
  check('Đổi quá hạn mức / quá số dư → 409, đơn vẫn mở', tooMany.status === 409, short(tooMany.body));
  const pay2 = await api('POST', '/api/invoices', {
    token: cashier.token, body: { order_id: l2.order.id, customer_phone: phone, redeem_points: 1, payment_method: 'cash' },
  });
  check('Đổi 1 điểm → giảm 1.000đ trên hoá đơn', pay2.status === 201 && pay2.data?.loyalty_discount === 1000 && pay2.data?.loyalty_points_redeemed === 1,
    short(pay2.body));
  const member2 = await eventually(async () => {
    const m = (await api('GET', `/api/loyalty/lookup?phone=${phone}`, { token: cashier.token })).data?.member;
    return m && m.visit_count === 2 ? m : null;
  });
  const earned2 = Math.floor(pay2.data.final_amount / 10000);
  check('Số dư = cũ − 1 + điểm hoá đơn mới', member2?.points_balance === expectedPoints - 1 + earned2,
    `nhận ${member2?.points_balance}, kỳ vọng ${expectedPoints - 1 + earned2}`);
  const txs = (await api('GET', `/api/loyalty/members/${member2.id}/transactions`, { token: cashier.token })).data || [];
  check('Sổ cái điểm có 2 lần cộng, 1 lần đổi', txs.filter((t) => t.kind === 'earn').length === 2 && txs.filter((t) => t.kind === 'redeem').length === 1);
  const cashierAdjust = await api('POST', `/api/loyalty/members/${member2.id}/adjust`, { token: cashier.token, body: { points: 100, note: 'thử' } });
  check('Thu ngân không tự điều chỉnh điểm → 403', cashierAdjust.status === 403);

  // ─── P. Thanh toán online ─────────────────────────────────────────────────
  section('P. Thanh toán online (cổng giả lập + VNPay)');
  const gw = (await api('GET', '/api/payments/gateways', { token: cashier.token })).data || [];
  check('Liệt kê cổng: mock bật, VNPay bật (khoá test), MoMo tắt khi thiếu khoá',
    gw.find((g) => g.provider === 'mock')?.enabled && gw.find((g) => g.provider === 'vnpay')?.enabled && !gw.find((g) => g.provider === 'momo')?.enabled,
    short(gw));
  const momoOff = await api('POST', '/api/payments', { token: cashier.token, body: { order_id: l2.order.id, provider: 'momo' } });
  check('Tạo giao dịch cổng chưa cấu hình → 503 có hướng dẫn', momoOff.status === 503 && /MOMO_/.test(momoOff.body?.message || ''));

  // Cổng giả lập
  const p1 = await openOrder([{ menu_item_id: dishA.id, quantity: 1 }]);
  const tx1 = await api('POST', '/api/payments', { token: cashier.token, body: { order_id: p1.order.id, provider: 'mock' } });
  check('Tạo giao dịch giả lập, có URL thanh toán', tx1.status === 201 && /\/api\/payments\/mock\//.test(tx1.data?.pay_url || ''), short(tx1.body));
  const expectedFinal = Math.round(priceOf(dishA) * 1.08);
  check('Số tiền giao dịch = số tiền hoá đơn (gồm VAT)', tx1.data?.amount === expectedFinal, `${tx1.data?.amount} vs ${expectedFinal}`);
  const page = await api('GET', `/api/payments/mock/${tx1.data.txn_ref}`, { raw: true });
  check('Trang cổng giả lập hiển thị được', page.status === 200 && (await page.text()).includes(tx1.data.txn_ref));
  const tx1b = await api('POST', '/api/payments', { token: cashier.token, body: { order_id: p1.order.id, provider: 'mock' } });
  const old = (await api('GET', `/api/payments/${tx1.data.id}`, { token: cashier.token })).data;
  check('Tạo giao dịch mới → giao dịch cũ của đơn bị huỷ', old.status === 'cancelled');
  const comp = await api('POST', `/api/payments/mock/${tx1b.data.txn_ref}/complete`, { body: { result: 'success', amount: tx1b.data.amount } });
  check('Khách xác nhận trên cổng giả lập → thành công', comp.data?.code === 'ok' && comp.data?.txn?.status === 'succeeded', short(comp.body));
  const inv1 = comp.data?.txn?.invoice_code;
  check('Tự lập hoá đơn, phương thức online, có mã giao dịch', Boolean(inv1));
  const p1Order = (await api('GET', `/api/orders/${p1.order.id}`, { token: cashier.token })).data;
  check('Đơn tự đóng sau khi tiền về', p1Order.status === 'completed');
  const replay = await api('POST', `/api/payments/mock/${tx1b.data.txn_ref}/complete`, { body: { result: 'success', amount: tx1b.data.amount } });
  check('Gửi lại kết quả → không lập hoá đơn lần hai', replay.data?.code === 'already');
  const lateOld = await api('POST', `/api/payments/mock/${tx1.data.txn_ref}/complete`, { body: { result: 'success', amount: tx1.data.amount } });
  check('Khách trả bằng mã CŨ sau khi đơn đã đóng → cần kiểm tra thủ công', lateOld.data?.txn?.status === 'needs_review', short(lateOld.body));
  const pubStatus = await api('GET', `/api/payments/public/status/${tx1b.data.txn_ref}`);
  check('Trang kết quả công khai không lộ SĐT / tham số nội bộ',
    pubStatus.data?.status === 'succeeded' && pubStatus.data.checkout_params === undefined && pubStatus.data.created_by === undefined);

  // VNPay — chữ ký thật với khoá test
  const p2 = await openOrder([{ menu_item_id: dishB.id, quantity: 2 }]);
  const tx2 = await api('POST', '/api/payments', { token: cashier.token, body: { order_id: p2.order.id, provider: 'vnpay' } });
  const url = new URL(tx2.data?.pay_url || 'http://x');
  check('URL VNPay có vnp_SecureHash và số tiền × 100',
    url.searchParams.get('vnp_SecureHash')?.length === 128 && Number(url.searchParams.get('vnp_Amount')) === tx2.data.amount * 100,
    tx2.data?.pay_url?.slice(0, 160));
  const sentParams = Object.fromEntries([...url.searchParams].filter(([k2]) => k2 !== 'vnp_SecureHash'));
  check('Chữ ký trên URL kiểm lại được bằng cùng khoá', vnpSign(sentParams) === url.searchParams.get('vnp_SecureHash'));

  const ipn = {
    vnp_Amount: String(tx2.data.amount * 100), vnp_BankCode: 'NCB', vnp_OrderInfo: `Thanh toan don ${tx2.data.order_code}`,
    vnp_PayDate: '20261207120000', vnp_ResponseCode: '00', vnp_TmnCode: VNP_TMN, vnp_TransactionNo: '14000001',
    vnp_TransactionStatus: '00', vnp_TxnRef: tx2.data.txn_ref,
  };
  const forged = await api('GET', `/api/payments/vnpay/ipn?${qs({ ...ipn, vnp_SecureHash: 'ab'.repeat(64) })}`);
  check('IPN giả chữ ký → RspCode 97, không lập hoá đơn', forged.body?.RspCode === '97');
  const wrongAmt = { ...ipn, vnp_Amount: String(tx2.data.amount * 100 - 100) };
  const wrongRes = await api('GET', `/api/payments/vnpay/ipn?${qs({ ...wrongAmt, vnp_SecureHash: vnpSign(wrongAmt) })}`);
  check('IPN đúng chữ ký nhưng sai số tiền → RspCode 04', wrongRes.body?.RspCode === '04', short(wrongRes.body));
  const goodRes = await api('GET', `/api/payments/vnpay/ipn?${qs({ ...ipn, vnp_SecureHash: vnpSign(ipn) })}`);
  check('IPN hợp lệ → RspCode 00', goodRes.body?.RspCode === '00', short(goodRes.body));
  const tx2Final = (await api('GET', `/api/payments/${tx2.data.id}`, { token: cashier.token })).data;
  check('Giao dịch VNPay thành công, gắn hoá đơn và mã GD ngân hàng',
    tx2Final.status === 'succeeded' && tx2Final.invoice_code && tx2Final.provider_txn_id === '14000001', short(tx2Final));
  const again = await api('GET', `/api/payments/vnpay/return?${qs({ ...ipn, vnp_SecureHash: vnpSign(ipn) })}`, { raw: true });
  check('Return URL đến sau IPN → chuyển hướng về trang kết quả, không xử lý lại',
    again.status === 302 && /payment\/result\?txn=.*status=succeeded/.test(again.headers.get('location') || ''), again.headers.get('location'));
  const ipnAgain = await api('GET', `/api/payments/vnpay/ipn?${qs({ ...ipn, vnp_SecureHash: vnpSign(ipn) })}`);
  check('VNPay gọi IPN lần hai → RspCode 02', ipnAgain.body?.RspCode === '02');
  const invList = (await api('GET', `/api/invoices?table_code=${p2.table.code}`, { token: cashier.token })).data || [];
  check('Chỉ có đúng 1 hoá đơn VNPay cho đơn', invList.filter((i) => i.order_id === p2.order.id).length === 1 &&
    invList.find((i) => i.order_id === p2.order.id)?.payment_method === 'vnpay');

  // ─── R. Đặt bàn trước ─────────────────────────────────────────────────────
  section('R. Đặt bàn trước');
  const tomorrow = new Date(Date.now() + 86400000 + 7 * 3600000).toISOString().slice(0, 10);
  const avail = (await api('GET', `/api/reservations/public/availability?date=${tomorrow}&party_size=2`)).data;
  check('Xem khung giờ trống (không cần đăng nhập)', avail?.slots?.length > 0 && avail.slots.some((s) => s.available), short(avail?.slots?.slice(0, 2)));
  const at19 = `${tomorrow}T19:00:00+07:00`;
  const rPhone = `03${String(Date.now()).slice(-8)}`;
  const tooEarly = await api('POST', '/api/reservations/public', {
    body: { customer_name: 'Anh Tuấn', phone: rPhone, party_size: 2, reserved_at: `${tomorrow}T05:00:00+07:00` },
  });
  check('Đặt ngoài giờ mở cửa → 422', tooEarly.status === 422);
  const resv = await api('POST', '/api/reservations/public', {
    body: { customer_name: 'Anh Tuấn', phone: rPhone, party_size: 2, reserved_at: at19, note: 'Gần cửa sổ' },
  });
  // T12-H11: yêu cầu online chưa giữ bàn — nhân viên xác nhận mới xếp bàn
  check('Khách đặt online → chờ xác nhận, có mã, CHƯA giữ bàn', resv.status === 201 && resv.data?.status === 'pending' && /^DB/.test(resv.data?.code) && !resv.data?.table_code,
    short(resv.body));
  check('Phản hồi công khai che SĐT', resv.data?.phone === undefined && /\*\*\*\*/.test(resv.data?.phone_masked || ''));
  const look = await api('GET', `/api/reservations/public/${resv.data.code}?phone=${rPhone}`);
  check('Tra cứu bằng mã + SĐT', look.data?.code === resv.data.code);
  const lookWrong = await api('GET', `/api/reservations/public/${resv.data.code}?phone=0900000000`);
  check('Sai SĐT → 404 (không lộ thông tin)', lookWrong.status === 404);

  const staffList = (await api('GET', `/api/reservations?date=${tomorrow}`, { token: cashier.token })).data || [];
  const mine = staffList.find((x) => x.code === resv.data.code);
  check('Nhân viên thấy lượt đặt trong ngày', Boolean(mine));
  const conf = await api('POST', `/api/reservations/${mine.id}/status`, { token: cashier.token, body: { status: 'confirmed' } });
  check('Nhân viên xác nhận lượt đặt online → hệ thống xếp bàn', conf.data?.status === 'confirmed' && Boolean(conf.data?.table_code), short(conf.body));
  const tables = (await api('GET', '/api/tables', { token: admin.token })).data || [];
  const sameTable = tables.find((t) => t.code === conf.data?.table_code);
  const clash = await api('POST', '/api/reservations', {
    token: cashier.token,
    body: { customer_name: 'Khách gọi điện', phone: '0987654321', party_size: 2, reserved_at: `${tomorrow}T20:00:00+07:00`, table_id: sameTable.id },
  });
  check('Đặt chồng giờ cùng bàn → 409', clash.status === 409, short(clash.body));
  const later = await api('POST', '/api/reservations', {
    token: cashier.token,
    body: { customer_name: 'Khách gọi điện', phone: '0987654321', party_size: 2, reserved_at: `${tomorrow}T21:00:00+07:00`, table_id: sameTable.id },
  });
  check('Cùng bàn, khung giờ kế tiếp (21:00) → được, xác nhận ngay', later.status === 201 && later.data?.status === 'confirmed', short(later.body));
  const badTrans = await api('POST', `/api/reservations/${mine.id}/status`, { token: cashier.token, body: { status: 'completed' } });
  check('Chuyển trạng thái sai thứ tự → 409', badTrans.status === 409);
  const cancel = await api('POST', `/api/reservations/public/${resv.data.code}/cancel`, { body: { phone: rPhone } });
  check('Khách tự huỷ online', cancel.data?.status === 'cancelled');
  const reuse = await api('POST', '/api/reservations', {
    token: cashier.token,
    body: { customer_name: 'Khách mới', phone: '0911111111', party_size: 2, reserved_at: at19, table_id: sameTable.id },
  });
  check('Huỷ xong → bàn trống lại cho khung giờ đó', reuse.status === 201, short(reuse.body));
  await api('POST', `/api/reservations/${reuse.data?.id}/status`, { token: cashier.token, body: { status: 'cancelled' } });
  await api('POST', `/api/reservations/${later.data?.id}/status`, { token: cashier.token, body: { status: 'cancelled' } });

  // T12-H11: trước đây giới hạn 3 lượt/SĐT kiểm ngoài khoá → gửi song song lọt hết
  const hPhone = `07${String(Date.now()).slice(-8)}`;
  const dayPlus = (k) => new Date(Date.now() + k * 86400000 + 7 * 3600000).toISOString().slice(0, 10);
  const burst = await Promise.all([2, 3, 4, 5, 6].map((k) => api('POST', '/api/reservations/public', {
    body: { customer_name: 'Khách thử giới hạn', phone: hPhone, party_size: 2, reserved_at: `${dayPlus(k)}T19:00:00+07:00` },
  })));
  const accepted = burst.filter((r) => r.status === 201);
  check('H11: 5 yêu cầu song song cùng SĐT → đúng 3 được nhận, còn lại 409',
    accepted.length === 3 && burst.filter((r) => r.status === 409).length === 2, burst.map((r) => r.status).join(', '));
  check('H11: các yêu cầu được nhận đều chưa giữ bàn', accepted.every((r) => !r.data?.table_code));
  for (const r of accepted) {
    await api('POST', `/api/reservations/public/${r.data.code}/cancel`, { body: { phone: hPhone } });
  }

  // ─── I. Kho nguyên liệu ───────────────────────────────────────────────────
  section('I. Kho nguyên liệu');
  const ingName = `Thịt bò e2e ${Date.now()}`;
  const ing = await api('POST', '/api/inventory/ingredients', {
    token: admin.token, body: { name: ingName, unit: 'kg', min_quantity: 1, cost_per_unit: 250000, initial_quantity: 2 },
  });
  check('Thêm nguyên liệu có tồn đầu kỳ', ing.status === 201 && ing.data?.quantity === 2 && ing.data?.level === 'ok', short(ing.body));
  const dup = await api('POST', '/api/inventory/ingredients', { token: admin.token, body: { name: ingName.toUpperCase(), unit: 'kg' } });
  check('Trùng tên (không phân biệt hoa thường) → 409', dup.status === 409);
  const kitchenCreate = await api('POST', '/api/inventory/ingredients', { token: kitchen.token, body: { name: 'x y z', unit: 'kg' } });
  check('Bếp không thêm nguyên liệu → 403', kitchenCreate.status === 403);
  const rec = await api('PUT', `/api/inventory/recipes/${dishA.id}`, {
    token: admin.token, body: { lines: [{ ingredient_id: ing.data.id, quantity: 0.4 }] },
  });
  check('Khai báo định mức: 1 phần món A = 0,4 kg', rec.status === 200 && rec.data?.lines?.[0]?.quantity === 0.4, short(rec.body));
  const avail1 = (await api('GET', '/api/inventory/menu-availability', { token: kitchen.token })).data || [];
  check('Bếp thấy món A còn làm được 5 phần', avail1.find((m) => m.menu_item_id === dishA.id)?.portions === 5,
    short(avail1.find((m) => m.menu_item_id === dishA.id)));

  const i1 = await openOrder([{ menu_item_id: dishA.id, quantity: 3 }]);
  await api('POST', '/api/invoices', { token: cashier.token, body: { order_id: i1.order.id, payment_method: 'cash' } });
  const afterSale = await eventually(async () => {
    const x = (await api('GET', `/api/inventory/ingredients/${ing.data.id}`, { token: admin.token })).data;
    return x && x.quantity < 2 ? x : null;
  });
  check('Bán 3 phần → kho tự trừ 1,2 kg (còn 0,8)', afterSale?.quantity === 0.8, `còn ${afterSale?.quantity}`);
  check('Dưới ngưỡng → mức "low"', afterSale?.level === 'low');
  const alerts = (await api('GET', '/api/inventory/alerts', { token: kitchen.token })).data || [];
  check('Xuất hiện trong danh sách cảnh báo', alerts.some((a) => a.id === ing.data.id));
  const mv = (await api('GET', `/api/inventory/movements?ingredient_id=${ing.data.id}`, { token: admin.token })).data || [];
  check('Sổ kho: 1 lần nhập + 1 lần xuất bán theo hoá đơn',
    mv.filter((m) => m.kind === 'stock_in').length === 1 && mv.filter((m) => m.kind === 'consume' && /^INV/.test(m.ref_code)).length === 1, short(mv));

  const sin = await api('POST', `/api/inventory/ingredients/${ing.data.id}/stock-in`, {
    token: kitchen.token, body: { quantity: 3.2, unit_cost: 270000, note: 'Nhập chợ sáng' },
  });
  check('Bếp nhập kho 3,2 kg → 4 kg, giá vốn bình quân', sin.data?.quantity === 4 && sin.data?.cost_per_unit === 266000, short(sin.data));
  const take = await api('POST', `/api/inventory/ingredients/${ing.data.id}/stocktake`, {
    token: admin.token, body: { actual_quantity: 3.75, note: 'Kiểm kê cuối ngày' },
  });
  check('Kiểm kê thực tế 3,75 kg → ghi chênh lệch −0,25', take.data?.quantity === 3.75);
  await api('PUT', `/api/inventory/recipes/${dishA.id}`, { token: admin.token, body: { lines: [] } });
  await api('DELETE', `/api/inventory/ingredients/${ing.data.id}`, { token: admin.token });

  finish();
}

function finish() {
  console.log(`\n${'─'.repeat(60)}`);
  const total = passed + failed;
  if (failed === 0) {
    console.log(`${G}✓ TẤT CẢ ${total} KIỂM THỬ TÍNH NĂNG MỚI ĐỀU ĐẠT${N}\n`);
    process.exit(0);
  }
  console.log(`${R}✗ ${failed}/${total} kiểm thử KHÔNG ĐẠT${N} ${D}(${passed} đạt)${N}\n`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`\n${R}Lỗi khi chạy kiểm thử:${N}`, err);
  process.exit(1);
});
