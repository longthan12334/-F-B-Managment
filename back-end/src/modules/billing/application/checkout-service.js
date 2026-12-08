// =============================================================================
//  MODULE billing · APPLICATION — Use-case thanh toán
// -----------------------------------------------------------------------------
//  Thanh toán là thao tác xuyên module: đọc đơn (ordering) → lập hoá đơn
//  (billing) → đóng đơn (ordering). Cả ba bước nằm trong MỘT transaction
//  PostgreSQL. Nếu bước nào hỏng thì không có hoá đơn mồ côi, cũng không có
//  đơn bị đóng mà chưa thu tiền.
//
//  (Với microservices, cùng kịch bản này phải triển khai Saga + hành động bù
//  trừ + xử lý trạng thái trung gian. Đây là lý do chính chọn Modular Monolith
//  cho bài toán POS nhà hàng — xem Mục 4.2 báo cáo.)
// =============================================================================
const db = require('../../../platform/database/pool');
const repo = require('../infrastructure/invoice-repository');
const ordering = require('../../ordering/contract');
const loyalty = require('../../loyalty/contract');
const domain = require('../domain/invoice');
const { AppError } = require('../../../shared/errors');
const { config } = require('../../../shared/config');
const EVENTS = require('../../../platform/events/event-names');
const bus = require('../../../platform/events/event-bus');

/** Các dòng được tính tiền và tổng của chúng — dùng chung cho thanh toán và xem trước. */
function billableOf(items) {
  const billable = items.filter((i) => ordering.BILLABLE_ITEM_STATUSES.includes(i.status));
  const subtotal = billable.reduce((s, i) => s + Number(i.total_price), 0);
  return { billable, subtotal };
}

/**
 * Xem trước số tiền phải thu, KHÔNG ghi gì (T12-H2). Màn thanh toán hiển thị
 * đúng các con số này thay vì tự cộng ở client, nên con số thu ngân đọc luôn
 * khớp hoá đơn sẽ lập: cùng cách lọc món, cùng computeTotals, cùng thuế suất.
 *
 * Không ném lỗi khi đơn chưa thanh toán được (còn món chờ duyệt, chưa có món
 * nào được xác nhận…) mà trả `can_checkout: false` + lý do để màn hình chỉ ra.
 */
async function previewCheckout(orderId, input = {}) {
  const order = await ordering.getOrderRaw(orderId);
  if (!order) throw AppError.notFound('Đơn hàng không tồn tại');

  const items = await ordering.getOrderItems(orderId);
  const { billable, subtotal } = billableOf(items);
  const pending = items.filter((i) => i.status === ordering.ITEM_STATUS.PENDING_CONFIRM);

  let blockedReason = null;
  try {
    ordering.assertReadyForCheckout(order, items);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    blockedReason = err.message;
  }

  // Đổi điểm thành viên (nếu thu ngân nhập SĐT / số điểm) — chỉ xem trước
  const loyaltyPreview = input.customer_phone || input.redeem_points
    ? await loyalty.previewRedeem({ phone: input.customer_phone, points: input.redeem_points, subtotal })
    : null;
  const loyaltyDiscount = loyaltyPreview?.discount || 0;
  const manualDiscount = Number(input.discount) || 0;

  let totals;
  try {
    totals = domain.computeTotals({
      subtotal,
      discount: manualDiscount + loyaltyDiscount,
      vatRate: config.business.defaultVatRate,
    });
  } catch (err) {
    // Giảm giá vượt tạm tính: vẫn trả xem trước (không giảm) để màn hình báo lỗi
    if (!(err instanceof AppError)) throw err;
    totals = domain.computeTotals({ subtotal, discount: 0, vatRate: config.business.defaultVatRate });
    blockedReason = blockedReason || err.details?.[0] || err.message;
  }

  return {
    order_id: order.id,
    order_code: order.code,
    table_code: order.table_code,
    total_amount: totals.total_amount,
    discount: totals.discount,
    vat_rate: totals.vat_rate,
    vat_amount: totals.vat_amount,
    final_amount: totals.final_amount,
    billable_count: billable.length,
    pending_count: pending.length,
    pending_amount: pending.reduce((s, i) => s + Number(i.total_price), 0),
    manual_discount: Math.min(manualDiscount, totals.total_amount),
    loyalty: loyaltyPreview,
    can_checkout: blockedReason === null,
    blocked_reason: blockedReason,
  };
}

