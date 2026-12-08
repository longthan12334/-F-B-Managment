// =============================================================================
//  MODULE payment-gateway · APPLICATION — Use-case thanh toán online
// -----------------------------------------------------------------------------
//  Luồng:
//   1. Thu ngân chọn VNPay/MoMo → createPayment: hỏi billing số tiền phải thu
//      (previewCheckout), lưu giao dịch, xin URL/QR từ cổng.
//   2. Khách quét QR, trả tiền trên app ngân hàng / ví.
//   3. Cổng gọi IPN (server → server) và chuyển trình duyệt khách về return URL.
//      CẢ HAI đều đi qua handleCallback: xác thực chữ ký → giành quyền xử lý →
//      billing.checkout (lập hoá đơn + đóng đơn) → phát sự kiện.
//
//  Vì sao xử lý cả ở return URL chứ không chỉ IPN? Khi chạy trên máy dev hoặc
//  sandbox, cổng không gọi được IPN về localhost. Return URL cũng mang chữ ký
//  của cổng nên tin được như IPN. Lời gọi đến sau sẽ thấy giao dịch đã xử lý
//  (claimForProcessing chỉ cho đúng một bên thắng) — không lập hoá đơn hai lần.
// =============================================================================
const repo = require('../infrastructure/payment-repository');
const providers = require('../infrastructure/providers');
const domain = require('../domain/payment');
const billing = require('../../billing/contract');
const { config } = require('../../../shared/config');
const { AppError } = require('../../../shared/errors');
const EVENTS = require('../../../platform/events/event-names');
const bus = require('../../../platform/events/event-bus');
const log = require('../../../shared/logger').child('payment');

const { STATUS } = domain;

function gateways() {
  return providers.describe();
}

/** Thu ngân tạo giao dịch online cho một đơn. */
async function createPayment(input, actor, { ip } = {}) {
  domain.assertProvider(input.provider);
  const adapter = providers.adapterFor(input.provider);
  if (!adapter.isEnabled()) {
    throw new AppError(
      `Cổng ${adapter.label} chưa được cấu hình. Thiếu: ${adapter.missing().join(', ')}.`,
      { status: 503, code: 'PAYMENT_PROVIDER_DISABLED' }
    );
  }

  const checkoutParams = {
    discount: input.discount || 0,
    discount_note: input.discount_note || null,
    customer_phone: input.customer_phone || null,
    redeem_points: input.redeem_points || 0,
  };

  const preview = await billing.previewCheckout(input.order_id, checkoutParams);
  if (!preview.can_checkout) throw AppError.conflict(preview.blocked_reason || 'Đơn chưa thể thanh toán');
  if (preview.loyalty?.error) throw AppError.conflict(preview.loyalty.error);
  if (preview.final_amount <= 0) throw AppError.conflict('Số tiền phải thu bằng 0 — hãy thanh toán tiền mặt.');

  const now = new Date();
  const txn = await repo.insert({
    txn_ref: domain.newTxnRef(now),
    provider: input.provider,
    order_id: preview.order_id,
    order_code: preview.order_code,
    table_code: preview.table_code,
    amount: preview.final_amount,
    checkout_params: checkoutParams,
    created_by: actor?.id,
    created_by_name: actor?.full_name,
    expires_at: new Date(now.getTime() + config.payment.txnTtlMinutes * 60000),
  });

  let created;
  try {
    created = await adapter.createPayment({ ...txn, created_at: now }, { ip });
  } catch (err) {
    await repo.markResult(txn.id, { status: STATUS.FAILED, failure_reason: err.message });
    throw err instanceof AppError ? err : new AppError(err.message, { status: err.status || 502, code: err.code || 'PAYMENT_PROVIDER_ERROR' });
  }

  // Chỉ còn đúng một giao dịch chờ cho mỗi đơn: mã QR cũ trên màn hình không còn hiệu lực
  await repo.cancelPendingForOrder(txn.order_id, txn.id);
  const saved = await repo.setPayUrl(txn.id, created);

  bus.publish(EVENTS.PAYMENT_CREATED, {
    payment_id: saved.id, txn_ref: saved.txn_ref, provider: saved.provider,
    order_id: saved.order_id, order_code: saved.order_code, table_code: saved.table_code,
    amount: Number(saved.amount),
  }, { actor: actor?.full_name });

  return { ...domain.toView(saved), preview };
}

