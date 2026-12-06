// =============================================================================
//  MODULE payment-gateway · CONTRACT
// -----------------------------------------------------------------------------
//  Chưa module nào phụ thuộc payment-gateway. Để sẵn cho báo cáo đối soát.
// =============================================================================
const service = require('./application/payment-service');

module.exports = {
  /** Danh sách giao dịch theo bộ lọc. */
  listPayments: service.listPayments,

  /** Các cổng đang bật. */
  gateways: service.gateways,
};
