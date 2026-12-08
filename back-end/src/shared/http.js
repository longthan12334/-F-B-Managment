// =============================================================================
//  SHARED KERNEL — Envelope phản hồi HTTP + asyncHandler
// -----------------------------------------------------------------------------
//  Envelope chuẩn toàn hệ thống:
//    Thành công : { success: true,  data, message, meta? }
//    Thất bại   : { success: false, message, error: { code, details? } }
// =============================================================================

/** 200 OK (hoặc status tuỳ chọn). */
function ok(res, data = null, { status = 200, message = '', meta } = {}) {
  const body = { success: true, data: data === undefined ? null : data, message: message || '' };
  if (meta) body.meta = meta;
  return res.status(status).json(body);
}

/** 201 Created. */
const created = (res, data, message = 'Tạo thành công') =>
  ok(res, data, { status: 201, message });

/** 204 No Content. */
const noContent = (res) => res.status(204).end();

/** Trả danh sách kèm metadata phân trang. */
function paged(res, { items, total, page, limit, message = '' }) {
  const t = Number(total) || 0;
  const p = Math.max(1, parseInt(page) || 1);
  const l = Math.max(1, parseInt(limit) || 50);
  return ok(res, items, {
    message,
    meta: { total: t, page: p, limit: l, pages: Math.max(1, Math.ceil(t / l)) },
  });
}

/**
 * Đọc ?page=&limit= cho danh sách phân trang ở SQL (T12-H8).
 * Danh sách lớn dần theo thời gian (đơn, hoá đơn, nhật ký…) luôn phân trang:
 * client cần nhiều hơn một trang thì đọc meta.pages rồi xin tiếp, không có
 * trần ẩn nào cắt bớt bản ghi.
 */
function pageQuery(query = {}, { defaultLimit = 50, maxLimit = 200 } = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.max(1, Math.min(maxLimit, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

/** Phân trang trên mảng có sẵn (dataset nhỏ, đã nằm trong bộ nhớ). */
function paginateArray(arr, { page = 1, limit = 50, max = 200 } = {}) {
  const all = Array.isArray(arr) ? arr : [];
  const p = Math.max(1, parseInt(page) || 1);
  const l = Math.max(1, Math.min(max, parseInt(limit) || 50));
  const start = (p - 1) * l;
  return { items: all.slice(start, start + l), total: all.length, page: p, limit: l };
}

/** Bọc handler async → tự forward lỗi sang global error handler. */
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Danh mục nhỏ (thực đơn, nhân viên): không gửi page/limit → trả HẾT, để màn
 * gọi món không bao giờ thiếu món thứ 51 (T12-H8). Có page/limit → phân trang.
 */
function paginateOrAll(arr, query = {}) {
  const all = Array.isArray(arr) ? arr : [];
  if (query.page === undefined && query.limit === undefined) {
    return { items: all, total: all.length, page: 1, limit: Math.max(1, all.length) };
  }
  return paginateArray(all, query);
}

module.exports = { ok, created, noContent, paged, pageQuery, paginateArray, paginateOrAll, asyncHandler };
