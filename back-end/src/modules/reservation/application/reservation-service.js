// =============================================================================
//  MODULE reservation · APPLICATION — Use-case đặt bàn
// =============================================================================
const db = require('../../../platform/database/pool');
const repo = require('../infrastructure/reservation-repository');
const domain = require('../domain/reservation');
const dining = require('../../dining/contract');
const { normalizePhone } = require('../../../shared/phone');
const { config } = require('../../../shared/config');
const { AppError } = require('../../../shared/errors');
const EVENTS = require('../../../platform/events/event-names');
const bus = require('../../../platform/events/event-bus');

const { STATUS } = domain;
const rules = () => config.reservation;

const NO_TABLE_MSG = 'Khung giờ này đã hết bàn phù hợp. Vui lòng chọn giờ khác.';

/** Lỗi 23P01 của ràng buộc chống đặt chồng giờ → thông điệp dễ hiểu. */
function mapOverlap(err) {
  if (err?.code === '23P01') return AppError.conflict('Bàn này vừa có người đặt cùng khung giờ. Vui lòng chọn bàn hoặc giờ khác.');
  return err;
}

async function activeTables() {
  return (await dining.listTables()).filter((t) => t.is_active !== false);
}

/** Tìm bàn (hoặc kiểm tra bàn chỉ định) cho khoảng thời gian. */
async function resolveTable({ tableId, partySize, start, end, excludeId, client, tables: given }) {
  const tables = given || await activeTables();
  const bookings = await repo.findActiveBetween(start, end, client);
  if (tableId) {
    const t = tables.find((x) => x.id === tableId);
    if (!t) throw AppError.notFound('Bàn không tồn tại hoặc đang tạm ngưng');
    if (Number(t.capacity) < partySize) throw AppError.conflict(`Bàn ${t.code} chỉ có ${t.capacity} chỗ, không đủ cho ${partySize} khách.`);
    const free = domain.pickTable([t], bookings, { partySize, start, end, excludeId });
    if (!free) throw AppError.conflict(`Bàn ${t.code} đã có người đặt trong khung giờ này.`);
    return t;
  }
  return domain.pickTable(tables, bookings, { partySize, start, end, excludeId });
}

function publish(event, r, extra = {}) {
  bus.publish(event, {
    reservation_id: r.id, code: r.code, status: r.status, table_id: r.table_id, table_code: r.table_code,
    party_size: r.party_size, reserved_at: r.reserved_at, customer_name: r.customer_name, ...extra,
  });
}

async function availability({ date, party_size }) {
  const partySize = Number(party_size) || 2;
  if (partySize < 1 || partySize > 50) throw AppError.validation('Số khách không hợp lệ', ['party_size: 1–50']);
  const day = date || domain.todayVn();
  const dayStart = domain.vnDateTime(day, 0, 0);
  const dayEnd = new Date(dayStart.getTime() + 36 * 3600 * 1000); // phủ cả lượt kéo dài qua giờ đóng cửa
  const tables = await activeTables();
  const bookings = await repo.findActiveBetween(dayStart, dayEnd);
  const maxCapacity = tables.reduce((m, t) => Math.max(m, Number(t.capacity) || 0), 0);
  return {
    date: day,
    party_size: partySize,
    duration_minutes: rules().defaultDurationMinutes,
    max_party_per_table: maxCapacity,
    open_hour: rules().openHour,
    close_hour: rules().closeHour,
    slots: domain.availability(tables, bookings, {
      date: day, partySize, durationMinutes: rules().defaultDurationMinutes, rules: rules(),
    }),
  };
}

/**
 * Tạo lượt đặt.
 *  • Khách tự đặt online  → pending, KHÔNG giữ bàn: chỉ kiểm còn bàn phù hợp;
 *                           bàn được xếp khi nhân viên xác nhận (T12-H11).
 *  • Nhân viên ghi nhận   → confirmed ngay, giữ bàn, có thể chỉ định bàn.
 */
