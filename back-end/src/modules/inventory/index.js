// =============================================================================
//  MODULE: inventory — Kho nguyên liệu
// -----------------------------------------------------------------------------
//  Nguyên liệu, định mức theo món, nhập kho / huỷ hỏng / kiểm kê, tự trừ kho
//  khi hoá đơn phát hành, cảnh báo sắp hết qua realtime.
//  Phụ thuộc: catalog (tên món), ordering (món của đơn để trừ kho).
// =============================================================================
const contract = require('./contract');
const routes = require('./interface/inventory-routes');
const service = require('./application/inventory-service');
const EVENTS = require('../../platform/events/event-names');
const realtime = require('../../platform/realtime/realtime');

module.exports = {
  name: 'inventory',
  description: 'Kho nguyên liệu: định mức món, nhập/kiểm kê/huỷ hỏng, tự trừ kho khi bán, cảnh báo sắp hết.',

  dependsOn: ['identity', 'catalog', 'ordering'],
  owns: ['inventory_ingredients', 'inventory_recipes', 'inventory_movements'],

  routers: [{ path: '/api/inventory', router: routes }],

  publishes: [EVENTS.INVENTORY_STOCK_CHANGED, EVENTS.INVENTORY_LOW_STOCK],
  subscribes: [EVENTS.INVOICE_ISSUED],

  contract,

  async register({ eventBus }) {
    eventBus.subscribe(EVENTS.INVOICE_ISSUED, async (p) => { await service.consumeForInvoice(p); }, 'inventory');

    eventBus.subscribe(EVENTS.INVENTORY_LOW_STOCK, async (p) => {
      realtime.toRole('admin', 'inventory:low', p);
      realtime.toRole('kitchen', 'inventory:low', p);
    }, 'inventory');
    eventBus.subscribe(EVENTS.INVENTORY_STOCK_CHANGED, async (p) => {
      realtime.toRole('admin', 'inventory:changed', p);
      realtime.toRole('kitchen', 'inventory:changed', p);
    }, 'inventory');
  },

  async healthCheck() {
    const s = await service.stats();
    return { ok: true, ingredients: s.ingredients, low: s.low_stock, out: s.out_of_stock };
  },
};
