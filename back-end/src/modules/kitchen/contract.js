// =============================================================================
//  MODULE kitchen · CONTRACT
// -----------------------------------------------------------------------------
//  Hiện chưa module nào phụ thuộc kitchen; contract để sẵn cho báo cáo/giám sát.
// =============================================================================
const service = require('./application/kitchen-service');

module.exports = {
  /** Bảng phiếu bếp hiện tại. */
  getBoard: service.getBoard,
};