async function create(input, { actor = null, source = 'online' } = {}) {
  const staff = Boolean(actor);
  const v = domain.assertValidRequest(input, rules(), { staff });
  const phone = normalizePhone(input.phone);
  const duration = Number(input.duration_minutes) || rules().defaultDurationMinutes;
  if (duration < 30 || duration > 360) throw AppError.validation('Thời lượng không hợp lệ', ['duration_minutes: 30–360']);
  const start = v.reserved_at;
  const end = new Date(start.getTime() + duration * 60000);

  for (let attempt = 1; ; attempt++) {
    try {
      const saved = await db.transaction(async (client) => {
        // Tuần tự hoá việc xếp bàn: hai khách cùng đặt sẽ không cùng chọn một bàn
        await client.query("SELECT pg_advisory_xact_lock(hashtext('reservation:assign'))");
        const tables = await activeTables();

        // Chống đặt ảo: đếm SAU khi giữ khoá. Trước đây bước đếm theo SĐT nằm
        // ngoài khoá nên 8 request song song cùng một SĐT lọt được 5 (T12-H11).
        if (!staff) {
          domain.assertCanRequestOnline({
            upcomingByPhone: await repo.countUpcomingByPhone(phone, client),
            pendingInWindow: await repo.countPendingBetween(start, end, client),
            activeTables: tables.length,
          });
        }

        // Khách online không được chọn bàn (createSchema không có table_id, nhưng
        // validateBody không loại trường lạ nên phải bỏ ở đây).
        const table = await resolveTable({
          tableId: staff ? input.table_id : undefined, partySize: v.party_size, start, end, client, tables,
        });
        if (!table && !staff) throw AppError.conflict(NO_TABLE_MSG);
        const held = staff ? table : null; // lượt online không giữ bàn
        return repo.insert({
          code: domain.newCode(),
          customer_name: v.customer_name,
          phone,
          party_size: v.party_size,
          reserved_at: start,
          ends_at: end,
          table_id: held?.id || null,
          table_code: held?.code || null,
          status: staff ? STATUS.CONFIRMED : STATUS.PENDING,
          source: staff ? (source === 'walk_in' ? 'walk_in' : 'phone') : 'online',
          note: input.note ? String(input.note).trim().slice(0, 500) : null,
          created_by: actor?.id,
          created_by_name: actor?.full_name,
        }, client);
      });
      publish(EVENTS.RESERVATION_CREATED, saved);
      return saved;
    } catch (err) {
      if (err?.code === '23505' && attempt < 3) continue; // trùng mã xác nhận ngẫu nhiên — sinh lại
      throw mapOverlap(err);
    }
  }
}

async function createPublic(input) {
  return domain.toPublicView(await create(input, { source: 'online' }));
}

async function createByStaff(input, actor) {
  return domain.toView(await create(input, { actor, source: input.source }));
}

/** Khách tra cứu: cần đúng cả mã và SĐT (không lộ thông tin khi đoán mã). */
async function findForGuest(code, phoneRaw) {
  const r = await repo.findByCode(String(code || '').trim());
  let phone = null;
  try { phone = normalizePhone(phoneRaw); } catch { /* sai định dạng → coi như không khớp */ }
  if (!r || !phone || r.phone !== phone) throw AppError.notFound('Không tìm thấy lượt đặt với mã và số điện thoại này');
  return r;
}

async function lookupPublic(code, phone) {
  return domain.toPublicView(await findForGuest(code, phone));
}

async function cancelPublic(code, phone, reason) {
  const r = await findForGuest(code, phone);
  const updated = await changeStatus(r.id, STATUS.CANCELLED, { reason: reason || 'Khách tự huỷ online' });
  return domain.toPublicView(updated);
}

async function list(filters, { limit, offset } = {}) {
  const f = { ...filters };
  if (filters.date) {
    const start = domain.vnDateTime(filters.date, 0, 0);
    f.from = start;
    f.to = new Date(start.getTime() + 24 * 3600 * 1000);
  }
  const { rows, total } = await repo.listPage(f, { limit, offset });
  return { items: rows.map(domain.toView), total };
}

/** Lượt đặt sắp tới trong `hours` giờ — sơ đồ bàn hiển thị biểu tượng "đã đặt". */
async function upcoming(hours = 3) {
  const now = new Date();
  const rows = await repo.list({
    from: new Date(now.getTime() - rules().noShowAfterMinutes * 60000),
    to: new Date(now.getTime() + hours * 3600 * 1000),
    status: 'pending,confirmed',
  });
  return rows.map(domain.toView);
}

async function get(id) {
  const r = await repo.findById(id);
  if (!r) throw AppError.notFound('Lượt đặt không tồn tại');
  return domain.toView(r);
}

