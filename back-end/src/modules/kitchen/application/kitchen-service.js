// =============================================================================
//  MODULE kitchen · APPLICATION — Use-case màn hình bếp
// -----------------------------------------------------------------------------
//  kitchen KHÔNG sở hữu bảng nào: trạng thái món vẫn nằm trong order_items của
//  ordering (nguồn sự thật duy nhất). kitchen chỉ đọc và yêu cầu chuyển trạng
//  thái qua contract của ordering — đúng như báo cáo mục J.3.1 dự kiến.
// =============================================================================
const ordering = require('../../ordering/contract');
const domain = require('../domain/ticket');
const { config } = require('../../../shared/config');
const { AppError } = require('../../../shared/errors');

async function getBoard({ recentMinutes = 10 } = {}) {
  const items = await ordering.listKitchenItems({ recentMinutes });
  const board = domain.buildBoard(items, { lateAfterMinutes: config.kitchen.lateAfterMinutes });
  return { ...board, by_dish: domain.aggregateByDish(items), generated_at: new Date().toISOString() };
}

const startItem = (orderId, itemId, actor) => ordering.startCooking(orderId, itemId, actor);
const undoItem = (orderId, itemId, actor) => ordering.undoCooking(orderId, itemId, actor);
const finishItem = (orderId, itemId, actor) => ordering.markServed(orderId, itemId, actor);

/**
 * Thao tác cả phiếu: bắt đầu nấu mọi món đang chờ, hoặc ra mọi món của bàn.
 * Mỗi món là một giao dịch riêng: một món lỗi (ví dụ vừa bị huỷ) không chặn
 * các món còn lại — bếp đông khách không thể đứng chờ.
 */
async function bulk(orderId, action, actor) {
  const items = (await ordering.listKitchenItems({ recentMinutes: 0 }))
    .filter((i) => i.order_id === orderId);
  if (!items.length) throw AppError.notFound('Phiếu bếp không còn món nào cần làm');

  const fromStatus = action === 'start' ? ['confirmed'] : ['confirmed', 'cooking'];
  const run = action === 'start' ? startItem : finishItem;
  const targets = items.filter((i) => fromStatus.includes(i.status));

  const done = []; const failed = [];
  for (const i of targets) {
    try {
      await run(orderId, i.id, actor);
      done.push(i.id);
    } catch (err) {
      failed.push({ id: i.id, item_name: i.item_name, reason: err.message });
    }
  }
  return { updated: done.length, failed };
}

module.exports = { getBoard, startItem, undoItem, finishItem, bulk };
