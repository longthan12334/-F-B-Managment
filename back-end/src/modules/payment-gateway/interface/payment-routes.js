// =============================================================================
//  MODULE payment-gateway · INTERFACE — REST /api/payments
// -----------------------------------------------------------------------------
//  Hai nhóm endpoint:
//   • CÔNG KHAI (cổng thanh toán và trình duyệt khách gọi): IPN, return URL,
//     trang cổng giả lập, trạng thái rút gọn. Xác thực bằng CHỮ KÝ của cổng,
//     không bằng JWT.
//   • NHÂN VIÊN (JWT): tạo / xem / huỷ giao dịch.
// =============================================================================
const express = require('express');
const service = require('../application/payment-service');
const repo = require('../infrastructure/payment-repository');
const identity = require('../../identity/contract');
const { config } = require('../../../shared/config');
const { ok, created, asyncHandler } = require('../../../shared/http');
const { validateBody, validateParams } = require('../../../shared/validation');
const { PROVIDERS } = require('../domain/payment');

const router = express.Router();
const idParam = validateParams({ id: { required: true, type: 'uuid' } });
const auth = identity.requireAuth;

const resultUrl = (ref, status) =>
  `${config.payment.publicWebUrl}/payment/result?txn=${encodeURIComponent(ref || '')}&status=${encodeURIComponent(status || 'unknown')}`;

// ═════════════════════════════ CÔNG KHAI ═════════════════════════════════════

/**
 * IPN của VNPay (GET, server VNPay gọi). Phải trả JSON {RspCode, Message}
 * đúng bảng mã của VNPay; VNPay tự gọi lại nếu không nhận được '00'/'02'.
 */
router.get('/vnpay/ipn', asyncHandler(async (req, res) => {
  const r = await service.handleCallback('vnpay', req.query, { channel: 'ipn' });
  const map = {
    ok: ['00', 'Confirm Success'],
    already: ['02', 'Order already confirmed'],
    not_found: ['01', 'Order not found'],
    amount_mismatch: ['04', 'Invalid amount'],
    invalid_signature: ['97', 'Invalid signature'],
    failed: ['00', 'Confirm Success'],
  };
  const [RspCode, Message] = map[r.code] || ['99', 'Unknown error'];
  res.status(200).json({ RspCode, Message });
}));

/** VNPay chuyển trình duyệt khách về đây sau khi thanh toán. */
router.get('/vnpay/return', asyncHandler(async (req, res) => {
  const r = await service.handleCallback('vnpay', req.query, { channel: 'return' });
  res.redirect(302, resultUrl(req.query.vnp_TxnRef, r.txn?.status || r.code));
}));

/** IPN của MoMo (POST JSON). MoMo chỉ cần HTTP 204. */
router.post('/momo/ipn', asyncHandler(async (req, res) => {
  await service.handleCallback('momo', req.body || {}, { channel: 'ipn' });
  res.status(204).end();
}));

router.get('/momo/return', asyncHandler(async (req, res) => {
  const r = await service.handleCallback('momo', req.query, { channel: 'return' });
  res.redirect(302, resultUrl(req.query.orderId, r.txn?.status || r.code));
}));

/** Trạng thái rút gọn cho trang kết quả công khai. */
router.get('/public/status/:ref', asyncHandler(async (req, res) =>
  ok(res, await service.getPublicStatus(String(req.params.ref).slice(0, 64)))
));

// ─── Cổng giả lập: trang "ngân hàng" tối giản để demo không cần tài khoản ───
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

