// =============================================================================
//  KIỂM THỬ ĐẦU-CUỐI (E2E) — chạy trên hệ thống đang hoạt động thật
// -----------------------------------------------------------------------------
//  Đi hết một ca bán hàng, nhấn mạnh LUỒNG MỚI của khách quét mã QR:
//
//    A. Nhân viên    : đăng nhập 3 vai trò, kiểm tra phân quyền
//    B. Sơ đồ bàn    : đọc hình chiếu trạng thái bàn
//    C. Khách QR     : mở phiên → xem thực đơn → gửi món → XEM LỊCH SỬ
//    D. Nhân viên    : thấy yêu cầu chờ duyệt → DUYỆT một phần, TỪ CHỐI một phần
//    E. Khách QR     : lịch sử cập nhật đúng trạng thái từng món
//    F. Thanh toán   : chặn khi còn món chờ duyệt, cho phép khi đã duyệt hết
//    G. Sau thanh toán: bàn về trống, phiên khách đóng, báo cáo cập nhật
//    H. Ranh giới    : vai trò không đủ quyền bị từ chối
//    L. Đúng cửa     : đóng/huỷ đơn, VAT & tên người thực hiện do server quyết,
//                      món đã ra chỉ huỷ được bởi thu ngân kèm lý do (T12-C2/H3/H4)
//    M. Phiên        : làm mới token song song / dùng lại token cũ (T12-H5)
//    N. Danh sách    : phân trang ở server, không còn trần ẩn 50/500 dòng (T12-H8)
//    O. Báo cáo      : dựng lại đủ, không rỗng giữa chừng, không cộng đôi (T12-H9)
//    P. Dọn bàn      : món khách chờ duyệt bị huỷ theo đơn, không duyệt được nữa (T12-M1)
//    Q. Thanh toán online: huỷ giao dịch nguyên tử, không thắng được IPN (T12-L14)
//    (mục C còn kiểm: mã bàn không thay được mã QR — T12-H6; khách đóng phiên — T12-M3)
//
//  Chạy:  node tests/e2e-smoke.js   (cần backend đang chạy ở BASE)
// =============================================================================
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:3000';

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

