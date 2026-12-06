// =============================================================================
//  MODULE: reservation — Đặt bàn trước
// -----------------------------------------------------------------------------
//  Khách đặt qua web (không cần tài khoản), nhận mã xác nhận; nhân viên xác
//  nhận / xếp bàn / đánh dấu khách tới. Bàn lấy qua contract của dining;
//  chống đặt chồng giờ bằng ràng buộc EXCLUDE trong PostgreSQL.
// =============================================================================
const contract = require('./contract');
const routes = require('./interface/reservation-routes');
const service = require('./application/reservation-service');
const EVENTS = require('../../platform/events/event-names');
const realtime = require('../../platform/realtime/realtime');
const log = require('../../shared/logger').child('reservation');

let sweeper = null;

module.exports = {
  name: 'reservation',
  description: 'Đặt bàn trước: khách đặt online nhận mã xác nhận, nhân viên xác nhận/xếp bàn, chống đặt chồng giờ.',

  dependsOn: ['identity', 'dining'],
  owns: ['reservations'],

  routers: [{ path: '/api/reservations', router: routes }],

  publishes: [EVENTS.RESERVATION_CREATED, EVENTS.RESERVATION_UPDATED],
  subscribes: [],

  contract,

  async register({ eventBus }) {
    const push = (event) => eventBus.subscribe(event, async (p) => {
      realtime.toStaff('reservations:changed', p);
    }, 'reservation');
    push(EVENTS.RESERVATION_CREATED);
    push(EVENTS.RESERVATION_UPDATED);

    // Tác vụ nền: quá giờ hẹn mà khách chưa tới → "không đến", trả bàn
    if (!sweeper) {
      sweeper = setInterval(() => {
        service.sweepNoShows()
          .then((n) => { if (n) log.info(`Đánh dấu ${n} lượt đặt không đến`); })
          .catch((err) => log.warn(`Không quét được lượt đặt quá giờ: ${err.message}`));
      }, 5 * 60 * 1000);
      sweeper.unref();
    }
  },

  async healthCheck() {
    return { ok: true, today: await service.todayStats() };
  },
};
