// =============================================================================
//  MODULE billing · CONTRACT — API công khai cho các module khác
// -----------------------------------------------------------------------------
//  analytics dùng contract này thay vì truy vấn trực tiếp bảng `invoices`.
// =============================================================================
const repo = require('./infrastructure/invoice-repository');
const service = require('./application/checkout-service');
const { PAYMENT_METHODS, PAYMENT_LABELS, computeTotals } = require('./domain/invoice');

module.exports = {
  PAYMENT_METHODS,
  PAYMENT_LABELS,

  /** Công thức tính tiền (thuần tuý) — dùng để xem trước hoá đơn trước khi thu. */
  computeTotals,

  /** Hoá đơn theo id. */
  getInvoice: service.getInvoice,

  /** Hoá đơn của một đơn hàng, hoặc null. */
  getInvoiceByOrder: (orderId) => repo.findByOrderId(orderId),

  /** Danh sách hoá đơn theo bộ lọc (dùng cho báo cáo). */
  listInvoices: service.listInvoices,

  /**
   * Một trang hoá đơn (kèm dòng món) + tổng số, mới nhất trước. analytics đi
   * hết các trang khi dựng lại báo cáo — không có trần số hoá đơn (T12-H9).
   */
  listInvoicesPage: service.listInvoicesPage,

  /**
   * Xem trước số tiền phải thu (không ghi gì). payment-gateway dùng để biết
   * cần thu bao nhiêu trước khi tạo giao dịch VNPay/MoMo.
   */
  previewCheckout: service.previewCheckout,

  /**
   * Lập hoá đơn và đóng đơn (một transaction). payment-gateway gọi khi cổng
   * thanh toán báo tiền đã về.
   */
  checkout: service.checkout,
};
