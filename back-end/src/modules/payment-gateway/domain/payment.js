// =============================================================================
//  MODULE payment-gateway · DOMAIN — Quy tắc giao dịch & chữ ký
// -----------------------------------------------------------------------------
//  Thuần tuý (chỉ dùng `crypto` của Node): kiểm thử được bằng unit test với bộ
//  dữ liệu cố định, không cần mạng, không cần CSDL.
// =============================================================================
const crypto = require('crypto');
const { AppError } = require('../../../shared/errors');

const PROVIDERS = Object.freeze(['vnpay', 'momo', 'mock']);

const STATUS = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
  NEEDS_REVIEW: 'needs_review',
});

/** Giao dịch ở các trạng thái này vẫn được xử lý nếu cổng báo "đã trừ tiền". */
const PAYABLE_STATUSES = Object.freeze([STATUS.PENDING, STATUS.CANCELLED, STATUS.EXPIRED]);

/** Phương thức ghi trên hoá đơn tương ứng từng cổng (thuộc danh sách của billing). */
const INVOICE_METHOD = Object.freeze({ vnpay: 'vnpay', momo: 'momo', mock: 'online' });

const STATUS_LABELS = Object.freeze({
  pending: 'Chờ khách thanh toán',
  processing: 'Đang ghi nhận',
  succeeded: 'Thanh toán thành công',
  failed: 'Thanh toán thất bại',
  expired: 'Hết hạn',
  cancelled: 'Đã huỷ',
  needs_review: 'Cần kiểm tra thủ công',
});

function assertProvider(provider) {
  if (!PROVIDERS.includes(provider)) {
    throw AppError.validation('Cổng thanh toán không hợp lệ', [`provider: phải thuộc {${PROVIDERS.join('|')}}`]);
  }
}

/**
 * Mã giao dịch gửi sang cổng: chỉ chữ và số (VNPay chặn ký tự đặc biệt),
 * có thời gian để dễ đối soát, có phần ngẫu nhiên để không đoán được.
 */
function newTxnRef(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const t = `${String(now.getFullYear()).slice(2)}${p(now.getMonth() + 1)}${p(now.getDate())}` +
            `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `RM${t}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/** yyyyMMddHHmmss theo giờ Việt Nam (GMT+7) — định dạng VNPay yêu cầu. */
function vnpDate(date) {
  const d = new Date(new Date(date).getTime() + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
         `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

// ─── VNPay (phiên bản 2.1.0) ────────────────────────────────────────────────
/**
 * Chuỗi ký của VNPay: tham số sắp xếp theo khoá, giá trị URL-encode với dấu
 * cách thành '+', nối bằng '&' — đúng như mã mẫu chính thức của VNPay.
 */
function vnpSignData(params) {
  return Object.keys(params)
    .filter((k) => k !== 'vnp_SecureHash' && k !== 'vnp_SecureHashType')
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k])).replace(/%20/g, '+')}`)
    .join('&');
}

const hmac = (algo, secret, data) => crypto.createHmac(algo, secret).update(Buffer.from(data, 'utf-8')).digest('hex');

function vnpSign(params, secret) {
  return hmac('sha512', secret, vnpSignData(params));
}

/** So sánh chữ ký trong thời gian hằng (chống đoán chữ ký theo thời gian phản hồi). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a || '').toLowerCase());
  const y = Buffer.from(String(b || '').toLowerCase());
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function vnpVerify(params, secret) {
  if (!secret) return false;
  return safeEqual(params.vnp_SecureHash, vnpSign(params, secret));
}

// ─── MoMo (API v2) ──────────────────────────────────────────────────────────
const MOMO_CREATE_FIELDS = ['accessKey', 'amount', 'extraData', 'ipnUrl', 'orderId', 'orderInfo',
  'partnerCode', 'redirectUrl', 'requestId', 'requestType'];
const MOMO_RESULT_FIELDS = ['accessKey', 'amount', 'extraData', 'message', 'orderId', 'orderInfo',
  'orderType', 'partnerCode', 'payType', 'requestId', 'responseTime', 'resultCode', 'transId'];

/** Chuỗi ký của MoMo: các trường CỐ ĐỊNH theo thứ tự a→z, giá trị để nguyên. */
function momoRaw(fields, data) {
  return fields.map((k) => `${k}=${data[k] ?? ''}`).join('&');
}

const momoSignCreate = (data, secret) => hmac('sha256', secret, momoRaw(MOMO_CREATE_FIELDS, data));
const momoSignResult = (data, secret) => hmac('sha256', secret, momoRaw(MOMO_RESULT_FIELDS, data));

function momoVerifyResult(data, { accessKey, secretKey }) {
  if (!secretKey) return false;
  return safeEqual(data.signature, momoSignResult({ ...data, accessKey }, secretKey));
}

/**
 * Quyết định xử lý khi cổng báo kết quả cho một giao dịch đã lưu.
 * @returns {{action:'ignore'|'reject'|'fail'|'complete', reason?:string}}
 */
function decide(txn, { success, amount }) {
  if (!txn) return { action: 'ignore', reason: 'Không tìm thấy giao dịch' };
  if ([STATUS.SUCCEEDED, STATUS.PROCESSING, STATUS.NEEDS_REVIEW].includes(txn.status)) {
    return { action: 'ignore', reason: 'Giao dịch đã được xử lý trước đó' };
  }
  // Sai số tiền: theo đặc tả VNPay, từ chối (mã 04) và KHÔNG đổi trạng thái —
  // cổng chỉ trừ đúng số tiền trên URL đã ký, nên lệch tiền là dấu hiệu bất
  // thường, không phải kết quả thanh toán thật.
  if (Math.round(Number(amount)) !== Math.round(Number(txn.amount))) {
    return { action: 'reject', reason: `Số tiền cổng báo (${amount}) khác số tiền giao dịch (${Math.round(Number(txn.amount))})` };
  }
  if (!success) return txn.status === STATUS.PENDING ? { action: 'fail' } : { action: 'ignore', reason: 'Giao dịch không còn chờ' };
  if (!PAYABLE_STATUSES.includes(txn.status)) return { action: 'ignore', reason: `Trạng thái ${txn.status}` };
  return { action: 'complete' };
}

function toView(txn) {
  if (!txn) return null;
  return {
    ...txn,
    amount: Math.round(Number(txn.amount)),
    status_label: STATUS_LABELS[txn.status] || txn.status,
    is_final: ![STATUS.PENDING, STATUS.PROCESSING].includes(txn.status),
  };
}

/** Bản rút gọn cho trang kết quả công khai — không lộ SĐT, tham số nội bộ. */
function toPublicView(txn) {
  if (!txn) return null;
  return {
    txn_ref: txn.txn_ref,
    provider: txn.provider,
    order_code: txn.order_code,
    table_code: txn.table_code,
    amount: Math.round(Number(txn.amount)),
    status: txn.status,
    status_label: STATUS_LABELS[txn.status] || txn.status,
    invoice_code: txn.invoice_code,
    completed_at: txn.completed_at,
  };
}

module.exports = {
  PROVIDERS, STATUS, PAYABLE_STATUSES, INVOICE_METHOD, STATUS_LABELS,
  assertProvider, newTxnRef, vnpDate,
  vnpSignData, vnpSign, vnpVerify, safeEqual,
  momoRaw, momoSignCreate, momoSignResult, momoVerifyResult, MOMO_CREATE_FIELDS, MOMO_RESULT_FIELDS,
  decide, toView, toPublicView,
};
