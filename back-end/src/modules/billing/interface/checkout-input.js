// =============================================================================
//  MODULE billing · INTERFACE — Dữ liệu thanh toán được phép nhận từ request
// -----------------------------------------------------------------------------
//  validateBody chỉ KIỂM TRA các trường khai báo, không loại bỏ trường lạ. Nếu
//  chuyển nguyên req.body xuống service, client tự thêm được những trường mà
//  server phải tự quyết: thuế suất, tên thu ngân, mã giao dịch cổng thanh toán
//  (payment_ref)… (T12-H3). Vì vậy route chỉ chuyển xuống các trường dưới đây.
//  payment_ref vẫn dùng được, nhưng chỉ khi module payment-gateway gọi thẳng
//  service (không qua HTTP).
// =============================================================================
const { PAYMENT_METHODS } = require('../domain/invoice');

/** Quy tắc kiểm tra cho các trường thu ngân được quyết (dùng với validateBody). */
const CHECKOUT_FIELD_SCHEMA = Object.freeze({
  discount:       { type: 'number', min: 0 },
  discount_note:  { type: 'string', maxLength: 255 },
  payment_method: { enum: PAYMENT_METHODS },
  paid_amount:    { type: 'number', min: 0 },
  customer_phone: { type: 'string', maxLength: 20 },
  redeem_points:  { type: 'integer', min: 0 },
});

const CHECKOUT_FIELDS = Object.freeze(Object.keys(CHECKOUT_FIELD_SCHEMA));

/** Chỉ giữ các trường thu ngân được quyết định; trường khác (vat_rate, cashier_name, payment_ref…) bị bỏ. */
function pickCheckoutInput(body = {}) {
  const out = {};
  for (const k of CHECKOUT_FIELDS) {
    if (body?.[k] !== undefined) out[k] = body[k];
  }
  return out;
}

module.exports = { CHECKOUT_FIELD_SCHEMA, CHECKOUT_FIELDS, pickCheckoutInput };