async function checkout(orderId, input, cashier) {
  domain.assertValidPaymentMethod(input.payment_method);

  const invoice = await db.transaction(async (client) => {
    // 1) Nạp đơn VÀ KHOÁ dòng đơn (SELECT … FOR UPDATE) để không ai thêm/sửa/xoá
    //    món hay huỷ đơn giữa lúc đọc món và lúc đóng đơn. Nếu thao tác khác đang
    //    giữ đơn, thanh toán chờ nó commit rồi đọc dữ liệu mới (lỗi T12-C1).
    const order = await ordering.getOrderForUpdate(orderId, client);
    if (!order) throw AppError.notFound('Đơn hàng không tồn tại');

    const existing = await repo.findByOrderId(orderId, client);
    if (existing) {
      throw AppError.conflict(`Đơn ${order.code} đã được thanh toán (hoá đơn ${existing.code}).`);
    }

    const items = await ordering.getOrderItems(orderId, client);

    // 2) Kiểm tra điều kiện: đơn còn mở & không còn món khách gọi chờ duyệt
    ordering.assertReadyForCheckout(order, items);

    const { billable, subtotal } = billableOf(items);

    // 3a) Khách thân thiết: chuẩn hoá SĐT, trừ điểm NGAY TRONG transaction này.
    //     Lập hoá đơn lỗi ở bước sau → điểm tự hoàn lại (rollback).
    const customerPhone = input.customer_phone ? loyalty.normalizePhone(input.customer_phone) : null;
    let redeemed = { discount: 0, points: 0 };
    if (Number(input.redeem_points) > 0) {
      if (!customerPhone) {
        throw AppError.validation('Cần số điện thoại khách để đổi điểm', ['customer_phone: bắt buộc khi redeem_points > 0']);
      }
      redeemed = await loyalty.redeemWithin(client, {
        phone: customerPhone, points: Number(input.redeem_points), subtotal,
        refId: order.id, refCode: order.code, actor: cashier,
      });
    }

    // 3b) Tính tiền (hàm thuần tuý trong domain). Thuế suất LUÔN lấy từ cấu
    //     hình — không nhận từ request, nếu không ai cũng lập được hoá đơn VAT 0% (T12-H3).
    const totals = domain.computeTotals({
      subtotal,
      discount: (Number(input.discount) || 0) + redeemed.discount,
      vatRate: config.business.defaultVatRate,
      paidAmount: input.paid_amount,
    });

    // 4) Ghi hoá đơn + sao chép dòng món (snapshot bất biến)
    const created = await repo.insert({
      order_id: order.id,
      table_code: order.table_code,
      waiter_name: order.waiter_name,
      cashier_id: cashier?.id || null,
      // Người thu tiền = tài khoản đang đăng nhập (hoặc người tạo giao dịch online), không lấy từ request (T12-H3)
      cashier_name: String(cashier?.full_name || cashier?.username || 'Thu ngân').trim(),
      discount_note: [input.discount_note, redeemed.points ? `Đổi ${redeemed.points} điểm thành viên` : null]
        .filter(Boolean).join(' · ') || null,
      payment_method: input.payment_method || 'cash',
      payment_ref: input.payment_ref || null,
      check_in_time: order.check_in_time,
      customer_phone: customerPhone,
      loyalty_points_redeemed: redeemed.points,
      loyalty_discount: redeemed.discount,
      ...totals,
    }, client);

    const invoiceItems = await repo.insertItems(created.id, billable, client);

    // 5) Đóng đơn — CÙNG transaction với bước 4
    await ordering.closeOrderWithin(client, orderId);

    return { ...created, items: invoiceItems, _order: order };
  }).catch((err) => {
    if (err.code === '23505') {
      // Chỉ ràng buộc "mỗi đơn một hoá đơn" mới có nghĩa là đơn đã được thanh toán
      if (String(err.constraint || '').includes('order_id')) {
        throw AppError.conflict('Đơn này vừa được thanh toán bởi người khác.');
      }
      throw AppError.conflict('Trùng mã chứng từ, vui lòng thử lại.');
    }
    throw err;
  });

  const view = domain.toView(invoice, invoice.items);

  bus.publish(EVENTS.INVOICE_ISSUED, {
    invoice_id: invoice.id,
    invoice_code: invoice.code,
    order_id: invoice.order_id,
    order_code: invoice._order?.code,
    table_id: invoice._order?.table_id,
    table_code: invoice.table_code,
    final_amount: view.final_amount,
    total_amount: view.total_amount,
    discount: view.discount,
    vat_amount: view.vat_amount,
    payment_method: invoice.payment_method,
    payment_ref: invoice.payment_ref,
    customer_phone: invoice.customer_phone,
    loyalty_points_redeemed: invoice.loyalty_points_redeemed,
    cashier_id: invoice.cashier_id,
    cashier_name: invoice.cashier_name,
    items_count: invoice.items.length,
    created_at: invoice.created_at,
  }, { actor: cashier?.full_name });

  delete view._order;
  return view;
}

async function getInvoice(id) {
  const inv = await repo.findById(id);
  if (!inv) throw AppError.notFound('Hoá đơn không tồn tại');
  return domain.toView(inv, await repo.getItems(id));
}

async function listInvoices(filters) {
  const rows = await repo.findAll(filters);
  const withItems = await repo.attachItemsBulk(rows);
  return withItems.map((inv) => domain.toView(inv, inv.items));
}

/** Một trang hoá đơn kèm tổng số — cho màn quản trị (T12-H8). */
async function listInvoicesPage(filters, { limit, offset } = {}) {
  const { rows, total } = await repo.findPage(filters, { limit, offset });
  const withItems = await repo.attachItemsBulk(rows);
  return { items: withItems.map((inv) => domain.toView(inv, inv.items)), total };
}

module.exports = { checkout, previewCheckout, getInvoice, listInvoices, listInvoicesPage };