async function getPayment(id) {
  const t = await repo.findById(id);
  if (!t) throw AppError.notFound('Giao dịch không tồn tại');
  return domain.toView(await expireIfOverdue(t));
}

async function getPublicStatus(ref) {
  const t = await repo.findByRef(ref);
  if (!t) throw AppError.notFound('Giao dịch không tồn tại');
  return domain.toPublicView(await expireIfOverdue(t));
}

async function listPayments(filters) {
  return (await repo.list(filters)).map(domain.toView);
}

async function expireIfOverdue(t) {
  if (t.status === STATUS.PENDING && new Date(t.expires_at) < new Date()) {
    await repo.expireOverdue();
    return repo.findById(t.id);
  }
  return t;
}

/**
 * Xử lý kết quả cổng gửi về (IPN hoặc return URL).
 * @returns {Promise<{code:string, txn:object|null, message:string}>}
 *   code: 'ok' | 'invalid_signature' | 'not_found' | 'amount_mismatch' | 'already' | 'failed'
 */
async function handleCallback(provider, params, { channel = 'ipn' } = {}) {
  const adapter = providers.adapterFor(provider);
  const r = adapter.parseCallback(params);

  if (!r.valid || r.tmn_ok === false) {
    log.warn(`Chữ ký ${provider} không hợp lệ (${channel}) cho giao dịch ${r.txn_ref || '?'}`);
    return { code: 'invalid_signature', txn: null, message: 'Chữ ký không hợp lệ' };
  }

  const txn = await repo.findByRef(r.txn_ref);
  if (!txn || txn.provider !== provider) return { code: 'not_found', txn: null, message: 'Không tìm thấy giao dịch' };

  const decision = domain.decide(txn, { success: r.success, amount: r.amount });
  const payload = { ...params, _channel: channel };

  if (decision.action === 'reject') {
    log.warn(`Từ chối kết quả ${provider} cho ${txn.txn_ref}: ${decision.reason}`);
    return { code: 'amount_mismatch', txn: domain.toView(txn), message: decision.reason };
  }

  if (decision.action === 'ignore') {
    return { code: 'already', txn: domain.toView(txn), message: decision.reason };
  }

  if (decision.action === 'fail') {
    const failed = await repo.failIfPending(txn.txn_ref, {
      failure_reason: decision.reason || r.message, provider_payload: payload,
    });
    if (failed) publishResult(EVENTS.PAYMENT_FAILED, failed);
    return { code: 'failed', txn: domain.toView(failed || txn), message: r.message };
  }

  // Chỉ một lời gọi giành được quyền xử lý (IPN và return URL có thể tới cùng lúc)
  const claimed = await repo.claimForProcessing(txn.txn_ref, domain.PAYABLE_STATUSES);
  if (!claimed) {
    return { code: 'already', txn: domain.toView(await repo.findByRef(txn.txn_ref)), message: 'Đã xử lý' };
  }

  return complete(claimed, r, payload);
}

