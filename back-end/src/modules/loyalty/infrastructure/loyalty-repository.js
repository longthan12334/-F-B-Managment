// =============================================================================
//  MODULE loyalty · INFRASTRUCTURE — loyalty_members / loyalty_transactions
// =============================================================================
const db = require('../../../platform/database/pool');

class LoyaltyRepository {
  async findByPhone(phone, client = null, { forUpdate = false } = {}) {
    return db.runner(client).queryOne(
      `SELECT * FROM loyalty_members WHERE phone = $1${forUpdate ? ' FOR UPDATE' : ''}`, [phone]
    );
  }

  async findById(id, client = null) {
    return db.runner(client).queryOne('SELECT * FROM loyalty_members WHERE id = $1', [id]);
  }

  async findByIdForUpdate(id, client) {
    return db.runner(client).queryOne('SELECT * FROM loyalty_members WHERE id = $1 FOR UPDATE', [id]);
  }

  async search({ q, tier, limit = 200 } = {}) {
    const conds = []; const params = [];
    if (q) {
      params.push(`%${String(q).trim().toLowerCase()}%`);
      conds.push(`(phone LIKE $${params.length} OR lower(COALESCE(full_name,'')) LIKE $${params.length})`);
    }
    if (tier) { params.push(tier); conds.push(`tier = $${params.length}`); }
    params.push(Math.min(Number(limit) || 200, 500));
    return db.query(
      `SELECT * FROM loyalty_members ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
       ORDER BY lifetime_points DESC, created_at DESC LIMIT $${params.length}`,
      params
    );
  }

  /** Tạo thành viên nếu chưa có (trả bản ghi hiện có nếu SĐT đã tồn tại). */
  async upsert({ phone, full_name }, client = null) {
    return db.runner(client).queryOne(
      `INSERT INTO loyalty_members (phone, full_name) VALUES ($1, $2)
       ON CONFLICT (phone) DO UPDATE SET
         full_name = COALESCE(loyalty_members.full_name, EXCLUDED.full_name),
         updated_at = loyalty_members.updated_at
       RETURNING *`,
      [phone, full_name || null]
    );
  }

  async updateProfile(id, { full_name, note }) {
    return db.queryOne(
      `UPDATE loyalty_members SET
         full_name = COALESCE($2, full_name), note = COALESCE($3, note), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, full_name ?? null, note ?? null]
    );
  }

  /**
   * Ghi một dòng sổ cái. Trả null nếu chứng từ này đã được ghi trước đó
   * (UNIQUE (kind, ref_type, ref_id)) — bên gọi coi như đã xử lý.
   */
  async insertTransaction(tx, client) {
    return db.runner(client).queryOne(
      `INSERT INTO loyalty_transactions
         (member_id, kind, points, balance_after, ref_type, ref_id, ref_code, amount, note,
          created_by, created_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        tx.member_id, tx.kind, tx.points, tx.balance_after, tx.ref_type || null,
        tx.ref_id ? String(tx.ref_id) : null, tx.ref_code || null, tx.amount ?? null,
        tx.note || null, tx.created_by || null, tx.created_by_name || null,
      ]
    );
  }

  /** Cập nhật số dư và các chỉ số tổng hợp sau một biến động điểm. */
  async applyBalance(id, { balance, lifetimeDelta = 0, spentDelta = 0, visit = false, tier }, client) {
    return db.runner(client).queryOne(
      `UPDATE loyalty_members SET
         points_balance  = $2,
         lifetime_points = lifetime_points + $3,
         total_spent     = total_spent + $4,
         visit_count     = visit_count + CASE WHEN $5 THEN 1 ELSE 0 END,
         last_visit_at   = CASE WHEN $5 THEN NOW() ELSE last_visit_at END,
         tier            = COALESCE($6, tier),
         updated_at      = NOW()
       WHERE id = $1 RETURNING *`,
      [id, balance, lifetimeDelta, spentDelta, visit, tier || null]
    );
  }

  async transactionsOf(memberId, limit = 100) {
    return db.query(
      `SELECT * FROM loyalty_transactions
       WHERE member_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [memberId, Math.min(Number(limit) || 100, 500)]
    );
  }

  async stats() {
    return db.queryOne(
      `SELECT COUNT(*)::int AS members,
              COALESCE(SUM(points_balance),0)::int AS outstanding_points,
              COUNT(*) FILTER (WHERE tier = 'gold')::int AS gold,
              COUNT(*) FILTER (WHERE tier = 'silver')::int AS silver
       FROM loyalty_members`
    );
  }
}

module.exports = new LoyaltyRepository();
