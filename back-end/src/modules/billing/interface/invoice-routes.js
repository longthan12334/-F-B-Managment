// =============================================================================
//  MODULE billing · INTERFACE — REST /api/invoices
// =============================================================================
const express = require('express');
const service = require('../application/checkout-service');
const identity = require('../../identity/contract');
const { ok, created, paged, pageQuery, asyncHandler } = require('../../../shared/http');
const { validateBody, validateParams } = require('../../../shared/validation');
const { CHECKOUT_FIELD_SCHEMA, pickCheckoutInput } = require('./checkout-input');

const router = express.Router();
const idParam = validateParams({ id: { required: true, type: 'uuid' } });

router.use(identity.requireAuth);

// Không có vat_rate / cashier_name: thuế lấy từ cấu hình, tên thu ngân lấy từ
// tài khoản đăng nhập (T12-H3). Client cũ còn gửi thì bị bỏ qua.
const checkoutSchema = {
  order_id: { required: true, type: 'uuid' },
  ...CHECKOUT_FIELD_SCHEMA,
};

const previewSchema = {
  order_id: { required: true, type: 'uuid' },
  discount: { type: 'number', min: 0 },
  customer_phone: { type: 'string', maxLength: 20 },
  redeem_points:  { type: 'integer', min: 0 },
};

/**
 * Xem trước số tiền phải thu của một đơn (không ghi gì). Màn thanh toán web và
 * mobile hiển thị các con số này thay vì tự tính ở client (T12-H2).
 */
router.post('/preview',
  identity.requirePermission('invoice.checkout'),
  validateBody(previewSchema),
  asyncHandler(async (req, res) =>
    ok(res, await service.previewCheckout(req.body.order_id, req.body))
  )
);

/** Lập hoá đơn & thu tiền cho một đơn đang mở. */
router.post('/',
  identity.requirePermission('invoice.checkout'),
  validateBody(checkoutSchema),
  asyncHandler(async (req, res) =>
    created(res, await service.checkout(req.body.order_id, pickCheckoutInput(req.body), req.user), 'Thanh toán thành công')
  )
);

router.get('/', identity.requirePermission('invoice.read'), asyncHandler(async (req, res) => {
  const { page, limit, offset } = pageQuery(req.query);
  const { items, total } = await service.listInvoicesPage({
    table_code: req.query.table_code,
    cashier_name: req.query.cashier_name,
    cashier_id: req.query.cashier_id,
    payment_method: req.query.payment_method,
    from: req.query.from,
    to: req.query.to,
  }, { limit, offset });
  return paged(res, { items, total, page, limit, message: `Danh sách hoá đơn (${total})` });
}));

router.get('/:id', identity.requirePermission('invoice.read'), idParam, asyncHandler(async (req, res) =>
  ok(res, await service.getInvoice(req.params.id))
));

module.exports = router;
