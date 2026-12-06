// =============================================================================
//  SHARED KERNEL — Chuẩn hoá số điện thoại di động Việt Nam
// -----------------------------------------------------------------------------
//  Dùng chung cho loyalty (định danh thành viên) và reservation (liên hệ khách).
//  Chỉ là quy tắc định dạng, không chứa nghiệp vụ của module nào.
// =============================================================================
const { AppError } = require('./errors');

/**
 * "+84 912 345 678", "84912345678", "0912.345.678" → "0912345678".
 * Ném lỗi 422 nếu không phải số di động Việt Nam 10 chữ số.
 */
function normalizePhone(raw, field = 'phone') {
  let p = String(raw ?? '').replace(/[\s.\-()]/g, '');
  if (p.startsWith('+84')) p = `0${p.slice(3)}`;
  else if (/^84\d{9}$/.test(p)) p = `0${p.slice(2)}`;
  if (!/^0[35789]\d{8}$/.test(p)) {
    throw AppError.validation('Số điện thoại không hợp lệ', [`${field}: số di động Việt Nam 10 chữ số, ví dụ 0912345678`]);
  }
  return p;
}

/** Như normalizePhone nhưng trả null thay vì ném lỗi (SĐT tuỳ chọn). */
function tryNormalizePhone(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  try { return normalizePhone(raw); } catch { return null; }
}

const maskPhone = (p) => (p ? `${p.slice(0, 3)}****${p.slice(-3)}` : null);

module.exports = { normalizePhone, tryNormalizePhone, maskPhone };
