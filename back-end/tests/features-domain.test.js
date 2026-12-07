// =============================================================================
//  KIỂM THỬ ĐƠN VỊ — tầng domain của 5 module mới (không cần CSDL, không mạng)
//  Chạy: npm test
// =============================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const order = require('../src/modules/ordering/domain/order');
const ticket = require('../src/modules/kitchen/domain/ticket');
const member = require('../src/modules/loyalty/domain/member');
const payment = require('../src/modules/payment-gateway/domain/payment');
const resv = require('../src/modules/reservation/domain/reservation');
const stock = require('../src/modules/inventory/domain/stock');
const { normalizePhone } = require('../src/shared/phone');

// ─── ordering: trạng thái "đang nấu" ────────────────────────────────────────
test('ordering: món đang nấu vẫn được tính tiền', () => {
  const items = [
    { status: 'confirmed', total_price: 100 }, { status: 'cooking', total_price: 50 },
    { status: 'served', total_price: 25 }, { status: 'rejected', total_price: 999 },
  ];
  assert.equal(order.computeTotal(items), 175);
});

test('ordering: bếp không được nấu món chưa duyệt / đã từ chối', () => {
  assert.throws(() => order.assertKitchenTransition({ status: 'pending_confirm', item_name: 'Phở' }, 'cooking'), /chờ duyệt/);
  assert.throws(() => order.assertKitchenTransition({ status: 'rejected', item_name: 'Phở' }, 'served'));
  assert.doesNotThrow(() => order.assertKitchenTransition({ status: 'confirmed' }, 'cooking'));
  assert.doesNotThrow(() => order.assertKitchenTransition({ status: 'confirmed' }, 'served'));
  assert.doesNotThrow(() => order.assertKitchenTransition({ status: 'cooking' }, 'confirmed'));
});

// ─── kitchen: phiếu bếp ─────────────────────────────────────────────────────
test('kitchen: gom món theo bàn, phiếu trễ lên đầu', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const ago = (m) => new Date(now.getTime() - m * 60000).toISOString();
  const items = [
    { id: '1', order_id: 'A', table_code: 'T1', item_name: 'Phở', quantity: 2, status: 'confirmed', created_at: ago(5), menu_item_id: 'm1' },
    { id: '2', order_id: 'A', table_code: 'T1', item_name: 'Trà', quantity: 1, status: 'confirmed', created_at: ago(4), menu_item_id: 'm2' },
    { id: '3', order_id: 'B', table_code: 'T2', item_name: 'Phở', quantity: 1, status: 'confirmed', created_at: ago(20), menu_item_id: 'm1' },
    { id: '4', order_id: 'C', table_code: 'T3', item_name: 'Cơm', quantity: 1, status: 'cooking', created_at: ago(8), cooking_at: ago(2) },
    { id: '5', order_id: 'D', table_code: 'T4', item_name: 'Bún', quantity: 1, status: 'served', created_at: ago(30), served_at: ago(1) },
  ];
  const b = ticket.buildBoard(items, { lateAfterMinutes: 15, now });
  assert.equal(b.queued.length, 2);
  assert.equal(b.queued[0].order_id, 'B', 'phiếu chờ 20 phút (trễ) phải đứng đầu');
  assert.equal(b.queued[0].is_late, true);
  assert.equal(b.queued[1].items.length, 2);
  assert.equal(b.cooking.length, 1);
  assert.equal(b.done.length, 1);
  assert.equal(b.done[0].is_late, false, 'món đã xong không bị tính trễ');
  assert.equal(b.stats.late_items, 1);

  const dishes = ticket.aggregateByDish(items);
  assert.deepEqual(dishes[0], { item_name: 'Phở', queued: 3, cooking: 0, tables: ['T1', 'T2'], total: 3 });
  assert.ok(!dishes.some((d) => d.item_name === 'Bún'), 'món đã ra không còn trong danh sách cần làm');
});

// ─── loyalty ────────────────────────────────────────────────────────────────
test('loyalty: chuẩn hoá số điện thoại Việt Nam', () => {
  assert.equal(normalizePhone('+84 912 345 678'), '0912345678');
  assert.equal(normalizePhone('84912345678'), '0912345678');
  assert.equal(normalizePhone('0912.345.678'), '0912345678');
  assert.throws(() => normalizePhone('0212345678'));  // không phải đầu số di động
  assert.throws(() => normalizePhone('091234567'));   // thiếu số
  assert.equal(member.tryNormalizePhone(''), null);
});