async function main() {
  console.log(`\n${D}Kiểm thử đầu-cuối RestoManager — ${BASE}${N}`);

  // ─── A. Xác thực ──────────────────────────────────────────────────────────
  section('A. Xác thực & phân quyền');

  const health = await api('GET', '/api/health');
  check('GET /api/health trả về ok', health.body?.data?.status === 'ok',
    JSON.stringify(health.body?.data?.checks || {}).slice(0, 200));

  const arch = await api('GET', '/api/architecture');
  check('Nạp đủ 13 module', arch.body?.data?.count === 13, `nhận ${arch.body?.data?.count}`);
  check('Thứ tự nạp tôn trọng phụ thuộc',
    arch.body?.data?.loadOrder?.indexOf('identity') === 0);

  const login = async (username) => {
    const r = await api('POST', '/api/auth/login', { body: { username, password: '123' } });
    return r.body?.data;
  };

  const admin = await login('admin');
  const cashier = await login('cashier');
  const waiter = await login('waiter');
  check('admin đăng nhập được', Boolean(admin?.token));
  check('cashier đăng nhập được', Boolean(cashier?.token));
  check('waiter đăng nhập được', Boolean(waiter?.token));

  // T12-H5: xoay vòng một refresh token ngay từ đầu, cuối bài mới dùng lại token
  // cũ (phải quá 10 giây sau khi xoay vòng mới tính là "dùng lại token").
  const replayBase = await login('admin');
  const replayRotated = await api('POST', '/api/auth/refresh', { body: { refresh_token: replayBase?.refresh_token } });
  const replayRotatedAt = Date.now();

  const badLogin = await api('POST', '/api/auth/login', { body: { username: 'admin', password: 'sai' } });
  check('Sai mật khẩu → 401', badLogin.status === 401);
  check('Không tiết lộ tài khoản có tồn tại hay không',
    badLogin.body?.message === 'Tên đăng nhập hoặc mật khẩu không đúng');

  const noToken = await api('GET', '/api/orders');
  check('Không có token → 401', noToken.status === 401);

  const waiterSeesUsers = await api('GET', '/api/users', { token: waiter.token });
  check('waiter không xem được danh sách nhân viên → 403', waiterSeesUsers.status === 403);

  // ─── B. Sơ đồ bàn ─────────────────────────────────────────────────────────
  section('B. Sơ đồ bàn (hình chiếu trạng thái)');

  const tablesRes = await api('GET', '/api/tables?with_status=true', { token: waiter.token });
  const tables = tablesRes.body?.data || [];
  check('Lấy được sơ đồ bàn', tables.length > 0, `nhận ${tables.length} bàn`);
  check('Mỗi bàn có trạng thái', tables.every((t) => Boolean(t.state)));
  check('Mỗi bàn có mã QR riêng', tables.every((t) => Boolean(t.qr_slug)));
  check('Mã QR không trùng nhau', new Set(tables.map((t) => t.qr_slug)).size === tables.length);

  const table = tables.find((t) => t.state === 'empty' && t.is_active);
  check('Có bàn trống để kiểm thử', Boolean(table));
  if (!table) return finish();

  // ─── C. Khách quét QR ─────────────────────────────────────────────────────
  section('C. Khách quét mã QR — mở phiên và gọi món');

  const publicTable = await api('GET', `/api/public/table/${table.qr_slug}`);
  check('Quét mã QR tra được bàn (không cần đăng nhập)', publicTable.body?.data?.code === table.code);

  const guessed = await api('GET', '/api/public/table/khong-ton-tai-abc');
  check('Mã QR sai → 404', guessed.status === 404);

  // T12-H6: mã bàn (T1-01…) đếm được nên không được dùng thay mã QR ngẫu nhiên
  const byCode = await api('GET', `/api/public/table/${encodeURIComponent(table.code)}`);
  check('H6: tra bàn bằng mã bàn thay cho mã QR → 404', byCode.status === 404, `nhận ${byCode.status}`);
  const sessionByCode = await api('POST', `/api/public/session/${encodeURIComponent(table.code)}`, { body: {} });
  check('H6: mở phiên gọi món bằng mã bàn → 404', sessionByCode.status === 404, `nhận ${sessionByCode.status}`);

  // T12-M3: route /session/close từng bị /session/:qrKey "nuốt" → luôn 404
  const tmpSession = (await api('POST', `/api/public/session/${table.qr_slug}`, { body: { display_name: 'Thử đóng' } })).body?.data;
  const closed = await api('POST', '/api/public/session/close', { guestToken: tmpSession?.token });
  check('M3: khách bấm "Xong" → đóng được phiên (200)', closed.status === 200, `nhận ${closed.status}: ${closed.body?.message}`);
  const afterClose = await api('GET', '/api/public/orders', { guestToken: tmpSession?.token });
  check('M3: phiên đã đóng không gọi tiếp được', afterClose.status >= 400 && afterClose.status < 500, `nhận ${afterClose.status}`);

  const sessionRes = await api('POST', `/api/public/session/${table.qr_slug}`,
    { body: { display_name: 'Anh Minh' } });
  const guestToken = sessionRes.body?.data?.token;
  check('Mở được phiên khách', Boolean(guestToken));
  check('Phiên gắn đúng bàn', sessionRes.body?.data?.session?.table_code === table.code);
  check('Phiên có hạn sử dụng', Boolean(sessionRes.body?.data?.session?.expires_at));

  const noSession = await api('GET', '/api/public/menu');
  check('Xem thực đơn mà không có phiên → 401', noSession.status === 401);

  const menuRes = await api('GET', '/api/public/menu', { guestToken });
  const menu = menuRes.body?.data;
  check('Khách xem được thực đơn', (menu?.items?.length || 0) > 0, `${menu?.items?.length} món`);
  check('Thực đơn khách không lộ trường quản trị',
    menu?.items?.every((i) => i.is_active === undefined && i.image_key === undefined));

  const dish1 = menu.items[0];
  const dish2 = menu.items[1];
  const dish3 = menu.items[2];

  const submit1 = await api('POST', '/api/public/orders', {
    guestToken,
    body: { items: [{ menu_item_id: dish1.id, quantity: 2 }, { menu_item_id: dish2.id, quantity: 1 }] },
  });
  check('Khách gửi món thành công', submit1.status === 201, JSON.stringify(submit1.body).slice(0, 200));
  check('Yêu cầu ở trạng thái chờ duyệt', submit1.body?.data?.status === 'pending');
  const expected1 = dish1.price * 2 + dish2.price;
  check('Giá lấy từ CSDL, đúng tổng tiền', submit1.body?.data?.amount === expected1,
    `kỳ vọng ${expected1}, nhận ${submit1.body?.data?.amount}`);

  // Thử gian lận giá
  const cheat = await api('POST', '/api/public/orders', {
    guestToken,
    body: { items: [{ menu_item_id: dish3.id, quantity: 1, price: 1 }] },
  });
  const cheatAmount = cheat.body?.data?.amount;
  check('Khách KHÔNG sửa được giá (giá luôn từ CSDL)', cheatAmount === dish3.price,
    `gửi price=1, hệ thống tính ${cheatAmount} (giá thật ${dish3.price})`);

  const badItem = await api('POST', '/api/public/orders', {
    guestToken, body: { items: [{ menu_item_id: 'khong-phai-uuid', quantity: 1 }] },
  });
  check('menu_item_id sai định dạng → 422', badItem.status === 422);

  // ─── Lịch sử đặt món của khách ────────────────────────────────────────────
  section('D. LỊCH SỬ ĐẶT MÓN CỦA KHÁCH (tính năng mới)');

  const history1 = await api('GET', '/api/public/orders', { guestToken });
  const h1 = history1.body?.data;
  check('Khách xem được lịch sử của mình', (h1?.requests?.length || 0) === 2,
    `nhận ${h1?.requests?.length} lượt gửi`);
  check('Lịch sử ghi nhận còn món chờ duyệt', h1?.summary?.has_pending === true);
  check('Tiền chờ duyệt tính đúng', h1?.summary?.pending_amount === expected1 + dish3.price,
    `nhận ${h1?.summary?.pending_amount}`);
  check('Tiền đã xác nhận bằng 0 khi chưa ai duyệt', h1?.summary?.confirmed_amount === 0);
  check('Mỗi lượt gửi có nhãn trạng thái tiếng Việt',
    h1?.requests?.every((r) => Boolean(r.status_label)));

  // ─── E. Nhân viên duyệt ───────────────────────────────────────────────────
  section('E. Nhân viên xác nhận / từ chối món khách gọi');

  const pendingRes = await api('GET', '/api/guest-requests/pending', { token: cashier.token });
  const pending = pendingRes.body?.data || [];
  check('Nhân viên thấy hàng đợi yêu cầu', pending.length >= 2, `${pending.length} yêu cầu`);
  check('Yêu cầu hiển thị số phút đã chờ', pending.every((p) => typeof p.waiting_minutes === 'number'));

  const orderRes = await api('GET', `/api/orders/by-table/${table.id}`, { token: cashier.token });
  const order = orderRes.body?.data;
  check('Món khách gọi đã vào đơn của bàn', Boolean(order?.id));
  check('Đơn được đánh dấu nguồn QR', order?.source === 'qr');
  check('Tổng tiền đơn = 0 khi chưa duyệt món nào', order?.total_amount === 0,
    `nhận ${order?.total_amount}`);
  check('Đơn hiển thị riêng tiền chờ duyệt', order?.pending_amount > 0);

  const req1 = pending.find((p) => p.request_id === submit1.body?.data?.request_id);
  const req2 = pending.find((p) => p.request_id === cheat.body?.data?.request_id);

  const approve = await api('POST', `/api/orders/guest-requests/${req1.request_id}/review`,
    { token: cashier.token, body: { approve: true } });
  check('Duyệt lượt gửi thứ nhất', approve.status === 200, JSON.stringify(approve.body).slice(0, 200));
  check('Tổng tiền đơn cập nhật sau khi duyệt',
    approve.body?.data?.order?.total_amount === expected1,
    `nhận ${approve.body?.data?.order?.total_amount}`);

  const reject = await api('POST', `/api/orders/guest-requests/${req2.request_id}/review`,
    { token: cashier.token, body: { approve: false, reason: 'Hết nguyên liệu' } });
  check('Từ chối lượt gửi thứ hai', reject.status === 200);
  check('Món bị từ chối không tính tiền',
    reject.body?.data?.order?.total_amount === expected1,
    `nhận ${reject.body?.data?.order?.total_amount}`);

  const reReview = await api('POST', `/api/orders/guest-requests/${req1.request_id}/review`,
    { token: cashier.token, body: { approve: true } });
  check('Duyệt lại yêu cầu đã xử lý → 409', reReview.status === 409);

  // ─── F. Khách thấy kết quả ────────────────────────────────────────────────
  section('F. Khách thấy kết quả xác nhận');

  await new Promise((r) => setTimeout(r, 400)); // chờ event bus xử lý

  const history2 = await api('GET', '/api/public/orders', { guestToken });
  const h2 = history2.body?.data;
  const confirmedReq = h2?.requests?.find((r) => r.request_id === req1.request_id);
  const rejectedReq = h2?.requests?.find((r) => r.request_id === req2.request_id);

  check('Lượt gửi được duyệt hiện "đã xác nhận"', confirmedReq?.status === 'confirmed',
    `nhận ${confirmedReq?.status}`);
  check('Lượt gửi bị từ chối hiện "từ chối"', rejectedReq?.status === 'rejected',
    `nhận ${rejectedReq?.status}`);
  check('Khách thấy lý do bị từ chối', rejectedReq?.reject_reason === 'Hết nguyên liệu');
  check('Tổng tiền tạm tính của khách khớp đơn', h2?.summary?.confirmed_amount === expected1,
    `nhận ${h2?.summary?.confirmed_amount}`);
  check('Không còn món chờ duyệt', h2?.summary?.has_pending === false);

  // ─── G. Thanh toán ────────────────────────────────────────────────────────
  section('G. Thanh toán');

  // Gửi thêm một lượt để kiểm tra việc CHẶN thanh toán khi còn món chờ duyệt
  const submit3 = await api('POST', '/api/public/orders', {
    guestToken, body: { items: [{ menu_item_id: dish3.id, quantity: 1 }] },
  });
  check('Khách gửi thêm lượt thứ ba', submit3.status === 201);

  const blocked = await api('POST', '/api/invoices', {
    token: cashier.token, body: { order_id: order.id, cashier_name: 'Thu ngân' },
  });
  check('CHẶN thanh toán khi còn món chờ duyệt → 409', blocked.status === 409,
    `nhận ${blocked.status}: ${blocked.body?.message}`);

  // Màn thanh toán hiển thị số do server tính, không tự cộng ở client (T12-H2)
  const preview = (body, token = cashier.token) => api('POST', '/api/invoices/preview', { token, body });
  const pvBlocked = await preview({ order_id: order.id });
  const pb = pvBlocked.body?.data;
  check('Xem trước khi còn món chờ duyệt → can_checkout=false kèm lý do',
    pvBlocked.status === 200 && pb?.can_checkout === false && Boolean(pb?.blocked_reason),
    `nhận ${pvBlocked.status}: ${JSON.stringify(pvBlocked.body).slice(0, 200)}`);
  check('Xem trước không tính món chờ duyệt và món bị từ chối',
    pb?.total_amount === expected1 && pb?.pending_count === 1 && pb?.pending_amount === dish3.price,
    `nhận total ${pb?.total_amount}, chờ duyệt ${pb?.pending_count} món / ${pb?.pending_amount}`);
  check('waiter không được xem trước thanh toán → 403',
    (await preview({ order_id: order.id }, waiter.token)).status === 403);

  await api('POST', `/api/orders/guest-requests/${submit3.body.data.request_id}/review`,
    { token: cashier.token, body: { approve: true } });

  const finalTotal = expected1 + dish3.price;
  const pv = (await preview({ order_id: order.id })).body?.data;
  check('Xem trước sau khi duyệt hết → thanh toán được', pv?.can_checkout === true && pv?.total_amount === finalTotal,
    `nhận ${JSON.stringify(pv).slice(0, 200)}`);

  // Gửi đúng như web/mobile sau khi sửa: không có cashier_name, không có vat_rate
  const checkout = await api('POST', '/api/invoices', {
    token: cashier.token,
    body: { order_id: order.id, payment_method: 'cash', paid_amount: 10_000_000 },
  });
  const invoice = checkout.body?.data;
  check('Thanh toán thành công', checkout.status === 201, JSON.stringify(checkout.body).slice(0, 200));
  check('Số tiền xem trước khớp hoá đơn',
    invoice?.vat_amount === pv?.vat_amount && invoice?.final_amount === pv?.final_amount,
    `xem trước ${pv?.final_amount}, hoá đơn ${invoice?.final_amount}`);
  check('Hoá đơn ghi tên thu ngân thật',
    Boolean(cashier.user?.full_name) && invoice?.cashier_name === cashier.user.full_name,
    `kỳ vọng "${cashier.user?.full_name}", nhận "${invoice?.cashier_name}"`);
  check('Tiền hàng đúng', invoice?.total_amount === finalTotal,
    `kỳ vọng ${finalTotal}, nhận ${invoice?.total_amount}`);
  check('VAT 8% tính đúng', invoice?.vat_amount === Math.round(finalTotal * 0.08),
    `nhận ${invoice?.vat_amount}`);
  check('Thành tiền = tiền hàng + VAT', invoice?.final_amount === finalTotal + invoice?.vat_amount);
  check('Tiền thừa tính đúng', invoice?.change_amount === 10_000_000 - invoice?.final_amount);
  check('Hoá đơn chỉ gồm món đã xác nhận',
    invoice?.items?.length === 3, `nhận ${invoice?.items?.length} dòng`);

  const double = await api('POST', '/api/invoices', {
    token: cashier.token, body: { order_id: order.id, cashier_name: 'Thu ngân' },
  });
  check('Thanh toán lần hai bị chặn → 409', double.status === 409);

  const waiterCheckout = await api('POST', '/api/invoices', {
    token: waiter.token, body: { order_id: order.id, cashier_name: 'Phục vụ' },
  });
  check('waiter không được thanh toán → 403', waiterCheckout.status === 403);

  // ─── H. Sau thanh toán ────────────────────────────────────────────────────
  section('H. Sau thanh toán — sự kiện lan toả đúng');

  await new Promise((r) => setTimeout(r, 600));

  const tablesAfter = await api('GET', '/api/tables?with_status=true', { token: cashier.token });
  const tableAfter = tablesAfter.body?.data?.find((t) => t.id === table.id);
  check('Bàn trở về trạng thái trống', tableAfter?.state === 'empty', `nhận ${tableAfter?.state}`);
  check('Bàn không còn mã đơn đang mở', !tableAfter?.current_order_code);

  const guestAfter = await api('GET', '/api/public/orders', { guestToken });
  check('Phiên khách đã đóng sau thanh toán → 401', guestAfter.status === 401,
    `nhận ${guestAfter.status}`);

  const stats = await api('GET', '/api/stats/overview', { token: admin.token });
  check('Báo cáo ghi nhận hoá đơn mới', stats.body?.data?.summary?.invoice_count >= 1,
    `nhận ${stats.body?.data?.summary?.invoice_count}`);
  check('Doanh thu báo cáo khớp hoá đơn',
    stats.body?.data?.summary?.total_revenue >= invoice.final_amount);
  check('Báo cáo có món bán chạy', (stats.body?.data?.topItems?.length || 0) > 0);

  const logs = await api('GET', '/api/logs?limit=100', { token: admin.token });
  const actions = (logs.body?.data || []).map((l) => l.action);
  check('Nhật ký tự động ghi CHECKOUT', actions.includes('CHECKOUT'));
  check('Nhật ký tự động ghi QR_SUBMIT_ORDER', actions.includes('QR_SUBMIT_ORDER'));
  check('Nhật ký tự động ghi duyệt/từ chối món khách',
    actions.includes('CONFIRM_GUEST_ITEMS') || actions.includes('REJECT_GUEST_ITEMS'));

  const logsAsCashier = await api('GET', '/api/logs', { token: cashier.token });
  check('cashier không xem được nhật ký → 403', logsAsCashier.status === 403);

  // ─── I. Luồng nhân viên truyền thống ─────────────────────────────────────
  section('I. Luồng nhân viên (không qua QR)');

  const freeTable = (await api('GET', '/api/tables?with_status=true', { token: waiter.token }))
    .body?.data?.find((t) => t.state === 'empty' && t.is_active && t.id !== table.id);

  const staffOrder = await api('POST', '/api/orders', {
    token: waiter.token,
    body: { table_id: freeTable.id, waiter_name: 'Hoàng Nam',
            items: [{ menu_item_id: dish1.id, quantity: 3 }] },
  });
  check('Phục vụ mở đơn mới', staffOrder.status === 201, JSON.stringify(staffOrder.body).slice(0, 150));
  check('Món nhân viên nhập được duyệt ngay',
    staffOrder.body?.data?.items?.every((i) => i.status === 'confirmed'));
  check('Tổng tiền tính ngay', staffOrder.body?.data?.total_amount === dish1.price * 3);

  const dup = await api('POST', '/api/orders', {
    token: waiter.token,
    body: { table_id: freeTable.id, waiter_name: 'Hoàng Nam',
            items: [{ menu_item_id: dish1.id, quantity: 1 }] },
  });
  check('Mở đơn thứ hai cho cùng bàn bị chặn → 409', dup.status === 409);

  const cleared = await api('POST', `/api/orders/clear-table/${freeTable.id}`,
    { token: cashier.token, body: { reason: 'Khách bỏ về' } });
  check('Dọn bàn thành công', cleared.status === 200);

  await new Promise((r) => setTimeout(r, 400));
  const afterClear = (await api('GET', '/api/tables?with_status=true', { token: cashier.token }))
    .body?.data?.find((t) => t.id === freeTable.id);
  check('Bàn trống lại sau khi dọn', afterClear?.state === 'empty');

  // ─── J. "Đơn của tôi" hiện đủ món trên bàn ───────────────────────────────
  // Món nhân viên nhập và món khách khác (điện thoại khác) gọi không thuộc lượt
  // gửi nào của phiên này — trước đây khách không thấy, tổng tiền thấp hơn hoá đơn.
  section('J. Khách thấy món nhân viên nhập và món khách khác gọi');

  const sessA = await api('POST', `/api/public/session/${freeTable.qr_slug}`, { body: { display_name: 'Khách A' } });
  const sessB = await api('POST', `/api/public/session/${freeTable.qr_slug}`, { body: { display_name: 'Khách B' } });
  const tokenA = sessA.body?.data?.token;
  const tokenB = sessB.body?.data?.token;
  check('Hai khách mở được hai phiên trên cùng bàn', Boolean(tokenA && tokenB));

  const sharedOrder = await api('POST', '/api/orders', {
    token: waiter.token,
    body: { table_id: freeTable.id, items: [{ menu_item_id: dish1.id, quantity: 2 }] },
  });
  check('Phục vụ mở đơn cho bàn', sharedOrder.status === 201, JSON.stringify(sharedOrder.body).slice(0, 150));

  const subA = await api('POST', '/api/public/orders',
    { guestToken: tokenA, body: { items: [{ menu_item_id: dish2.id, quantity: 1 }] } });
  const subB = await api('POST', '/api/public/orders',
    { guestToken: tokenB, body: { items: [{ menu_item_id: dish3.id, quantity: 1 }] } });
  check('Khách A và khách B cùng gửi món', subA.status === 201 && subB.status === 201,
    `A ${subA.status}, B ${subB.status}: ${JSON.stringify(subB.body).slice(0, 150)}`);

  const histA = (await api('GET', '/api/public/orders', { guestToken: tokenA })).body?.data;
  const others = histA?.table_order?.other_items || [];
  check('Lịch sử của khách A chỉ gồm lượt gửi của A', histA?.summary?.request_count === 1,
    `nhận ${histA?.summary?.request_count}`);
  check('Khách A thấy món nhân viên nhập',
    others.some((i) => i.source === 'staff' && i.item_name === dish1.name && i.quantity === 2 && i.status === 'confirmed'),
    JSON.stringify(others).slice(0, 200));
  check('Khách A thấy món khách B gọi (đang chờ duyệt)',
    others.some((i) => i.source === 'qr' && i.item_name === dish3.name && i.status === 'pending_confirm'),
    JSON.stringify(others).slice(0, 200));
  check('Món của chính khách A không bị lặp trong phần món khác',
    others.length === 2, `nhận ${others.length} món khác`);
  check('Món khác chỉ lộ tên, số lượng, trạng thái, nguồn',
    others.every((i) => Object.keys(i).sort().join() === 'item_name,quantity,source,status'));

  const staffView = (await api('GET', `/api/orders/by-table/${freeTable.id}`, { token: cashier.token })).body?.data;
  check('Tổng cả bàn khớp đơn do server tính (chưa tính món chờ duyệt)',
    histA?.table_order?.total_amount === staffView?.total_amount && staffView?.total_amount === dish1.price * 2,
    `khách thấy ${histA?.table_order?.total_amount}, đơn ${staffView?.total_amount}`);

  await api('POST', `/api/orders/guest-requests/${subA.body?.data?.request_id}/review`,
    { token: cashier.token, body: { approve: true } });
  const histA2 = (await api('GET', '/api/public/orders', { guestToken: tokenA })).body?.data;
  check('Tổng cả bàn cập nhật sau khi duyệt món của khách A',
    histA2?.table_order?.total_amount === dish1.price * 2 + dish2.price,
    `nhận ${histA2?.table_order?.total_amount}`);

  await api('POST', `/api/orders/clear-table/${freeTable.id}`,
    { token: cashier.token, body: { reason: 'e2e dọn bàn' } });

  // ─── K. Sơ đồ bàn cập nhật tiền khi duyệt món khách gọi ───────────────────
  // Trước đây dining không nghe sự kiện duyệt món QR: tiền trên sơ đồ bàn đứng
  // yên sau khi duyệt, lệch với lúc thanh toán.
  section('K. Sơ đồ bàn cập nhật tiền khi duyệt món khách gọi');

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const floorRow = async () => {
    await sleep(400); // hình chiếu bàn cập nhật qua event bus
    return (await api('GET', '/api/tables?with_status=true', { token: cashier.token }))
      .body?.data?.find((t) => t.id === freeTable.id);
  };
  const openOrderOfTable = async () =>
    (await api('GET', `/api/orders/by-table/${freeTable.id}`, { token: cashier.token })).body?.data;
  const guestSubmit = async (dish) => {
    const s = (await api('POST', `/api/public/session/${freeTable.qr_slug}`, { body: {} })).body?.data?.token;
    return (await api('POST', '/api/public/orders',
      { guestToken: s, body: { items: [{ menu_item_id: dish.id, quantity: 1 }] } })).body?.data;
  };
  const approveRequest = (requestId) => api('POST', `/api/orders/guest-requests/${requestId}/review`,
    { token: cashier.token, body: { approve: true } });

  await sleep(400); // chờ bàn được giải phóng sau mục J

  // Khách gọi → duyệt (trước đây sơ đồ bàn vẫn hiện 0đ)
  const k1 = await guestSubmit(dish1);
  await approveRequest(k1?.request_id);
  let row = await floorRow(); let ord = await openOrderOfTable();
  check('Duyệt món khách → sơ đồ bàn hiện đúng tiền đơn',
    row?.current_amount === ord?.total_amount && ord?.total_amount === dish1.price,
    `sơ đồ bàn ${row?.current_amount}, đơn ${ord?.total_amount}`);

  // Khách gọi → nhân viên thêm món (món khách còn chờ) → duyệt
  // (trước đây sơ đồ bàn chỉ hiện tiền món nhân viên thêm)
  const k2 = await guestSubmit(dish2);
  await api('POST', `/api/orders/${ord?.id}/items`,
    { token: waiter.token, body: { items: [{ menu_item_id: dish3.id, quantity: 1 }] } });
  await approveRequest(k2?.request_id);
  row = await floorRow(); ord = await openOrderOfTable();
  check('Nhân viên thêm món rồi mới duyệt món khách → sơ đồ bàn cộng đủ',
    row?.current_amount === ord?.total_amount && ord?.total_amount === dish1.price + dish2.price + dish3.price,
    `sơ đồ bàn ${row?.current_amount}, đơn ${ord?.total_amount}`);

  // Duyệt muộn món chờ duyệt của một đơn ĐÃ HUỶ không được ghi đè đơn mới của bàn
  await api('POST', `/api/orders/clear-table/${freeTable.id}`,
    { token: cashier.token, body: { reason: 'e2e dọn bàn' } });
  await sleep(400);
  const k3 = await guestSubmit(dish1);                       // mở đơn QR, món chờ duyệt
  await api('POST', `/api/orders/clear-table/${freeTable.id}`,
    { token: cashier.token, body: { reason: 'e2e huỷ đơn còn món chờ duyệt' } });
  await sleep(400);
  const newOrder = (await api('POST', '/api/orders', {
    token: waiter.token, body: { table_id: freeTable.id, items: [{ menu_item_id: dish2.id, quantity: 1 }] },
  })).body?.data;
  await approveRequest(k3?.request_id);                      // duyệt món của đơn đã huỷ
  row = await floorRow();
  check('Duyệt muộn món của đơn đã huỷ không ghi đè đơn mới trên sơ đồ bàn',
    Boolean(newOrder?.id) && row?.current_order_id === newOrder.id && row?.current_amount === dish2.price,
    `sơ đồ bàn: đơn ${row?.current_order_id} / ${row?.current_amount}đ — đơn mới ${newOrder?.id} / ${dish2.price}đ`);

  await api('POST', `/api/orders/clear-table/${freeTable.id}`,
    { token: cashier.token, body: { reason: 'e2e dọn bàn' } });

  // ─── L. Tiền chỉ đi qua đúng cửa (T12-C2, T12-H3, T12-H4) ────────────────
  // Trước đây: phục vụ tự "hoàn tất"/huỷ đơn mà không có hoá đơn (C2); client
  // tự đặt VAT 0%, tên thu ngân/phục vụ (H3); món đã ra vẫn xoá được, món ngoài
  // thực đơn giá 0 (H4).
  section('L. Đóng/huỷ đơn, VAT, tên người thực hiện, huỷ món đã ra');
  await sleep(400);

  const lOrder = await api('POST', '/api/orders', {
    token: waiter.token,
    body: { table_id: freeTable.id, waiter_name: 'Người Khác',
            items: [{ menu_item_id: dish1.id, quantity: 2 }, { menu_item_id: dish2.id, quantity: 1 }] },
  });
  const lo = lOrder.body?.data;
  check('Mở đơn để kiểm tra', lOrder.status === 201, JSON.stringify(lOrder.body).slice(0, 150));
  check('H3: tên phục vụ lấy từ tài khoản đăng nhập, bỏ qua waiter_name trong body',
    Boolean(waiter.user?.full_name) && lo?.waiter_name === waiter.user.full_name,
    `kỳ vọng "${waiter.user?.full_name}", nhận "${lo?.waiter_name}"`);

  const freeItem = await api('POST', `/api/orders/${lo?.id}/items`,
    { token: waiter.token, body: { items: [{ item_name: 'Món tặng', quantity: 1, price: 0 }] } });
  check('H4: món ngoài thực đơn giá 0 bị từ chối → 422', freeItem.status === 422, `nhận ${freeItem.status}`);

  check('Phục vụ chuyển đơn sang "serving" → 200',
    (await api('PUT', `/api/orders/${lo?.id}/status`, { token: waiter.token, body: { status: 'serving' } })).status === 200);
  const wComplete = await api('PUT', `/api/orders/${lo?.id}/status`, { token: waiter.token, body: { status: 'completed' } });
  check('C2: phục vụ tự "hoàn tất" đơn (không hoá đơn) bị chặn → 409', wComplete.status === 409,
    `nhận ${wComplete.status}: ${wComplete.body?.message}`);
  const aComplete = await api('PUT', `/api/orders/${lo?.id}/status`, { token: admin.token, body: { status: 'completed' } });
  check('C2: kể cả admin cũng không đóng đơn bằng tay → 409', aComplete.status === 409, `nhận ${aComplete.status}`);
  const wStatusCancel = await api('PUT', `/api/orders/${lo?.id}/status`, { token: waiter.token, body: { status: 'cancelled' } });
  check('C2: huỷ đơn qua đổi trạng thái bị chặn → 409', wStatusCancel.status === 409, `nhận ${wStatusCancel.status}`);
  const wDelete = await api('DELETE', `/api/orders/${lo?.id}`, { token: waiter.token, body: { reason: 'Khách về' } });
  check('C2: phục vụ không huỷ được đơn → 403', wDelete.status === 403, `nhận ${wDelete.status}`);
  const cDeleteNoReason = await api('DELETE', `/api/orders/${lo?.id}`, { token: cashier.token });
  check('C2: thu ngân huỷ đơn có món tính tiền mà không ghi lý do → 422', cDeleteNoReason.status === 422,
    `nhận ${cDeleteNoReason.status}: ${cDeleteNoReason.body?.message}`);
  const stillOpen = (await api('GET', `/api/orders/${lo?.id}`, { token: cashier.token })).body?.data;
  check('Đơn vẫn mở sau các lần bị chặn', stillOpen?.status === 'serving', `trạng thái ${stillOpen?.status}`);

  const servedLine = lo?.items?.find((i) => i.menu_item_id === dish1.id);
  const keptLine = lo?.items?.find((i) => i.menu_item_id === dish2.id);
  const served = await api('POST', `/api/orders/${lo?.id}/items/${servedLine?.id}/served`, { token: waiter.token });
  check('Món 1 đã ra (served)', served.status === 200, `nhận ${served.status}`);

  const delServed = await api('DELETE', `/api/orders/${lo?.id}/items/${servedLine?.id}`, { token: waiter.token });
  check('H4: xoá món đã ra bị chặn → 409', delServed.status === 409, `nhận ${delServed.status}`);
  const decServed = await api('PUT', `/api/orders/${lo?.id}/items/${servedLine?.id}`,
    { token: waiter.token, body: { quantity: 1 } });
  check('H4: giảm số lượng món đã ra bị chặn → 409', decServed.status === 409, `nhận ${decServed.status}`);
  const wCancelItem = await api('POST', `/api/orders/${lo?.id}/items/${servedLine?.id}/cancel`,
    { token: waiter.token, body: { reason: 'Khách đổi ý' } });
  check('H4: phục vụ không huỷ được món đã ra → 403', wCancelItem.status === 403, `nhận ${wCancelItem.status}`);
  const cCancelNoReason = await api('POST', `/api/orders/${lo?.id}/items/${servedLine?.id}/cancel`,
    { token: cashier.token, body: {} });
  check('H4: thu ngân huỷ món mà không ghi lý do → 422', cCancelNoReason.status === 422, `nhận ${cCancelNoReason.status}`);
  const cCancel = await api('POST', `/api/orders/${lo?.id}/items/${servedLine?.id}/cancel`,
    { token: cashier.token, body: { reason: 'Món lỗi, khách trả lại' } });
  const afterCancel = cCancel.body?.data;
  const cancelledLine = afterCancel?.items?.find((i) => i.id === servedLine?.id);
  check('H4: thu ngân huỷ món đã ra kèm lý do → 200', cCancel.status === 200, JSON.stringify(cCancel.body).slice(0, 150));
  check('Món huỷ vẫn nằm trong đơn, trạng thái "cancelled", giữ lý do',
    cancelledLine?.status === 'cancelled' && cancelledLine?.reject_reason === 'Món lỗi, khách trả lại',
    JSON.stringify(cancelledLine).slice(0, 200));
  check('Tổng tiền đơn trừ đúng món đã huỷ', afterCancel?.total_amount === dish2.price,
    `kỳ vọng ${dish2.price}, nhận ${afterCancel?.total_amount}`);
  check('Huỷ lại món đã huỷ → 409', (await api('POST', `/api/orders/${lo?.id}/items/${servedLine?.id}/cancel`,
    { token: cashier.token, body: { reason: 'Lần hai' } })).status === 409);

  const incKept = await api('PUT', `/api/orders/${lo?.id}/items/${keptLine?.id}`,
    { token: waiter.token, body: { quantity: 2 } });
  check('Món chưa vào bếp vẫn sửa được số lượng → 200', incKept.status === 200, `nhận ${incKept.status}`);

  const auditLogs = (await api('GET', '/api/logs?limit=50', { token: admin.token })).body?.data || [];
  const cancelLog = auditLogs.find((l) => l.action === 'UPDATE_ORDER' && l.details?.change === 'item_cancelled');
  check('Nhật ký ghi món bị huỷ, số tiền và lý do',
    cancelLog?.details?.item === dish1.name && cancelLog?.details?.amount === dish1.price * 2
      && cancelLog?.details?.reason === 'Món lỗi, khách trả lại',
    JSON.stringify(cancelLog?.details || null).slice(0, 200));

  const lPreview = (await api('POST', '/api/invoices/preview', { token: cashier.token, body: { order_id: lo?.id } })).body?.data;
  const lCheckout = await api('POST', '/api/invoices', {
    token: cashier.token,
    body: { order_id: lo?.id, payment_method: 'cash', paid_amount: 10_000_000,
            vat_rate: 0, cashier_name: 'Nguoi Khac', payment_ref: 'GIA-MAO' },
  });
  const lInv = lCheckout.body?.data;
  check('Thanh toán đơn sau khi huỷ món', lCheckout.status === 201, JSON.stringify(lCheckout.body).slice(0, 150));
  check('H3: bỏ qua vat_rate=0 trong body, VAT theo cấu hình server',
    Number(lInv?.vat_rate) === Number(lPreview?.vat_rate) && Number(lPreview?.vat_rate) > 0
      && lInv?.vat_amount === lPreview?.vat_amount,
    `xem trước ${lPreview?.vat_rate}% / hoá đơn ${lInv?.vat_rate}%`);
  check('H3: bỏ qua cashier_name trong body, ghi tên tài khoản đăng nhập',
    lInv?.cashier_name === cashier.user?.full_name, `nhận "${lInv?.cashier_name}"`);
  check('H3: không nhận payment_ref từ body', !lInv?.payment_ref, `nhận "${lInv?.payment_ref}"`);
  check('Hoá đơn không có món đã huỷ, tiền hàng đúng',
    lInv?.items?.length === 1 && lInv?.total_amount === dish2.price * 2,
    `${lInv?.items?.length} dòng, ${lInv?.total_amount}`);

  // Route cũ POST /api/orders/:id/checkout cũng không nhận VAT/tên từ body
  await sleep(400);
  const legacyOrder = (await api('POST', '/api/orders', {
    token: waiter.token, body: { table_id: freeTable.id, items: [{ menu_item_id: dish3.id, quantity: 1 }] },
  })).body?.data;
  const legacy = await api('POST', `/api/orders/${legacyOrder?.id}/checkout`, {
    token: cashier.token, body: { payment_method: 'cash', vat_rate: 0, cashier_name: 'Nguoi Khac' },
  });
  check('H3: route cũ cũng bỏ qua vat_rate và cashier_name',
    legacy.status === 201 && Number(legacy.body?.data?.vat_rate) === Number(lPreview?.vat_rate)
      && legacy.body?.data?.cashier_name === cashier.user?.full_name,
    `nhận ${legacy.status}: VAT ${legacy.body?.data?.vat_rate}%, "${legacy.body?.data?.cashier_name}"`);

  // Thu ngân huỷ đơn kèm lý do vẫn được
  await sleep(400);
  const toCancel = (await api('POST', '/api/orders', {
    token: waiter.token, body: { table_id: freeTable.id, items: [{ menu_item_id: dish1.id, quantity: 1 }] },
  })).body?.data;
  const cDelete = await api('DELETE', `/api/orders/${toCancel?.id}`,
    { token: cashier.token, body: { reason: 'Khách bỏ về' } });
  check('Thu ngân huỷ đơn kèm lý do → 200', cDelete.status === 200 && cDelete.body?.data?.status === 'cancelled',
    `nhận ${cDelete.status}: ${cDelete.body?.message}`);

  // ─── M. Làm mới phiên đăng nhập (T12-H5) ─────────────────────────────────
  // Trước đây: hai lần làm mới trong cùng một giây sinh ra cùng một token → 500;
  // hai request song song cùng token cũ đều nhận token mới.
  section('M. Làm mới phiên đăng nhập song song');
  const refreshWith = (rt) => api('POST', '/api/auth/refresh', { body: { refresh_token: rt } });
  const fresh = await login('cashier');
  const pair = await Promise.all([refreshWith(fresh.refresh_token), refreshWith(fresh.refresh_token)]);
  const won = pair.filter((r) => r.status === 200);
  const lost = pair.filter((r) => r.status !== 200);
  check('H5: hai lần làm mới song song cùng một token → đúng 1 thành công, không có 500',
    won.length === 1 && lost.length === 1 && lost[0].status === 401, `nhận ${pair.map((r) => r.status).join(', ')}`);
  check('H5: request đến sau nhận REFRESH_ROTATED (không đăng xuất mọi thiết bị)',
    lost[0]?.body?.error?.code === 'REFRESH_ROTATED', JSON.stringify(lost[0]?.body).slice(0, 150));
  const chained = await refreshWith(won[0]?.body?.data?.refresh_token);
  check('H5: token mới của request thắng vẫn làm mới tiếp được', chained.status === 200, `nhận ${chained.status}`);
  const me = await api('GET', '/api/auth/me', { token: chained.body?.data?.token });
  check('H5: access token mới dùng được', me.status === 200 && me.body?.data?.username === 'cashier', `nhận ${me.status}`);

  const twoLogins = await Promise.all([1, 2].map(() =>
    api('POST', '/api/auth/login', { body: { username: 'cashier', password: '123' } })));
  check('H5: đăng nhập 2 lần cùng lúc → cả hai thành công, hai refresh token khác nhau',
    twoLogins.every((r) => r.status === 200)
      && twoLogins[0].body?.data?.refresh_token !== twoLogins[1].body?.data?.refresh_token,
    `nhận ${twoLogins.map((r) => r.status).join(', ')}`);

  const waitMs = 10_500 - (Date.now() - replayRotatedAt);
  if (waitMs > 0) await sleep(waitMs);
  const replay = await refreshWith(replayBase?.refresh_token);
  check('H5: dùng lại refresh token đã xoay vòng từ trước → 401 REFRESH_INVALID',
    replayRotated.status === 200 && replay.status === 401 && replay.body?.error?.code === 'REFRESH_INVALID',
    `xoay vòng ${replayRotated.status}, dùng lại ${replay.status} ${replay.body?.error?.code}`);
  const afterReplay = await refreshWith(replayRotated.body?.data?.refresh_token);
  check('H5: phát hiện dùng lại → thu hồi mọi phiên của tài khoản', afterReplay.status === 401, `nhận ${afterReplay.status}`);

  // ─── N. Danh sách không bị cắt (T12-H8) ──────────────────────────────────
  // Trước đây server lấy cứng 500 đơn / 500 hoá đơn / 1.000 nhật ký rồi cắt
  // trong RAM còn 50; client không đọc meta nên dòng thứ 51 trở đi biến mất.
  section('N. Danh sách phân trang ở server, không cắt ngầm');
  const boss = await login('admin');
  const getList = (path) => api('GET', path, { token: boss.token });

  const menuAll = await getList('/api/menu');
  check('H8: thực đơn không gửi page/limit → trả đủ mọi món',
    menuAll.status === 200 && menuAll.body.data.length === menuAll.body.meta?.total,
    `trả ${menuAll.body?.data?.length}/${menuAll.body?.meta?.total}`);
  const usersAll = await getList('/api/users');
  check('H8: danh sách nhân viên không gửi page/limit → trả đủ',
    usersAll.body?.data?.length === usersAll.body?.meta?.total, `trả ${usersAll.body?.data?.length}/${usersAll.body?.meta?.total}`);

  const p1 = (await getList('/api/orders?limit=2&page=1')).body;
  const p2 = (await getList('/api/orders?limit=2&page=2')).body;
  const overlap = (p1?.data || []).some((o) => (p2?.data || []).some((x) => x.id === o.id));
  check('H8: đơn hàng trang 1 và trang 2 khác nhau, cùng tổng, đúng số trang',
    p1?.data?.length === 2 && p2?.data?.length >= 1 && !overlap && p1.meta.total === p2.meta.total
      && p1.meta.pages === Math.ceil(p1.meta.total / 2), JSON.stringify(p1?.meta));
  const totalOf = async (q) => (await getList(`/api/orders?limit=1${q}`)).body?.meta?.total;
  const allOrders = await totalOf('');
  const byStatus = await Promise.all(['pending', 'serving', 'completed', 'cancelled'].map((st) => totalOf(`&status=${st}`)));
  check('H8: tổng đơn theo từng trạng thái cộng lại = tổng chung (không có trần 500)',
    byStatus.reduce((a, b) => a + b, 0) === allOrders, `tổng ${allOrders}, theo trạng thái ${byStatus.join(' + ')}`);

  const invFirst = (await getList('/api/invoices?limit=200')).body;
  const invPages = invFirst?.meta?.pages || 0;
  const invIds = new Set((invFirst?.data || []).map((i) => i.id));
  for (let pg = 2; pg <= Math.min(invPages, 30); pg++) {
    ((await getList(`/api/invoices?limit=200&page=${pg}`)).body?.data || []).forEach((i) => invIds.add(i.id));
  }
  check('H8: đi hết các trang hoá đơn → đủ đúng meta.total, không trùng',
    invPages <= 30 && invIds.size === invFirst?.meta?.total, `gom ${invIds.size}, meta.total ${invFirst?.meta?.total}`);

  const logFirst = (await getList('/api/logs?limit=500')).body;
  const logLast = (await getList(`/api/logs?limit=500&page=${logFirst?.meta?.pages}`)).body;
  check('H8: trang cuối nhật ký có đúng số dòng còn lại',
    logLast?.data?.length === logFirst.meta.total - (logFirst.meta.pages - 1) * 500,
    `tổng ${logFirst?.meta?.total}, trang ${logFirst?.meta?.pages} có ${logLast?.data?.length}`);

  // ─── O. Dựng lại báo cáo (T12-H9) ────────────────────────────────────────
  // Trước đây rebuild TRUNCATE hai bảng báo cáo ngoài transaction rồi nạp tối
  // đa 2000 hoá đơn: dashboard rỗng trong lúc chạy, thiếu hoá đơn cũ, hai lượt
  // cùng lúc cộng đôi, since ở tương lai xoá sạch, since sai → 500.
  section('O. Dựng lại báo cáo: đủ, không rỗng giữa chừng, không cộng đôi');
  const ALL_FROM = '2000-01-01T00:00:00.000Z';
  const allTo = () => new Date(Date.now() + 2 * 86400000).toISOString();
  const statsAll = async () =>
    (await getList(`/api/stats/overview?from=${ALL_FROM}&to=${allTo()}`)).body?.data?.summary || {};
  const statsToday = async () => (await getList('/api/stats/overview')).body?.data?.summary?.invoice_count;
  const invoiceTotal = async () => (await getList('/api/invoices?limit=1')).body?.meta?.total;
  const rebuild = (body = {}) => api('POST', '/api/stats/rebuild', { token: boss.token, body });

  const rb1 = await rebuild();
  const invCount = await invoiceTotal();
  const all1 = await statsAll();
  let revenueSum = 0;
  const revFirst = (await getList('/api/invoices?limit=200')).body;
  (revFirst?.data || []).forEach((i) => { revenueSum += i.final_amount; });
  for (let pg = 2; pg <= Math.min(revFirst?.meta?.pages || 0, 30); pg++) {
    ((await getList(`/api/invoices?limit=200&page=${pg}`)).body?.data || []).forEach((i) => { revenueSum += i.final_amount; });
  }
  check('H9: rebuild nạp đủ mọi hoá đơn — số hoá đơn và doanh thu khớp danh sách hoá đơn',
    rb1.status === 200 && rb1.body?.data?.invoices === invCount && all1.invoice_count === invCount
      && Math.round(all1.total_revenue) === Math.round(revenueSum),
    `HTTP ${rb1.status}, rebuild ${rb1.body?.data?.invoices}, báo cáo ${all1.invoice_count} hđ/${all1.total_revenue}đ,`
      + ` danh sách ${invCount} hđ/${revenueSum}đ`);

  const seen = [];
  let rebuilding = true;
  const rb2 = rebuild().finally(() => { rebuilding = false; });
  while (rebuilding && seen.length < 20) { seen.push((await statsAll()).invoice_count); await sleep(25); }
  const rb2Res = await rb2;
  check('H9: trong lúc rebuild, báo cáo vẫn đủ số (không còn rỗng giữa chừng)',
    rb2Res.status === 200 && seen.every((n) => n === invCount),
    `HTTP ${rb2Res.status}; ${seen.length} lần đọc: nhỏ nhất ${Math.min(...seen)}, đúng ${invCount}`);

  const both = await Promise.all([rebuild(), rebuild()]);
  const codes = both.map((r) => r.status);
  const afterBoth = await statsAll();
  check('H9: hai rebuild cùng lúc → không cộng đôi (lượt trùng nhận 409)',
    codes.includes(200) && codes.every((c) => c === 200 || c === 409) && afterBoth.invoice_count === invCount,
    `HTTP ${codes.join('/')}; báo cáo ${afterBoth.invoice_count}, đúng ${invCount}`);

  // Hoá đơn lập đúng lúc đang rebuild: phải được cộng đúng một lần
  const tO = (await getList('/api/tables?with_status=true')).body?.data
    ?.find((t) => t.state === 'empty' && t.is_active);
  const oO = await api('POST', '/api/orders', {
    token: boss.token, body: { table_id: tO?.id, items: [{ menu_item_id: dish1.id, quantity: 1 }] },
  });
  const [rbO, payO] = await Promise.all([
    rebuild(),
    api('POST', '/api/invoices', { token: boss.token, body: { order_id: oO.body?.data?.id, payment_method: 'cash' } }),
  ]);
  let cntO = 0;
  for (let i = 0; i < 30; i++) {
    cntO = (await statsAll()).invoice_count;
    if (cntO === invCount + 1) break;
    await sleep(150);
  }
  await sleep(600);
  const cntO2 = (await statsAll()).invoice_count;
  check('H9: hoá đơn lập trong lúc rebuild được cộng đúng một lần',
    rbO.status === 200 && payO.status === 201 && cntO2 === invCount + 1 && (await invoiceTotal()) === invCount + 1,
    `rebuild ${rbO.status}, thanh toán ${payO.status}; báo cáo ${cntO2}, đúng ${invCount + 1}`);

  const today0 = await statsToday();
  const r22 = await rebuild({ since: new Date(Date.now() + 60000).toISOString() });
  const today1 = await statsToday();
  check('H9 (R22): since ở tương lai không xoá báo cáo hôm nay',
    r22.status === 200 && today0 > 0 && today1 === today0, `HTTP ${r22.status}; hôm nay ${today0} → ${today1}`);

  const bad = await rebuild({ since: 'abc' });
  check('H9: since sai định dạng → 422, không 500', bad.status === 422, `HTTP ${bad.status}`);

  // ─── P. Dọn bàn khi khách còn món chờ duyệt (T12-M1, kịch bản R14) ───────
  // Trước đây: lượt gọi món vẫn nằm trong hàng đợi, nhân viên duyệt được → đơn
  // đã huỷ có món "confirmed" và mang tiền.
  section('P. Dọn bàn khi khách còn món chờ duyệt: không còn yêu cầu "mồ côi"');
  const tP = (await getList('/api/tables?with_status=true')).body?.data
    ?.find((t) => t.state === 'empty' && t.is_active);
  const sP = (await api('POST', `/api/public/session/${tP?.qr_slug}`, { body: { display_name: 'Khách M1' } })).body?.data;
  const subP = await api('POST', '/api/public/orders', {
    guestToken: sP?.token, body: { items: [{ menu_item_id: dish1.id, quantity: 2 }] },
  });
  const reqP = subP.body?.data?.request_id;
  const clearP = await api('POST', `/api/orders/clear-table/${tP?.id}`, { token: boss.token, body: { reason: 'Khách bỏ về' } });
  await sleep(500);
  const queueP = (await getList('/api/guest-requests/pending')).body?.data || [];
  check('M1: dọn bàn → lượt gọi món của khách rời hàng đợi chờ duyệt',
    subP.status === 201 && clearP.status === 200 && reqP && !queueP.some((r) => r.request_id === reqP),
    `gửi ${subP.status}, dọn bàn ${clearP.status}, còn trong hàng đợi: ${queueP.some((r) => r.request_id === reqP)}`);
  const reviewP = await api('POST', `/api/orders/guest-requests/${reqP}/review`, { token: boss.token, body: { approve: true } });
  check('M1: duyệt lượt gọi món của đơn đã huỷ → 409', reviewP.status === 409, `HTTP ${reviewP.status} ${reviewP.body?.message || ''}`);
  const orderP = (await getList(`/api/orders/${clearP.body?.data?.cancelled_order?.id}`)).body?.data;
  const stP = (orderP?.items || []).map((i) => i.status);
  check('M1: món chờ duyệt bị huỷ theo đơn, đơn đã huỷ không mang tiền',
    orderP?.status === 'cancelled' && stP.length > 0 && stP.every((s) => s === 'cancelled') && Number(orderP.total_amount) === 0,
    `đơn ${orderP?.status}, món ${stP.join(',')}, tiền ${orderP?.total_amount}`);
  const histP = (await getList(`/api/guest-requests/by-table/${tP?.id}`)).body?.data || [];
  check('M1: lượt gọi món của khách ghi trạng thái "Đã huỷ"',
    histP.find((r) => r.request_id === reqP)?.status === 'cancelled', `trạng thái ${histP.find((r) => r.request_id === reqP)?.status}`);

  // ─── Q. Huỷ giao dịch thanh toán online (T12-L14) ────────────────────────
  // Trước đây huỷ = đọc trạng thái rồi UPDATE vô điều kiện: hai lệnh huỷ cùng
  // lúc đều 200 (đo được 14/15 vòng), IPN "đã trả tiền" xen giữa bị ghi đè.
  section('Q. Huỷ giao dịch thanh toán online: kiểm và đổi trạng thái trong một lệnh');
  const tQ = (await getList('/api/tables?with_status=true')).body?.data?.find((t) => t.state === 'empty' && t.is_active);
  const oQ = (await api('POST', '/api/orders', {
    token: boss.token, body: { table_id: tQ?.id, items: [{ menu_item_id: dish1.id, quantity: 1 }] },
  })).body?.data;
  const pairs = [];
  for (let i = 0; i < 4; i++) {
    const txQ = (await api('POST', '/api/payments', { token: boss.token, body: { order_id: oQ?.id, provider: 'mock' } })).body?.data;
    const rs = await Promise.all([1, 2].map(() => api('POST', `/api/payments/${txQ?.id}/cancel`, { token: boss.token, body: {} })));
    pairs.push(rs.map((r) => r.status).sort().join('/'));
  }
  check('L14: hai lệnh huỷ cùng lúc một giao dịch → đúng một lệnh 200, lệnh kia 409',
    pairs.every((p) => p === '200/409'), `4 vòng: ${pairs.join(', ')}`);
  const txLate = (await api('POST', '/api/payments', { token: boss.token, body: { order_id: oQ?.id, provider: 'mock' } })).body?.data;
  const cancelLate = await api('POST', `/api/payments/${txLate?.id}/cancel`, { token: boss.token, body: {} });
  await api('POST', `/api/payments/mock/${txLate?.txn_ref}/complete`, { body: { result: 'success', amount: txLate?.amount } });
  const lateFinal = (await getList(`/api/payments/${txLate?.id}`)).body?.data;
  check('L14: huỷ rồi khách vẫn trả tiền → vẫn lập hoá đơn (đường đúng không đổi)',
    cancelLate.status === 200 && lateFinal?.status === 'succeeded' && Boolean(lateFinal?.invoice_code),
    `huỷ ${cancelLate.status}, cuối ${lateFinal?.status}, hoá đơn ${lateFinal?.invoice_code || '-'}`);

  // ─── R. Đăng xuất thu hồi refresh token (T12-M15) ────────────────────────
  // Web/mobile từng gọi /auth/logout không kèm body → server không biết thu hồi
  // token nào → refresh token cũ vẫn dùng được 30 ngày. Client nay gửi
  // { refresh_token }; ở đây giữ hợp đồng phía server mà client dựa vào.
  section('R. Đăng xuất thu hồi refresh token (T12-M15)');
  const devA = await login('waiter');
  const devB = await login('waiter');
  const out = await api('POST', '/api/auth/logout', { token: devA?.token, body: { refresh_token: devA?.refresh_token } });
  // Kiểm thiết bị B TRƯỚC: dùng lại token đã thu hồi bị coi là token replay (H5)
  // → server thu hồi mọi phiên của tài khoản, kể cả của B.
  const otherDev = await api('POST', '/api/auth/refresh', { body: { refresh_token: devB?.refresh_token } });
  check('M15: thiết bị khác của cùng tài khoản không bị đăng xuất theo', otherDev.status === 200, `nhận ${otherDev.status}`);
  const afterOut = await api('POST', '/api/auth/refresh', { body: { refresh_token: devA?.refresh_token } });
  check('M15: đăng xuất kèm refresh_token → token đó không làm mới được nữa',
    out.status === 200 && afterOut.status === 401 && afterOut.body?.error?.code === 'REFRESH_INVALID',
    `logout ${out.status}, refresh ${afterOut.status} ${afterOut.body?.error?.code}`);

  finish();
}

function finish() {
  console.log(`\n${'─'.repeat(60)}`);
  const total = passed + failed;
  if (failed === 0) {
    console.log(`${G}✓ TẤT CẢ ${total} KIỂM THỬ ĐỀU ĐẠT${N}\n`);
    process.exit(0);
  }
  console.log(`${R}✗ ${failed}/${total} kiểm thử KHÔNG ĐẠT${N} ${D}(${passed} đạt)${N}\n`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`\n${R}Lỗi khi chạy kiểm thử:${N}`, err);
  process.exit(1);
});