async function update(id, input, actor) {
  try {
    const saved = await db.transaction(async (client) => {
      const r = await repo.findByIdForUpdate(id, client);
      if (!r) throw AppError.notFound('Lượt đặt không tồn tại');
      if (![STATUS.PENDING, STATUS.CONFIRMED].includes(r.status)) {
        throw AppError.conflict('Chỉ sửa được lượt đặt đang chờ hoặc đã xác nhận.');
      }
      const merged = {
        customer_name: input.customer_name ?? r.customer_name,
        party_size: input.party_size ?? r.party_size,
        reserved_at: input.reserved_at ?? r.reserved_at,
      };
      const v = domain.assertValidRequest(merged, rules(), { staff: true });
      const duration = Number(input.duration_minutes) ||
        Math.round((new Date(r.ends_at) - new Date(r.reserved_at)) / 60000);
      const start = v.reserved_at;
      const end = new Date(start.getTime() + duration * 60000);

      await client.query("SELECT pg_advisory_xact_lock(hashtext('reservation:assign'))");
      // Giữ bàn cũ nếu vẫn hợp lệ; nhân viên chọn bàn khác thì kiểm tra bàn đó;
      // chưa có bàn thì hệ thống tự xếp — trừ yêu cầu còn chờ xác nhận: không
      // tự giữ bàn cho nó, bàn được xếp lúc xác nhận (T12-H11).
      const wantTable = input.table_id || r.table_id;
      const table = (!wantTable && r.status === STATUS.PENDING) ? null : await resolveTable({
        tableId: wantTable || undefined, partySize: v.party_size, start, end, excludeId: r.id, client,
      });

      return repo.update(id, {
        customer_name: v.customer_name,
        phone: input.phone ? normalizePhone(input.phone) : r.phone,
        party_size: v.party_size,
        reserved_at: start,
        ends_at: end,
        table_id: table?.id || null,
        table_code: table?.code || null,
        note: input.note !== undefined ? (String(input.note).trim().slice(0, 500) || null) : r.note,
      }, client);
    });
    publish(EVENTS.RESERVATION_UPDATED, saved, { change: 'edit', actor_name: actor?.full_name });
    return domain.toView(saved);
  } catch (err) {
    throw mapOverlap(err);
  }
}

async function changeStatus(id, to, { reason, actor } = {}) {
  const saved = await db.transaction(async (client) => {
    const r = await repo.findByIdForUpdate(id, client);
    if (!r) throw AppError.notFound('Lượt đặt không tồn tại');
    domain.assertTransition(r.status, to);

    const fields = { status: to };
    if (to === STATUS.CONFIRMED) fields.confirmed_at = new Date();
    if (to === STATUS.SEATED) fields.seated_at = new Date();
    if ([STATUS.COMPLETED, STATUS.CANCELLED, STATUS.NO_SHOW].includes(to)) fields.closed_at = new Date();
    if (to === STATUS.CANCELLED) fields.cancel_reason = (reason || '').slice(0, 255) || null;
    // Xác nhận lượt đặt chưa có bàn → phải xếp được bàn
    if (to === STATUS.CONFIRMED && !r.table_id) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('reservation:assign'))");
      const t = await resolveTable({ partySize: r.party_size, start: r.reserved_at, end: r.ends_at, excludeId: r.id, client });
      if (!t) throw AppError.conflict('Chưa có bàn trống phù hợp — hãy chọn bàn thủ công trước khi xác nhận.');
      fields.table_id = t.id; fields.table_code = t.code;
    }
    return repo.update(id, fields, client);
  }).catch((err) => { throw mapOverlap(err); });

  publish(EVENTS.RESERVATION_UPDATED, saved, { change: 'status', reason: reason || null, actor_name: actor?.full_name });
  return domain.toView(saved);
}

async function sweepNoShows() {
  const rows = await repo.markNoShows(rules().noShowAfterMinutes);
  rows.forEach((r) => publish(EVENTS.RESERVATION_UPDATED, { ...r, status: STATUS.NO_SHOW }, { change: 'no_show' }));
  return rows.length;
}

async function todayStats() {
  const start = domain.vnDateTime(domain.todayVn(), 0, 0);
  return repo.countToday(start, new Date(start.getTime() + 86400000));
}

module.exports = {
  availability, createPublic, createByStaff, lookupPublic, cancelPublic,
  list, upcoming, get, update, changeStatus, sweepNoShows, todayStats,
};