test('loyalty: tích điểm theo hạng, làm tròn xuống', () => {
  assert.equal(member.pointsForAmount(259000, { earnPerAmount: 10000 }), 25);
  assert.equal(member.pointsForAmount(259000, { earnPerAmount: 10000, multiplier: 1.2 }), 31);
  assert.equal(member.pointsForAmount(9999, { earnPerAmount: 10000 }), 0);
  assert.equal(member.tierFor(0).code, 'member');
  assert.equal(member.tierFor(500).code, 'silver');
  assert.equal(member.tierFor(2500).code, 'gold');
});

test('loyalty: đổi điểm bị chặn theo số dư và % tạm tính', () => {
  const r = { pointValue: 1000, maxRedeemPercent: 50 };
  assert.equal(member.maxRedeemablePoints({ balance: 500, subtotal: 200000, ...r }), 100);
  assert.equal(member.maxRedeemablePoints({ balance: 30, subtotal: 200000, ...r }), 30);
  assert.equal(member.assertRedeemable(20, { balance: 30, subtotal: 200000, ...r }), 20000);
  assert.throws(() => member.assertRedeemable(31, { balance: 30, subtotal: 200000, ...r }), /còn 30 điểm/);
  assert.throws(() => member.assertRedeemable(101, { balance: 500, subtotal: 200000, ...r }), /tối đa 100/);
  assert.throws(() => member.assertRedeemable(0, { balance: 500, subtotal: 200000, ...r }));
});

// ─── payment-gateway ────────────────────────────────────────────────────────
test('payment: chuỗi ký VNPay sắp xếp khoá, mã hoá dấu cách thành +', () => {
  const data = payment.vnpSignData({ vnp_TxnRef: 'RM1', vnp_Amount: 10000, vnp_OrderInfo: 'Thanh toan don A', vnp_SecureHash: 'x', vnp_Empty: '' });
  assert.equal(data, 'vnp_Amount=10000&vnp_OrderInfo=Thanh+toan+don+A&vnp_TxnRef=RM1');
  const params = { vnp_TxnRef: 'RM1', vnp_Amount: '10000', vnp_OrderInfo: 'Thanh toan don A' };
  const expected = crypto.createHmac('sha512', 'SECRET').update(data).digest('hex');
  assert.equal(payment.vnpSign(params, 'SECRET'), expected);
  assert.equal(payment.vnpVerify({ ...params, vnp_SecureHash: expected.toUpperCase() }, 'SECRET'), true);
  assert.equal(payment.vnpVerify({ ...params, vnp_Amount: '10001', vnp_SecureHash: expected }, 'SECRET'), false);
  assert.equal(payment.vnpVerify({ ...params, vnp_SecureHash: expected }, ''), false, 'không có khoá thì không bao giờ hợp lệ');
});

test('payment: chữ ký MoMo theo đúng thứ tự trường cố định', () => {
  const raw = payment.momoRaw(payment.MOMO_RESULT_FIELDS, { accessKey: 'AK', amount: '1000', orderId: 'RM1', resultCode: 0 });
  assert.ok(raw.startsWith('accessKey=AK&amount=1000&extraData=&message=&orderId=RM1'));
  const data = { partnerCode: 'P', orderId: 'RM1', requestId: 'r', amount: '1000', orderInfo: 'x', orderType: 'momo_wallet',
    transId: '1', resultCode: 0, message: 'ok', payType: 'qr', responseTime: 1, extraData: '' };
  const sig = payment.momoSignResult({ ...data, accessKey: 'AK' }, 'SK');
  assert.equal(payment.momoVerifyResult({ ...data, signature: sig }, { accessKey: 'AK', secretKey: 'SK' }), true);
  assert.equal(payment.momoVerifyResult({ ...data, amount: '999', signature: sig }, { accessKey: 'AK', secretKey: 'SK' }), false);
});

