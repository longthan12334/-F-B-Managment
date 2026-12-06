// =============================================================================
//  MODULE: loyalty — Khách hàng thân thiết
// -----------------------------------------------------------------------------
//  Tích điểm theo SĐT khách đọc tại quầy, đổi điểm trừ tiền hoá đơn, hạng
//  thành viên Bạc/Vàng. Chỉ phụ thuộc identity; billing phụ thuộc NGƯỢC lại
//  loyalty (để trừ điểm trong cùng transaction), nên loyalty không được gọi
//  billing — nó chỉ nghe sự kiện hoá đơn.
// =============================================================================
const contract = require('./contract');
const routes = require('./interface/loyalty-routes');
const service = require('./application/loyalty-service');
const EVENTS = require('../../platform/events/event-names');
const realtime = require('../../platform/realtime/realtime');

module.exports = {
  name: 'loyalty',
  description: 'Khách hàng thân thiết: tích điểm theo số điện thoại, đổi điểm trừ tiền, hạng thành viên.',

  dependsOn: ['identity'],
  owns: ['loyalty_members', 'loyalty_transactions'],

  routers: [{ path: '/api/loyalty', router: routes }],

  publishes: [EVENTS.LOYALTY_POINTS_EARNED],
  subscribes: [EVENTS.INVOICE_ISSUED],

  contract,

  async register({ eventBus }) {
    eventBus.subscribe(EVENTS.INVOICE_ISSUED, async (p) => { await service.earnFromInvoice(p); }, 'loyalty');
    eventBus.subscribe(EVENTS.LOYALTY_POINTS_EARNED, async (p) => {
      realtime.toRole('cashier', 'loyalty:earned', p);
      realtime.toRole('admin', 'loyalty:earned', p);
    }, 'loyalty');
  },

  async healthCheck() {
    const s = await service.stats();
    return { ok: true, members: s.members };
  },
};
