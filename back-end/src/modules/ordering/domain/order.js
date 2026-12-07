// =============================================================================
//  MODULE ordering · DOMAIN — Quy tắc nghiệp vụ của đơn hàng
// -----------------------------------------------------------------------------
//  Tầng thuần tuý, không chạm CSDL. Mọi "luật chơi" của đơn hàng tập trung ở
//  đây để kiểm thử được bằng unit test và để người đọc tìm thấy ngay.
// =============================================================================
const { AppError } = require('../../../shared/errors');
const { toAmount } = require('../../../shared/money');

/** Trạng thái đơn. */
const ORDER_STATUS = Object.freeze({
  PENDING: 'pending',       // vừa mở, bếp chưa nhận
  SERVING: 'serving',       // đang phục vụ
  COMPLETED: 'completed',   // đã thanh toán
  CANCELLED: 'cancelled',   // đã huỷ
});

/** Trạng thái dòng món (vòng đời xác nhận). */
const ITEM_STATUS = Object.freeze({
  PENDING_CONFIRM: 'pending_confirm',
  CONFIRMED: 'confirmed',
  COOKING: 'cooking',         // bếp đang nấu (màn hình bếp)
  REJECTED: 'rejected',
  SERVED: 'served',
  CANCELLED: 'cancelled',
});

const ITEM_SOURCE = Object.freeze({ STAFF: 'staff', QR: 'qr' });

/** Các dòng món được TÍNH TIỀN. */
const BILLABLE_ITEM_STATUSES = Object.freeze([ITEM_STATUS.CONFIRMED, ITEM_STATUS.COOKING, ITEM_STATUS.SERVED]);

/** Các dòng món bếp phải làm (đã nhận, chưa ra món). */
const KITCHEN_ITEM_STATUSES = Object.freeze([ITEM_STATUS.CONFIRMED, ITEM_STATUS.COOKING]);

/**
 * Món CHƯA vào bếp: còn sửa số lượng hoặc xoá hẳn được (sửa nhầm khi gọi món).
 * Món đã nấu / đã ra thì không xoá, không giảm số lượng: nếu không, có thể bớt
 * tiền của món khách đã ăn mà không để lại dấu vết (T12-H4).
 */
const EDITABLE_ITEM_STATUSES = Object.freeze([ITEM_STATUS.PENDING_CONFIRM, ITEM_STATUS.CONFIRMED]);

/** Món đang được tính tiền có thể HUỶ (đổi trạng thái, giữ lại dòng và lý do). */
const CANCELLABLE_ITEM_STATUSES = BILLABLE_ITEM_STATUSES;

const ITEM_STATUS_LABELS = Object.freeze({
  pending_confirm: 'đang chờ duyệt', confirmed: 'chưa nấu', cooking: 'đang nấu',
  served: 'đã ra món', rejected: 'đã bị từ chối', cancelled: 'đã huỷ',
});

/** Lý do tối thiểu cho thao tác bỏ tiền khỏi đơn (huỷ món, huỷ đơn có món). */
const MIN_REASON_LENGTH = 3;
const hasReason = (reason) => String(reason || '').trim().length >= MIN_REASON_LENGTH;

/**
 * Máy trạng thái của dòng món phía bếp. Đặt ở domain để luật "món chưa duyệt
 * thì bếp không được nấu" không nằm rải rác trong tầng HTTP.
 */
const KITCHEN_TRANSITIONS = Object.freeze({
  [ITEM_STATUS.CONFIRMED]: [ITEM_STATUS.COOKING, ITEM_STATUS.SERVED],
  [ITEM_STATUS.COOKING]:   [ITEM_STATUS.SERVED, ITEM_STATUS.CONFIRMED],
});

function assertKitchenTransition(item, to) {
  const allowed = KITCHEN_TRANSITIONS[item?.status] || [];
  if (!allowed.includes(to)) {
    throw AppError.conflict(
      `Món "${item?.item_name}" ${ITEM_STATUS_LABELS[item?.status] || item?.status}, không thể chuyển sang "${to}".`
    );
  }
}

/** Sửa số lượng / xoá hẳn một dòng món — chỉ khi món chưa vào bếp (T12-H4). */
function assertItemEditable(item, action = 'sửa') {
  if (!item) throw AppError.notFound('Món trong đơn không tồn tại');
  if (EDITABLE_ITEM_STATUSES.includes(item.status)) return;
  const inKitchen = [ITEM_STATUS.COOKING, ITEM_STATUS.SERVED].includes(item.status);
  throw AppError.conflict(
    `Món "${item.item_name}" ${ITEM_STATUS_LABELS[item.status] || item.status}, không thể ${action}.` +
    (inKitchen ? ' Nếu cần bỏ món này, thu ngân dùng "Huỷ món" và ghi lý do.' : '')
  );
}

