// =============================================================================
//  MODULE reservation · DOMAIN — Quy tắc đặt bàn
// -----------------------------------------------------------------------------
//  Giờ mở cửa và khung giờ được tính theo GIỜ VIỆT NAM (UTC+7, không có giờ
//  mùa hè) bất kể máy chủ đặt múi giờ nào — tránh lỗi "khách đặt 19h, hệ thống
//  hiểu là 12h" khi container chạy UTC.
// =============================================================================
const crypto = require('crypto');
const { AppError } = require('../../../shared/errors');

const VN_OFFSET_MS = 7 * 3600 * 1000;
const SLOT_MINUTES = 30;

const STATUS = Object.freeze({
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  SEATED: 'seated',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  NO_SHOW: 'no_show',
});

/** Trạng thái còn "giữ bàn". */
const ACTIVE_STATUSES = Object.freeze([STATUS.PENDING, STATUS.CONFIRMED, STATUS.SEATED]);

/** Một SĐT được có tối đa bấy nhiêu lượt đặt online chưa diễn ra (chờ + đã xác nhận). */
const MAX_UPCOMING_PER_PHONE = 3;

/**
 * Chống đặt ảo cho form đặt bàn CÔNG KHAI (T12-H11).
 *
 * Lượt khách tự đặt online chỉ là YÊU CẦU (pending): không giữ bàn, bàn được
 * xếp khi nhân viên xác nhận. Nhờ vậy người lạ không chiếm được bàn thật. Hai
 * chặn bổ sung để không bị dội hàng trăm yêu cầu:
 *  • mỗi SĐT tối đa MAX_UPCOMING_PER_PHONE lượt chưa diễn ra;
 *  • số yêu cầu chờ xác nhận trùng một khung giờ không vượt số bàn đang hoạt động
 *    (nhiều hơn số bàn thì nhà hàng cũng không thể xác nhận hết).
 * Hàm thuần: service đếm SAU khi giữ khoá rồi truyền số vào đây.
 */
function assertCanRequestOnline({ upcomingByPhone, pendingInWindow, activeTables }) {
  if (upcomingByPhone >= MAX_UPCOMING_PER_PHONE) {
    throw AppError.conflict(`Số điện thoại này đang có ${MAX_UPCOMING_PER_PHONE} lượt đặt chưa diễn ra. Vui lòng liên hệ nhà hàng.`);
  }
  if (pendingInWindow >= Math.max(activeTables, 1)) {
    throw AppError.conflict('Khung giờ này đang có nhiều yêu cầu chờ nhà hàng xác nhận. Vui lòng chọn giờ khác hoặc gọi điện cho nhà hàng.');
  }
}

const TRANSITIONS = Object.freeze({
  [STATUS.PENDING]:   [STATUS.CONFIRMED, STATUS.CANCELLED],
  [STATUS.CONFIRMED]: [STATUS.SEATED, STATUS.CANCELLED, STATUS.NO_SHOW],
  [STATUS.SEATED]:    [STATUS.COMPLETED],
  [STATUS.COMPLETED]: [],
  [STATUS.CANCELLED]: [],
  [STATUS.NO_SHOW]:   [],
});

const STATUS_LABELS = Object.freeze({
  pending: 'Chờ nhà hàng xác nhận',
  confirmed: 'Đã xác nhận',
  seated: 'Khách đã tới',
  completed: 'Hoàn tất',
  cancelled: 'Đã huỷ',
  no_show: 'Khách không đến',
});

function assertTransition(from, to) {
  if (!(TRANSITIONS[from] || []).includes(to)) {
    throw AppError.conflict(`Không thể chuyển lượt đặt từ "${STATUS_LABELS[from] || from}" sang "${STATUS_LABELS[to] || to}".`);
  }
}

/** Mã xác nhận 6 ký tự, bỏ các ký tự dễ nhầm (0/O, 1/I/L). */
function newCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  return `DB${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}`;
}

/** Giờ (0–23) và phút theo giờ Việt Nam của một thời điểm. */
function vnClock(date) {
  const d = new Date(new Date(date).getTime() + VN_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes() };
}

/** 'YYYY-MM-DD' (ngày Việt Nam) + 'HH:mm' → Date. */
function vnDateTime(dateStr, hh, mm = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) throw AppError.validation('Ngày không hợp lệ', ['date: định dạng YYYY-MM-DD']);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], hh, mm) - VN_OFFSET_MS);
}

function todayVn(now = new Date()) {
  const c = vnClock(now);
  return `${c.y}-${String(c.m).padStart(2, '0')}-${String(c.d).padStart(2, '0')}`;
}

/**
 * Kiểm tra yêu cầu đặt bàn. `staff: true` cho phép nhân viên ghi nhận khách
 * vãng lai / giờ sát hiện tại (không bắt đặt trước tối thiểu).
 */
