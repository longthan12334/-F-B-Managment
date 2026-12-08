// =============================================================================
//  MODULE reservation · INFRASTRUCTURE — bảng reservations
// =============================================================================
const db = require('../../../platform/database/pool');
const { ACTIVE_STATUSES } = require('../domain/reservation');

class ReservationRepository {
  async insert(r, client = null) {
    return db.runner(client).queryOne(
      `INSERT INTO reservations
         (code, customer_name, phone, party_size, reserved_at, ends_at, table_id, table_code,
          status, source, note, created_by, created_by_name, confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
               CASE WHEN $9 = 'confirmed' THEN NOW() ELSE NULL END)
       RETURNING *`,
      [r.code, r.customer_name, r.phone, r.party_size, r.reserved_at, r.ends_at,
        r.table_id || null, r.table_code || null, r.status, r.source, r.note || null,
        r.created_by || null, r.created_by_name || null]
    );
  }

  async findById(id, client = null) {
    return db.runner(client).queryOne('SELECT * FROM reservations WHERE id = $1', [id]);
  }

  async findByIdForUpdate(id, client) {
    return db.runner(client).queryOne('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [id]);
  }

  async findByCode(code) {
    return db.queryOne('SELECT * FROM reservations WHERE code = $1', [String(code).toUpperCase()]);
  }

  /** Lượt đặt đang giữ bàn và giao với khoảng [from, to). */
  async findActiveBetween(from, to, client = null) {
    return db.runner(client).query(
      `SELECT id, table_id, reserved_at, ends_at FROM reservations
       WHERE status = ANY($3) AND reserved_at < $2 AND ends_at > $1`,
      [from, to, ACTIVE_STATUSES]
    );
  }

  /** Số lượt chưa diễn ra (chờ / đã xác nhận) của một SĐT — gọi trong transaction đã giữ khoá. */
  async countUpcomingByPhone(phone, client = null) {
    const row = await db.runner(client).queryOne(
      `SELECT COUNT(*)::int AS n FROM reservations
       WHERE phone = $1 AND status IN ('pending','confirmed') AND reserved_at > NOW()`,
      [phone]
    );
    return row?.n || 0;
  }

  /** Số yêu cầu đang chờ xác nhận giao với khoảng [from, to). */
  async countPendingBetween(from, to, client = null) {
    const row = await db.runner(client).queryOne(
      `SELECT COUNT(*)::int AS n FROM reservations
       WHERE status = 'pending' AND reserved_at < $2 AND ends_at > $1`,
      [from, to]
    );
    return row?.n || 0;
  }

  _listWhere({ from, to, status, phone, q } = {}) {
    const conds = []; const params = [];
    if (from) { params.push(from); conds.push(`reserved_at >= $${params.length}`); }
    if (to) { params.push(to); conds.push(`reserved_at < $${params.length}`); }
    if (status) {
      params.push(String(status).split(',').map((s) => s.trim()).filter(Boolean));
      conds.push(`status = ANY($${params.length})`);
    }
    if (phone) { params.push(phone); conds.push(`phone = $${params.length}`); }
    if (q) {
      params.push(`%${String(q).toLowerCase()}%`);
      conds.push(`(lower(customer_name) LIKE $${params.length} OR phone LIKE $${params.length} OR lower(code) LIKE $${params.length})`);
    }
    return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
  }

  /** Mọi lượt khớp bộ lọc — dùng nội bộ với khoảng thời gian hẹp (vd. vài giờ tới). */
  async list(filters = {}) {
    const { where, params } = this._listWhere(filters);
    return db.query(`SELECT * FROM reservations ${where} ORDER BY reserved_at ASC, id`, params);
  }

  /** Một trang + tổng số cho màn nhân viên (T12-H8: trước đây trần 500 dòng). */
  async listPage(filters = {}, { limit = 50, offset = 0 } = {}) {
    const { where, params } = this._listWhere(filters);
    const [rows, count] = await Promise.all([
      db.query(
        `SELECT * FROM reservations ${where} ORDER BY reserved_at ASC, id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      db.queryOne(`SELECT COUNT(*)::int AS n FROM reservations ${where}`, params),
    ]);
    return { rows, total: count?.n || 0 };
  }

  async update(id, fields, client = null) {
    const keys = Object.keys(fields);
    if (!keys.length) return this.findById(id, client);
    const sets = keys.map((k, i) => `${k} = $${i + 2}`);
    return db.runner(client).queryOne(
      `UPDATE reservations SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, ...keys.map((k) => fields[k])]
    );
  }

  /** Lượt đặt quá giờ mà khách chưa tới → không đến. */
  async markNoShows(graceMinutes) {
    return db.query(
      `UPDATE reservations SET status = 'no_show', closed_at = NOW(), updated_at = NOW()
       WHERE status IN ('pending','confirmed')
         AND reserved_at < NOW() - make_interval(mins => $1)
       RETURNING id, code, table_id, table_code`,
      [graceMinutes]
    );
  }

  async countToday(fromIso, toIso) {
    const row = await db.queryOne(
      `SELECT COUNT(*) FILTER (WHERE status IN ('pending','confirmed'))::int AS upcoming,
              COUNT(*) FILTER (WHERE status = 'pending')::int AS pending
       FROM reservations WHERE reserved_at >= $1 AND reserved_at < $2`,
      [fromIso, toIso]
    );
    return row || { upcoming: 0, pending: 0 };
  }
}

module.exports = new ReservationRepository();