test('payment: quyết định xử lý kết quả cổng', () => {
  const t = { status: 'pending', amount: '140400.00' };
  assert.equal(payment.decide(t, { success: true, amount: 140400 }).action, 'complete');
  assert.equal(payment.decide(t, { success: true, amount: 140300 }).action, 'reject');
  assert.equal(payment.decide(t, { success: false, amount: 140400 }).action, 'fail');
  assert.equal(payment.decide({ ...t, status: 'succeeded' }, { success: true, amount: 140400 }).action, 'ignore');
  assert.equal(payment.decide({ ...t, status: 'cancelled' }, { success: true, amount: 140400 }).action, 'complete',
    'khách trả bằng mã đã huỷ: tiền đã đi, vẫn phải ghi nhận');
  assert.equal(payment.decide(null, { success: true, amount: 1 }).action, 'ignore');
});

test('payment: mã giao dịch chỉ gồm chữ và số, ngày giờ VNPay theo GMT+7', () => {
  assert.match(payment.newTxnRef(), /^RM\d{12}[0-9A-F]{6}$/);
  assert.equal(payment.vnpDate('2026-12-07T05:30:00Z'), '20261207123000');
});

// ─── reservation ────────────────────────────────────────────────────────────
const RULES = { openHour: 9, closeHour: 22, maxDaysAhead: 30 };

test('reservation: chọn bàn nhỏ nhất đủ chỗ và không trùng giờ', () => {
  const tables = [
    { id: 'a', code: 'A', capacity: 2 }, { id: 'b', code: 'B', capacity: 4 },
    { id: 'c', code: 'C', capacity: 8 }, { id: 'd', code: 'D', capacity: 4, is_active: false },
  ];
  const s = new Date('2026-12-08T12:00:00Z'); const e = new Date('2026-12-08T14:00:00Z');
  assert.equal(resv.pickTable(tables, [], { partySize: 3, start: s, end: e }).id, 'b');
  const busy = [{ id: 'x', table_id: 'b', reserved_at: '2026-12-08T13:00:00Z', ends_at: '2026-12-08T15:00:00Z' }];
  assert.equal(resv.pickTable(tables, busy, { partySize: 3, start: s, end: e }).id, 'c');
  assert.equal(resv.pickTable(tables, busy, { partySize: 3, start: s, end: e, excludeId: 'x' }).id, 'b', 'sửa chính lượt đặt đó thì không tự chặn mình');
  const touching = [{ id: 'y', table_id: 'b', reserved_at: '2026-12-08T14:00:00Z', ends_at: '2026-12-08T16:00:00Z' }];
  assert.equal(resv.pickTable(tables, touching, { partySize: 3, start: s, end: e }).id, 'b', 'kết thúc 14:00, lượt sau bắt đầu 14:00 không tính là chồng');
  assert.equal(resv.pickTable(tables, [], { partySize: 9, start: s, end: e }), null);
});

test('reservation: kiểm tra giờ mở cửa theo giờ Việt Nam', () => {
  const now = new Date('2026-12-07T01:00:00Z'); // 8:00 sáng VN
  const ok = resv.assertValidRequest({ customer_name: 'An', party_size: 2, reserved_at: '2026-12-08T19:00:00+07:00' }, RULES, { now });
  assert.equal(ok.party_size, 2);
  assert.throws(() => resv.assertValidRequest({ customer_name: 'An', party_size: 2, reserved_at: '2026-12-08T08:00:00+07:00' }, RULES, { now }), /không hợp lệ/);
  assert.throws(() => resv.assertValidRequest({ customer_name: 'An', party_size: 2, reserved_at: '2026-12-08T21:30:00+07:00' }, RULES, { now }));
  assert.throws(() => resv.assertValidRequest({ customer_name: 'An', party_size: 2, reserved_at: '2026-12-07T08:10:00+07:00' }, RULES, { now }), /không hợp lệ/);
  assert.throws(() => resv.assertValidRequest({ customer_name: 'An', party_size: 2, reserved_at: '2027-03-01T19:00:00+07:00' }, RULES, { now }));
});

