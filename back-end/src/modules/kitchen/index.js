// =============================================================================
//  MODULE: kitchen — Màn hình bếp (Kitchen Display System)
// -----------------------------------------------------------------------------
//  Đúng như báo cáo mục J.3.1 dự kiến: thêm module này KHÔNG cần sửa module nào
//  khác ngoài việc ordering bổ sung trạng thái `cooking` cho dòng món.
//
//    • Đọc hàng đợi món qua contract của ordering.
//    • Nghe sự kiện đơn hàng để đẩy "kitchen:changed" xuống màn hình bếp.
//    • Món xong → báo phục vụ ("kitchen:item-ready") để ra món.
// =============================================================================
const contract = require('./contract');
const routes = require('./interface/kitchen-routes');
const EVENTS = require('../../platform/events/event-names');
const realtime = require('../../platform/realtime/realtime');

module.exports = {
  name: 'kitchen',
  description: 'Màn hình bếp: phiếu theo bàn, chờ nấu → đang nấu → xong, cảnh báo món chờ lâu, báo phục vụ ra món.',

  dependsOn: ['identity', 'ordering'],
  owns: [],

  routers: [{ path: '/api/kitchen', router: routes }],

  publishes: [],
  subscribes: [
    EVENTS.ORDER_CREATED, EVENTS.ORDER_ITEMS_ADDED, EVENTS.ORDER_UPDATED,
    EVENTS.ORDER_ITEM_CONFIRMED, EVENTS.ORDER_ITEM_COOKING,
    EVENTS.ORDER_CANCELLED, EVENTS.ORDER_COMPLETED, EVENTS.ORDER_MOVED, EVENTS.INVOICE_ISSUED,
  ],

  contract,

  async register({ eventBus }) {
    const notify = (event) => eventBus.subscribe(event, async (p) => {
      const payload = { reason: event, order_id: p.order_id, table_code: p.table_code };
      realtime.toRole('kitchen', 'kitchen:changed', payload);
      realtime.toRole('admin', 'kitchen:changed', payload);
    }, 'kitchen');

    [
      EVENTS.ORDER_CREATED, EVENTS.ORDER_ITEMS_ADDED, EVENTS.ORDER_UPDATED,
      EVENTS.ORDER_ITEM_CONFIRMED, EVENTS.ORDER_ITEM_COOKING,
      EVENTS.ORDER_CANCELLED, EVENTS.ORDER_COMPLETED, EVENTS.ORDER_MOVED, EVENTS.INVOICE_ISSUED,
    ].forEach(notify);

    // Món xong → báo phục vụ và thu ngân để ra món
    eventBus.subscribe(EVENTS.ORDER_UPDATED, async (p) => {
      if (p.change !== 'item_served') return;
      const payload = { order_id: p.order_id, table_code: p.table_code, item_id: p.item_id, item_name: p.item_name };
      realtime.toRole('waiter', 'kitchen:item-ready', payload);
      realtime.toRole('cashier', 'kitchen:item-ready', payload);
    }, 'kitchen');
  },

  async healthCheck() {
    const board = await contract.getBoard({ recentMinutes: 0 });
    return { ok: true, queued: board.stats.queued_items, cooking: board.stats.cooking_items };
  },
};