/** Huỷ một dòng món đang tính tiền: phải có lý do; món chờ duyệt thì dùng "từ chối". */
function assertItemCancellable(item, reason) {
  if (!item) throw AppError.notFound('Món trong đơn không tồn tại');
  if (!CANCELLABLE_ITEM_STATUSES.includes(item.status)) {
    const hint = item.status === ITEM_STATUS.PENDING_CONFIRM ? ' Món chờ duyệt thì dùng "Từ chối".' : '';
    throw AppError.conflict(
      `Món "${item.item_name}" ${ITEM_STATUS_LABELS[item.status] || item.status}, không thể huỷ.${hint}`
    );
  }
  if (!hasReason(reason)) {
    throw AppError.validation('Cần ghi lý do huỷ món', [`reason: tối thiểu ${MIN_REASON_LENGTH} ký tự`]);
  }
}

/** Đơn đang mở = còn có thể thêm/sửa món. */
const OPEN_STATUSES = [ORDER_STATUS.PENDING, ORDER_STATUS.SERVING];

/** Máy trạng thái: từ trạng thái nào được chuyển sang trạng thái nào. */
const STATUS_TRANSITIONS = Object.freeze({
  [ORDER_STATUS.PENDING]:   [ORDER_STATUS.SERVING, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.SERVING]:   [ORDER_STATUS.COMPLETED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.COMPLETED]: [],
  [ORDER_STATUS.CANCELLED]: [],
});

const isOpen = (order) => OPEN_STATUSES.includes(order?.status);

function assertOpen(order, action = 'thao tác') {
  if (!order) throw AppError.notFound('Đơn hàng không tồn tại');
  if (!isOpen(order)) {
    const label = order.status === ORDER_STATUS.COMPLETED ? 'đã thanh toán' : 'đã huỷ';
    throw AppError.conflict(`Đơn ${order.code} ${label}, không thể ${action}.`);
  }
}

function assertTransition(from, to) {
  const allowed = STATUS_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw AppError.conflict(
      `Không thể chuyển đơn từ "${from}" sang "${to}". ` +
      (allowed.length ? `Chỉ được phép: ${allowed.join(', ')}.` : 'Đơn đã ở trạng thái kết thúc.')
    );
  }
}

/**
 * Nhân viên tự đổi trạng thái đơn qua API (PUT /orders/:id/status) — T12-C2.
 *  • COMPLETED nghĩa là "đã thanh toán": chỉ billing đặt, cùng transaction với
 *    hoá đơn (closeOrderWithin). Cho đặt tay = đóng đơn mà không thu tiền.
 *  • CANCELLED đi qua use-case huỷ đơn: cần quyền order.cancel và lý do.
 */
function assertManualStatusChange(from, to) {
  if (to === ORDER_STATUS.COMPLETED) {
    throw AppError.conflict('Đơn chỉ hoàn tất khi thanh toán (lập hoá đơn). Hãy dùng màn thanh toán.');
  }
  if (to === ORDER_STATUS.CANCELLED) {
    throw AppError.conflict('Huỷ đơn dùng chức năng "Huỷ đơn" (DELETE /api/orders/:id), cần quyền huỷ đơn.');
  }
  assertTransition(from, to);
}

/** Huỷ đơn đã có món được tính tiền thì phải ghi lý do (để còn đối soát). */
function assertCancelReason(items = [], reason) {
  const billable = items.filter((i) => BILLABLE_ITEM_STATUSES.includes(i.status));
  if (billable.length && !hasReason(reason)) {
    throw AppError.validation('Cần ghi lý do huỷ đơn', [
      `reason: tối thiểu ${MIN_REASON_LENGTH} ký tự khi đơn đã có ${billable.length} món được tính tiền`,
    ]);
  }
}

/** Kiểm tra giỏ món gửi lên trước khi hỏi giá từ catalog. */
function assertValidBasket(lines, { maxLines = 50, maxQty = 99 } = {}) {
  const errs = [];
  if (!Array.isArray(lines) || lines.length === 0) {
    throw AppError.validation('Dữ liệu không hợp lệ', ['items: phải là mảng và có ít nhất 1 món']);
  }
  if (lines.length > maxLines) {
    throw AppError.validation('Dữ liệu không hợp lệ', [`items: tối đa ${maxLines} dòng mỗi lần gửi`]);
  }
  lines.forEach((l, i) => {
    const q = Number(l?.quantity);
    if (!Number.isInteger(q) || q < 1 || q > maxQty) {
      errs.push(`items[${i}].quantity: số nguyên từ 1 đến ${maxQty}`);
    }
    if (!l?.menu_item_id && !l?.item_name) {
      errs.push(`items[${i}]: cần menu_item_id (hoặc item_name cho món ngoài thực đơn)`);
    } else if (!l?.menu_item_id && !(toAmount(l?.price) > 0)) {
      // Món nhập tay không có giá thực đơn để tra lại: ít nhất không cho 0 đ (T12-H4)
      errs.push(`items[${i}].price: món ngoài thực đơn phải có giá lớn hơn 0`);
    }
  });
  if (errs.length) throw AppError.validation('Dữ liệu không hợp lệ', errs);
}