function assertValidRequest(input, rules, { now = new Date(), staff = false } = {}) {
  const errs = [];
  const name = String(input.customer_name || '').trim();
  if (name.length < 2 || name.length > 100) errs.push('customer_name: 2–100 ký tự');

  const size = Number(input.party_size);
  if (!Number.isInteger(size) || size < 1 || size > 50) errs.push('party_size: số nguyên 1–50');

  const at = new Date(input.reserved_at);
  if (Number.isNaN(at.getTime())) errs.push('reserved_at: thời điểm ISO-8601, ví dụ 2026-12-24T19:00:00+07:00');
  if (errs.length) throw AppError.validation('Thông tin đặt bàn không hợp lệ', errs);

  const minLead = staff ? -60 : 30; // khách tự đặt: trước ít nhất 30 phút
  if (at.getTime() < now.getTime() + minLead * 60000) {
    errs.push(staff ? 'reserved_at: không ghi nhận lượt đặt đã qua hơn 1 giờ' : 'reserved_at: cần đặt trước ít nhất 30 phút');
  }
  if (at.getTime() > now.getTime() + rules.maxDaysAhead * 86400000) {
    errs.push(`reserved_at: chỉ nhận đặt trong vòng ${rules.maxDaysAhead} ngày tới`);
  }
  const c = vnClock(at);
  const minutes = c.h * 60 + c.min;
  const lastStart = rules.closeHour * 60 - 60; // phải còn ít nhất 1 giờ trước khi đóng cửa
  if (minutes < rules.openHour * 60 || minutes > lastStart) {
    errs.push(`reserved_at: nhận đặt từ ${rules.openHour}:00 đến ${Math.floor(lastStart / 60)}:${String(lastStart % 60).padStart(2, '0')}`);
  }
  if (errs.length) throw AppError.validation('Thời gian đặt bàn không hợp lệ', errs);

  return { customer_name: name, party_size: size, reserved_at: at };
}

const overlaps = (aStart, aEnd, bStart, bEnd) => new Date(aStart) < new Date(bEnd) && new Date(bStart) < new Date(aEnd);

/**
 * Chọn bàn nhỏ nhất còn trống mà đủ chỗ (giữ bàn lớn cho nhóm đông).
 * @param {Array} tables     [{id, code, capacity, is_active}]
 * @param {Array} bookings   Lượt đặt đang giữ bàn: [{table_id, reserved_at, ends_at}]
 */
function pickTable(tables, bookings, { partySize, start, end, excludeId = null }) {
  const busy = new Set(
    bookings
      .filter((b) => b.id !== excludeId && b.table_id && overlaps(start, end, b.reserved_at, b.ends_at))
      .map((b) => b.table_id)
  );
  return tables
    .filter((t) => t.is_active !== false && Number(t.capacity) >= partySize && !busy.has(t.id))
    .sort((a, b) => a.capacity - b.capacity || String(a.code).localeCompare(String(b.code)))[0] || null;
}

/** Các khung giờ trong ngày và còn bàn hay không — cho trang đặt bàn công khai. */
function availability(tables, bookings, { date, partySize, durationMinutes, rules, now = new Date() }) {
  const slots = [];
  const lastStart = rules.closeHour * 60 - 60;
  for (let m = rules.openHour * 60; m <= lastStart; m += SLOT_MINUTES) {
    const start = vnDateTime(date, Math.floor(m / 60), m % 60);
    const end = new Date(start.getTime() + durationMinutes * 60000);
    const tooSoon = start.getTime() < now.getTime() + 30 * 60000;
    const table = tooSoon ? null : pickTable(tables, bookings, { partySize, start, end });
    slots.push({
      time: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
      reserved_at: start.toISOString(),
      available: Boolean(table),
    });
  }
  return slots;
}

function toView(r) {
  if (!r) return null;
  return { ...r, status_label: STATUS_LABELS[r.status] || r.status };
}

/** Bản cho khách xem (che bớt SĐT). */
function toPublicView(r) {
  if (!r) return null;
  return {
    code: r.code,
    customer_name: r.customer_name,
    phone_masked: r.phone ? `${r.phone.slice(0, 3)}****${r.phone.slice(-3)}` : null,
    party_size: r.party_size,
    reserved_at: r.reserved_at,
    ends_at: r.ends_at,
    table_code: r.table_code,
    status: r.status,
    status_label: STATUS_LABELS[r.status] || r.status,
    note: r.note,
    can_cancel: [STATUS.PENDING, STATUS.CONFIRMED].includes(r.status),
  };
}

module.exports = {
  STATUS, ACTIVE_STATUSES, TRANSITIONS, STATUS_LABELS, SLOT_MINUTES, MAX_UPCOMING_PER_PHONE,
  assertTransition, assertCanRequestOnline, newCode, vnClock, vnDateTime, todayVn,
  assertValidRequest, overlaps, pickTable, availability, toView, toPublicView,
};