/** Tiền đã về: lập hoá đơn qua billing. Lỗi nghiệp vụ → cần kiểm tra thủ công. */
async function complete(txn, r, payload) {
  const params = txn.checkout_params || {};
  try {
    // Đơn có thể đã đổi (thêm món, đổi giảm giá) sau khi tạo QR: so số tiền trước
    const preview = await billing.previewCheckout(txn.order_id, params);
    if (!preview.can_checkout) throw AppError.conflict(preview.blocked_reason || 'Đơn không còn thanh toán được');
    if (preview.final_amount !== Math.round(Number(txn.amount))) {
      throw AppError.conflict(
        `Đơn đã thay đổi sau khi tạo mã thanh toán: cần thu ${preview.final_amount}, khách đã trả ${Math.round(Number(txn.amount))}.`
      );
    }

    const invoice = await billing.checkout(txn.order_id, {
      ...params,
      payment_method: domain.INVOICE_METHOD[txn.provider],
      paid_amount: Math.round(Number(txn.amount)),
      payment_ref: `${txn.provider.toUpperCase()}:${txn.txn_ref}${r.provider_txn_id ? `/${r.provider_txn_id}` : ''}`,
      // Tên thu ngân trên hoá đơn lấy từ "người thực hiện" bên dưới (billing không nhận cashier_name nữa, T12-H3)
    }, { id: txn.created_by, full_name: txn.created_by_name || 'Thanh toán online' });

    const t = await repo.markResult(txn.id, {
      status: STATUS.SUCCEEDED, provider_txn_id: r.provider_txn_id, provider_payload: payload,
      invoice_id: invoice.id, invoice_code: invoice.code,
    });
    publishResult(EVENTS.PAYMENT_SUCCEEDED, t);
    log.info(`Giao dịch ${txn.txn_ref} (${txn.provider}) thành công → hoá đơn ${invoice.code}`);
    return { code: 'ok', txn: domain.toView(t), message: 'Thanh toán thành công' };
  } catch (err) {
    const t = await repo.markResult(txn.id, {
      status: STATUS.NEEDS_REVIEW, provider_txn_id: r.provider_txn_id, provider_payload: payload,
      failure_reason: `Khách đã trả tiền nhưng chưa lập được hoá đơn: ${err.message}`,
    });
    publishResult(EVENTS.PAYMENT_FAILED, t);
    log.error(`Giao dịch ${txn.txn_ref} đã nhận tiền nhưng lập hoá đơn lỗi: ${err.message}`);
    // Với cổng: vẫn trả "đã nhận" — tiền đã về, việc còn lại là của nhà hàng
    return { code: 'ok', txn: domain.toView(t), message: 'Đã nhận tiền, cần kiểm tra thủ công' };
  }
}

function publishResult(event, t) {
  if (!t) return;
  bus.publish(event, {
    payment_id: t.id, txn_ref: t.txn_ref, provider: t.provider, status: t.status,
    order_id: t.order_id, order_code: t.order_code, table_code: t.table_code,
    amount: Math.round(Number(t.amount)), invoice_id: t.invoice_id, invoice_code: t.invoice_code,
    failure_reason: t.failure_reason,
  });
}

/** Thu ngân huỷ giao dịch đang chờ (khách đổi ý trả tiền mặt). */
async function cancelPayment(id, actor) {
  // Kiểm và đổi trạng thái trong MỘT câu lệnh (T12-L14): IPN vừa giành giao
  // dịch, hoặc một lệnh huỷ khác vừa chạy, thì lệnh này nhận 409.
  const updated = await repo.cancelIfPending(id, { failure_reason: `Huỷ bởi ${actor?.full_name || 'thu ngân'}` });
  if (!updated) {
    const t = await repo.findById(id);
    if (!t) throw AppError.notFound('Giao dịch không tồn tại');
    throw AppError.conflict(`Giao dịch đang ở trạng thái "${domain.STATUS_LABELS[t.status]}", không huỷ được.`);
  }
  publishResult(EVENTS.PAYMENT_FAILED, updated);
  return domain.toView(updated);
}

/** Admin/thu ngân đã xử lý xong một giao dịch cần kiểm tra (đã lập hoá đơn tay / hoàn tiền). */
async function resolveReview(id, { note }, actor) {
  const t = await repo.findById(id);
  if (!t) throw AppError.notFound('Giao dịch không tồn tại');
  if (t.status !== STATUS.NEEDS_REVIEW) throw AppError.conflict('Giao dịch không ở trạng thái cần kiểm tra.');
  const updated = await repo.markResult(id, {
    status: STATUS.FAILED,
    failure_reason: `${t.failure_reason || ''} | Đã xử lý bởi ${actor?.full_name}: ${note}`.slice(0, 1000),
  });
  publishResult(EVENTS.PAYMENT_FAILED, updated);
  return domain.toView(updated);
}

async function sweepExpired() {
  const rows = await repo.expireOverdue();
  for (const r of rows) {
    bus.publish(EVENTS.PAYMENT_FAILED, { payment_id: r.id, txn_ref: r.txn_ref, order_id: r.order_id, status: STATUS.EXPIRED });
  }
  return rows.length;
}

async function stats() {
  const rows = await repo.countByStatus();
  return Object.fromEntries(rows.map((r) => [r.status, r.count]));
}

module.exports = {
  gateways, createPayment, getPayment, getPublicStatus, listPayments,
  handleCallback, cancelPayment, resolveReview, sweepExpired, stats,
};
