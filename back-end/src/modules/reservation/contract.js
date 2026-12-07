// =============================================================================
//  MODULE reservation · CONTRACT
// -----------------------------------------------------------------------------
//  Để sẵn cho module khác (ví dụ sơ đồ bàn muốn hiện "bàn đã đặt lúc 19:00").
// =============================================================================
const service = require('./application/reservation-service');

module.exports = {
  /** Lượt đặt sắp tới trong `hours` giờ. */
  upcoming: service.upcoming,
};
