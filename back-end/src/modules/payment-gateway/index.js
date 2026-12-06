// =============================================================================
//  MODULE: payment-gateway — Thanh toán online qua VNPay / MoMo
// -----------------------------------------------------------------------------
//  Trước đây VNPay/MoMo chỉ là "nhãn phương thức" trên hoá đơn. Module này gọi
//  API thật của cổng (sandbox hoặc production tuỳ biến môi trường), nhận IPN có
//  chữ ký, rồi nhờ billing lập hoá đơn — billing không biết gì về VNPay/MoMo.
//
//  Chiều phụ thuộc: payment-gateway → billing (một chiều). billing không phụ
//  thuộc ngược lại: hoá đơn online chỉ khác hoá đơn tiền mặt ở payment_method
//  và payment_ref.
// =============================================================================
const contract = require('./contract');
const routes = require('./interface/payment-routes');
const service = require('./application/payment-service');
const EVENTS = require('../../platform/events/event-names');
const realtime = require('../../platform/realtime/realtime');
const log = require('../../shared/logger').child('payment');

let sweeper = null;

module.exports = {
  name: 'payment-gateway',
  description: 'Thanh toán online VNPay / MoMo: tạo mã QR, nhận IPN có chữ ký, tự lập hoá đơn khi tiền về.',

  dependsOn: ['identity', 'billing'],
  owns: ['payment_transactions'],

  routers: [{ path: '/api/payments', router: routes }],

  publishes: [EVENTS.PAYMENT_CREATED, EVENTS.PAYMENT_SUCCEEDED, EVENTS.PAYMENT_FAILED],
  subscribes: [],

  contract,

  async register({ eventBus }) {
    const push = (event) => eventBus.subscribe(event, async (p) => {
      realtime.toRole('cashier', 'payment:updated', p);
      realtime.toRole('admin', 'payment:updated', p);
    }, 'payment-gateway');
    [EVENTS.PAYMENT_CREATED, EVENTS.PAYMENT_SUCCEEDED, EVENTS.PAYMENT_FAILED].forEach(push);

    const enabled = service.gateways().filter((g) => g.enabled).map((g) => g.provider);
    log.info(`Cổng thanh toán đang bật: ${enabled.length ? enabled.join(', ') : '(không có)'}`);

    // Tác vụ nền: chuyển giao dịch quá hạn sang "expired" mỗi phút
    if (!sweeper) {
      sweeper = setInterval(() => {
        service.sweepExpired().catch((err) => log.warn(`Không quét được giao dịch hết hạn: ${err.message}`));
      }, 60 * 1000);
      sweeper.unref();
    }
  },

  async healthCheck() {
    return { ok: true, gateways: service.gateways().filter((g) => g.enabled).map((g) => g.provider), last24h: await service.stats() };
  },
};