router.get('/mock/:ref', asyncHandler(async (req, res) => {
  if (!config.payment.mockEnabled) return res.status(404).send('Not found');
  const t = await repo.findByRef(String(req.params.ref));
  if (!t || t.provider !== 'mock') return res.status(404).send('Không tìm thấy giao dịch');
  const amount = Math.round(Number(t.amount));
  // Trang HTML tĩnh: nới CSP vừa đủ cho style nội tuyến và form gửi về chính máy
  // chủ. form-action phải cho phép cả trang web: trình duyệt áp CSP lên cả lần
  // chuyển hướng sau khi gửi form (khi chạy dev web và API khác origin).
  let webOrigin = '';
  try { webOrigin = new URL(config.payment.publicWebUrl).origin; } catch { /* để trống */ }
  res.setHeader('Content-Security-Policy',
    `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${webOrigin}; base-uri 'none'`);
  res.type('html').send(`<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Cổng thanh toán giả lập</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f3f6;margin:0;padding:24px;color:#1a1c1e}
.c{max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:24px;box-shadow:0 4px 14px rgba(0,0,0,.08)}
h1{font-size:18px;margin:0 0 4px}.m{color:#6f797a;font-size:13px}.a{font-size:32px;font-weight:700;color:#0d5c63;margin:20px 0}
button{width:100%;padding:14px;border:0;border-radius:10px;font-size:16px;font-weight:600;margin-top:10px;cursor:pointer}
.ok{background:#0d5c63;color:#fff}.no{background:#eee;color:#b91c1c}.w{background:#fff7ed;color:#9a3412;padding:10px;border-radius:8px;font-size:12px;margin-top:16px}</style>
</head><body><div class="c"><h1>Cổng thanh toán giả lập</h1>
<div class="m">Đơn ${esc(t.order_code)} · Bàn ${esc(t.table_code)} · Mã GD ${esc(t.txn_ref)}</div>
<div class="a">${amount.toLocaleString('vi-VN')} ₫</div>
<div class="m">Trạng thái: ${esc(t.status)}</div>
<form method="post" action="${esc(`/api/payments/mock/${t.txn_ref}/complete`)}">
<input type="hidden" name="amount" value="${amount}">
<button class="ok" name="result" value="success">Xác nhận thanh toán</button>
<button class="no" name="result" value="fail">Huỷ giao dịch</button></form>
<div class="w">Chỉ dùng để chạy thử. Cổng này luôn tắt khi NODE_ENV=production.</div></div></body></html>`);
}));

router.post('/mock/:ref/complete', asyncHandler(async (req, res) => {
  if (!config.payment.mockEnabled) return res.status(404).send('Not found');
  const ref = String(req.params.ref);
  const r = await service.handleCallback('mock', { txn_ref: ref, result: req.body?.result, amount: req.body?.amount }, { channel: 'return' });
  if (req.is('application/json')) return ok(res, r);
  return res.redirect(302, resultUrl(ref, r.txn?.status || r.code));
}));

// ═════════════════════════════ NHÂN VIÊN ═════════════════════════════════════

/** Các cổng đang bật — màn hình thu ngân chỉ hiện nút cho cổng đã cấu hình. */
router.get('/gateways', auth, identity.requirePermission('payment.read'),
  asyncHandler(async (_req, res) => ok(res, service.gateways())));

router.post('/', auth, identity.requirePermission('payment.create'),
  validateBody({
    order_id:       { required: true, type: 'uuid' },
    provider:       { required: true, enum: PROVIDERS },
    discount:       { type: 'number', min: 0 },
    discount_note:  { type: 'string', maxLength: 255 },
    customer_phone: { type: 'string', maxLength: 20 },
    redeem_points:  { type: 'integer', min: 0 },
  }),
  asyncHandler(async (req, res) =>
    created(res, await service.createPayment(req.body, req.user, { ip: req.ip }), 'Đã tạo giao dịch, mời khách quét mã'))
);

router.get('/', auth, identity.requirePermission('payment.read'), asyncHandler(async (req, res) => {
  const items = await service.listPayments({ order_id: req.query.order_id, status: req.query.status, limit: req.query.limit });
  return ok(res, items, { meta: { total: items.length, stats: await service.stats() } });
}));

router.get('/:id', auth, identity.requirePermission('payment.read'), idParam,
  asyncHandler(async (req, res) => ok(res, await service.getPayment(req.params.id))));

router.post('/:id/cancel', auth, identity.requirePermission('payment.create'), idParam,
  asyncHandler(async (req, res) => ok(res, await service.cancelPayment(req.params.id, req.user), { message: 'Đã huỷ giao dịch' })));

router.post('/:id/resolve', auth, identity.requirePermission('payment.create'), idParam,
  validateBody({ note: { required: true, type: 'string', maxLength: 500 } }),
  asyncHandler(async (req, res) =>
    ok(res, await service.resolveReview(req.params.id, req.body, req.user), { message: 'Đã đánh dấu đã xử lý' })));

module.exports = router;