/** Tổng tiền của đơn = tổng các dòng được tính tiền. */
function computeTotal(items = []) {
  return items
    .filter((i) => BILLABLE_ITEM_STATUSES.includes(i.status))
    .reduce((sum, i) => sum + toAmount(i.total_price), 0);
}

/** Tổng tiền các món khách đang chờ duyệt (hiển thị riêng, chưa tính vào đơn). */
function computePendingTotal(items = []) {
  return items
    .filter((i) => i.status === ITEM_STATUS.PENDING_CONFIRM)
    .reduce((sum, i) => sum + toAmount(i.total_price), 0);
}

/** Đơn có món nào đang chờ duyệt không? Dùng để chặn thanh toán. */
const hasPendingItems = (items = []) => items.some((i) => i.status === ITEM_STATUS.PENDING_CONFIRM);

/** Chặn thanh toán khi còn món chưa được duyệt — tránh thu thiếu/thu thừa. */
function assertReadyForCheckout(order, items) {
  assertOpen(order, 'thanh toán');
  if (hasPendingItems(items)) {
    const n = items.filter((i) => i.status === ITEM_STATUS.PENDING_CONFIRM).length;
    throw AppError.conflict(
      `Đơn ${order.code} còn ${n} món khách gọi đang chờ duyệt. ` +
      'Hãy duyệt hoặc từ chối các món đó trước khi thanh toán.'
    );
  }
  const billable = items.filter((i) => BILLABLE_ITEM_STATUSES.includes(i.status));
  if (billable.length === 0) {
    throw AppError.conflict(`Đơn ${order.code} chưa có món nào được xác nhận, không thể thanh toán.`);
  }
}

/** Trạng thái bàn tương ứng với tình trạng đơn — dining dùng để vẽ sơ đồ. */
function tableStateFor(order, items = []) {
  if (!order || !isOpen(order)) return 'empty';
  if (order.status === ORDER_STATUS.SERVING) return 'serving';
  if (items.some((i) => i.status === ITEM_STATUS.SERVED)) return 'serving';
  return 'ordering';
}

/** Chuẩn hoá đơn trước khi trả ra API. */
function toView(order, items = []) {
  if (!order) return null;
  return {
    ...order,
    total_amount: toAmount(order.total_amount),
    items: items.map((i) => ({ ...i, price: toAmount(i.price), total_price: toAmount(i.total_price) })),
    pending_amount: computePendingTotal(items),
    pending_count: items.filter((i) => i.status === ITEM_STATUS.PENDING_CONFIRM).length,
    billable_count: items.filter((i) => BILLABLE_ITEM_STATUSES.includes(i.status)).length,
  };
}

/** Bản tóm tắt gửi qua realtime — nhẹ và không lộ dữ liệu thừa. */
function toSummary(order, items = []) {
  if (!order) return null;
  return {
    order_id: order.id,
    order_code: order.code,
    table_id: order.table_id,
    table_code: order.table_code,
    status: order.status,
    source: order.source,
    total_amount: toAmount(order.total_amount),
    items_count: items.length,
    pending_count: items.filter((i) => i.status === ITEM_STATUS.PENDING_CONFIRM).length,
    waiter_name: order.waiter_name,
    check_in_time: order.check_in_time,
    updated_at: order.updated_at || order.created_at,
    table_state: tableStateFor(order, items),
  };
}

module.exports = {
  ORDER_STATUS, ITEM_STATUS, ITEM_SOURCE,
  OPEN_STATUSES, BILLABLE_ITEM_STATUSES, STATUS_TRANSITIONS,
  KITCHEN_ITEM_STATUSES, KITCHEN_TRANSITIONS, assertKitchenTransition,
  EDITABLE_ITEM_STATUSES, CANCELLABLE_ITEM_STATUSES, MIN_REASON_LENGTH,
  assertItemEditable, assertItemCancellable, assertManualStatusChange, assertCancelReason,
  isOpen, assertOpen, assertTransition, assertValidBasket, assertReadyForCheckout,
  computeTotal, computePendingTotal, hasPendingItems,
  tableStateFor, toView, toSummary,
};
