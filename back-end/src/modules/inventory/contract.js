// =============================================================================
//  MODULE inventory · CONTRACT
// -----------------------------------------------------------------------------
//  Để sẵn cho màn hình bếp / thực đơn muốn biết món nào sắp hết nguyên liệu.
// =============================================================================
const service = require('./application/inventory-service');

module.exports = {
  /** Mỗi món còn làm được bao nhiêu phần. */
  menuAvailability: service.menuAvailability,

  /** Nguyên liệu dưới ngưỡng / hết. */
  alerts: service.alerts,
};
