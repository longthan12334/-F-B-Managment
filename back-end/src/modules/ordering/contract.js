// =============================================================================
//  MODULE ordering · CONTRACT — API công khai cho các module khác
// -----------------------------------------------------------------------------
//  Người dùng chính:
//    • billing      : đọc đơn + kiểm tra điều kiện thanh toán, đóng đơn.
//    • guest-access : gửi món khách gọi, đọc món của một lượt gửi.
// =============================================================================
const service = require('./application/order-service');
const guestItems = require('./application/guest-items-service');
const repo = require('./infrastructure/order-repository');
const domain = require('./domain/order');
const { AppError } = require('../../shared/errors');

module.exports = {
  ORDER_STATUS: domain.ORDER_STATUS,
  ITEM_STATUS: domain.ITEM_STATUS,
  BILLABLE_ITEM_STATUSES: domain.BILLABLE_ITEM_STATUSES,
  KITCHEN_ITEM_STATUSES: domain.KITCHEN_ITEM_STATUSES,

  /** Đơn đầy đủ (kèm dòng món, tổng tiền đã chuẩn hoá). */
  getOrder: (id) => service.loadOrderView(id),

  /** Đơn đang mở của một bàn, hoặc null. */
  getOpenOrderForTable: service.getOpenOrderForTable,

  /** Kiểm tra đơn đủ điều kiện thanh toán (còn món chờ duyệt thì chặn). */
  assertReadyForCheckout: domain.assertReadyForCheckout,

  /**
   * Đóng đơn NGAY TRONG transaction của module gọi.
   *
   * billing dùng hàm này để "lập hoá đơn" và "đóng đơn" là một thao tác nguyên
   * tử: hoặc cả hai cùng thành công, hoặc cùng bị huỷ. Đây chính là điểm mạnh
   * của Modular Monolith — với microservices phải dùng Saga + bù trừ, ở đây chỉ
   * cần truyền chung một `client` của PostgreSQL.
   *
   * Chỉ đóng được đơn CÒN MỞ; đơn đã đóng/huỷ thì ném 409 để bên gọi huỷ cả
   * transaction (không ghi đè "cancelled" thành "completed").
   *
   * @param {import('pg').PoolClient} client Transaction đang mở của bên gọi
   */
  closeOrderWithin: async (client, orderId) => {
    const closed = await repo.closeIfOpen(orderId, client);
    if (!closed) throw AppError.conflict('Đơn đã được đóng hoặc huỷ bởi thao tác khác, vui lòng tải lại.');
    return closed;
  },

  // (Đã bỏ completeOrder: đóng đơn ngoài transaction hoá đơn là đường tắt để đơn
  //  "hoàn tất" mà không có hoá đơn — T12-C2. Chỉ dùng closeOrderWithin ở trên.)

  /** Dòng món của một đơn — billing dùng để sao chép sang hoá đơn. */
  getOrderItems: (orderId, client) => repo.getItems(orderId, client),

  /** Đơn theo id, có thể trong transaction của bên gọi (KHÔNG khoá — chỉ để đọc). */
  getOrderRaw: (orderId, client) => repo.findById(orderId, client),

  /**
   * Đọc đơn và KHOÁ dòng đơn tới hết transaction của bên gọi. billing dùng hàm
   * này trước khi đọc món và lập hoá đơn, để không ai thêm/sửa/xoá món, huỷ đơn
   * hay chèn món khách gọi xen giữa (lỗi T12-C1).
   */
  getOrderForUpdate: (orderId, client) => repo.findByIdForUpdate(orderId, client),

  /** Ảnh chụp đơn đang mở — dining dùng để dựng lại hình chiếu trạng thái bàn. */
  snapshotOpenOrders: () => repo.snapshotOpenOrders(),

  // ── Dành cho guest-access ───────────────────────────────────────────────
  /** Khách gửi món qua QR → tạo/bổ sung đơn với các dòng chờ duyệt. */
  submitGuestItems: guestItems.submitGuestItems,

  /** Các dòng món thuộc một lượt khách gửi (để dựng lịch sử cho khách). */
  itemsOfGuestRequest: guestItems.itemsOfGuestRequest,

  /**
   * Lọc các lượt gọi món còn THỰC SỰ chờ duyệt: còn món pending_confirm trong
   * một đơn đang mở. Hàng đợi của guest-access dùng để bỏ lượt "mồ côi" (T12-M1).
   */
  openPendingGuestRequestIds: (ids) => repo.openPendingGuestRequestIds(ids),

  // ── Dành cho kitchen (màn hình bếp) ─────────────────────────────────────
  /** Món bếp cần làm + món vừa ra trong `recentMinutes` phút. */
  listKitchenItems: (opts) => repo.findKitchenItems(opts),

  /** confirmed → cooking. */
  startCooking: guestItems.markItemCooking,

  /** cooking → confirmed (hoàn tác khi bấm nhầm). */
  undoCooking: guestItems.unmarkItemCooking,

  /** confirmed | cooking → served. */
  markServed: (orderId, itemId, actor) => guestItems.kitchenTransition(orderId, itemId, domain.ITEM_STATUS.SERVED, actor),

  /** Nhãn hiển thị cho đơn do khách tự gọi. */
  GUEST_WAITER_LABEL: guestItems.GUEST_WAITER_LABEL,
};
