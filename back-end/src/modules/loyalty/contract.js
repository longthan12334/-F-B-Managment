// =============================================================================
//  MODULE loyalty · CONTRACT
// -----------------------------------------------------------------------------
//  Người dùng: billing — xem trước và trừ điểm trong transaction lập hoá đơn.
//  Cộng điểm KHÔNG có trong contract: loyalty tự nghe INVOICE_ISSUED.
// =============================================================================
const service = require('./application/loyalty-service');
const domain = require('./domain/member');

module.exports = {
  /** Chuẩn hoá SĐT (ném 422 nếu sai) — billing dùng để lưu SĐT thống nhất. */
  normalizePhone: domain.normalizePhone,

  /** Xem trước đổi điểm, không ghi gì. */
  previewRedeem: service.previewRedeem,

  /** Trừ điểm trong transaction của bên gọi. */
  redeemWithin: service.redeemWithin,
};