test('reservation: máy trạng thái và khung giờ', () => {
  assert.doesNotThrow(() => resv.assertTransition('pending', 'confirmed'));
  assert.throws(() => resv.assertTransition('pending', 'seated'));
  assert.throws(() => resv.assertTransition('cancelled', 'confirmed'));
  assert.match(resv.newCode(), /^DB[A-HJ-NP-Z2-9]{6}$/);
  const slots = resv.availability([{ id: 't', code: 'T', capacity: 4 }], [], {
    date: '2026-12-08', partySize: 2, durationMinutes: 120, rules: RULES, now: new Date('2026-12-07T00:00:00Z'),
  });
  assert.equal(slots[0].time, '09:00');
  assert.equal(slots[slots.length - 1].time, '21:00');
  assert.ok(slots.every((s) => s.available));
});

test('reservation: chặn đặt ảo trên form công khai (T12-H11)', () => {
  const ok = { upcomingByPhone: 0, pendingInWindow: 0, activeTables: 10 };
  assert.doesNotThrow(() => resv.assertCanRequestOnline(ok));
  assert.doesNotThrow(() => resv.assertCanRequestOnline({ ...ok, upcomingByPhone: resv.MAX_UPCOMING_PER_PHONE - 1 }));
  assert.throws(() => resv.assertCanRequestOnline({ ...ok, upcomingByPhone: resv.MAX_UPCOMING_PER_PHONE }),
    (e) => e.status === 409 && /Số điện thoại/.test(e.message));
  // Yêu cầu chờ xác nhận trùng khung giờ không vượt số bàn đang hoạt động
  assert.doesNotThrow(() => resv.assertCanRequestOnline({ ...ok, pendingInWindow: 9 }));
  assert.throws(() => resv.assertCanRequestOnline({ ...ok, pendingInWindow: 10 }), (e) => e.status === 409);
  assert.throws(() => resv.assertCanRequestOnline({ ...ok, activeTables: 0, pendingInWindow: 1 }), (e) => e.status === 409);
  // Lượt chờ xác nhận không giữ bàn → không làm khung giờ "hết bàn"
  const pendingNoTable = [{ id: 'p', table_id: null, reserved_at: '2026-12-08T12:00:00Z', ends_at: '2026-12-08T14:00:00Z' }];
  assert.ok(resv.pickTable([{ id: 't', code: 'T', capacity: 4 }], pendingNoTable,
    { partySize: 2, start: new Date('2026-12-08T12:00:00Z'), end: new Date('2026-12-08T14:00:00Z') }));
});

// ─── inventory ──────────────────────────────────────────────────────────────
test('inventory: tiêu hao theo định mức, không sai số thập phân', () => {
  const recipes = [
    { menu_item_id: 'pho', ingredient_id: 'bo', quantity: '0.1' },
    { menu_item_id: 'pho', ingredient_id: 'banh', quantity: '0.2' },
    { menu_item_id: 'bun', ingredient_id: 'bo', quantity: '0.2' },
  ];
  const use = stock.consumptionFor([{ menu_item_id: 'pho', quantity: 3 }, { menu_item_id: 'bun', quantity: 1 }, { menu_item_id: 'tra', quantity: 5 }], recipes);
  assert.equal(use.get('bo'), 0.5);
  assert.equal(use.get('banh'), 0.6);
  assert.equal(use.size, 2, 'món không có định mức (trà) không trừ kho');
});

test('inventory: số phần còn làm được và mức tồn', () => {
  const lines = [{ ingredient_id: 'bo', quantity: 0.15 }, { ingredient_id: 'banh', quantity: 0.2 }];
  assert.equal(stock.portionsAvailable(lines, new Map([['bo', 1], ['banh', 3]])), 6);
  assert.equal(stock.portionsAvailable(lines, new Map([['bo', -2], ['banh', 3]])), 0);
  assert.equal(stock.portionsAvailable([], new Map()), null);
  assert.equal(stock.stockLevel({ quantity: 0, min_quantity: 1 }), 'out');
  assert.equal(stock.stockLevel({ quantity: 0.5, min_quantity: 1 }), 'low');
  assert.equal(stock.stockLevel({ quantity: 2, min_quantity: 1 }), 'ok');
  assert.throws(() => stock.assertRecipeLines([{ ingredient_id: 'a', quantity: 1 }, { ingredient_id: 'a', quantity: 2 }]), /không hợp lệ/);
});
