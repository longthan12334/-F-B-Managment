// =============================================================================
//  MODULE payment-gateway · INFRASTRUCTURE — payment_transactions
// =============================================================================
const db = require('../../../platform/database/pool');

class PaymentRepository {
  async insert(t, client = null) {
    return db.runner(client).queryOne(
      `INSERT INTO payment_transactions
         (txn_ref, provider, order_id, order_code, table_code, amount, checkout_params,
          created_by, created_by_name, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [t.txn_ref, t.provider, t.order_id, t.order_code, t.table_code || null, t.amount,
        JSON.stringify(t.checkout_params || {}), t.created_by || null, t.created_by_name || null, t.expires_at]
    );
  }

  async setPayUrl(id, { pay_url, qr_data, provider_payload }) {
    return db.queryOne(
      `UPDATE payment_transactions SET pay_url = $2, qr_data = $3,
         provider_payload = COALESCE($4, provider_payload), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, pay_url, qr_data, provider_payload ? JSON.stringify(provider_payload) : null]
    );
  }

  async findById(id) {
    return db.queryOne('SELECT * FROM payment_transactions WHERE id = $1', [id]);
  }

  async findByRef(ref) {
    return db.queryOne('SELECT * FROM payment_transactions WHERE txn_ref = $1', [ref]);
  }

  async list({ order_id, status, limit = 100 } = {}) {
    const conds = []; const params = [];
    if (order_id) { params.push(order_id); conds.push(`order_id = $${params.length}`); }
    if (status) {
      const list = String(status).split(',').map((s) => s.trim()).filter(Boolean);
      params.push(list); conds.push(`status = ANY($${params.length})`);
    }
    params.push(Math.min(Number(limit) || 100, 500));
    return db.query(
      `SELECT * FROM payment_transactions ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
       ORDER BY created_at DESC LIMIT $${params.length}`,
      params
    );
  }

  /** Huỷ các giao dịch còn chờ của một đơn (thu ngân tạo giao dịch mới). */
  async cancelPendingForOrder(orderId, exceptId = null) {
    return db.query(
      `UPDATE payment_transactions SET status = 'cancelled', failure_reason = 'Đã tạo giao dịch mới',
         updated_at = NOW()
       WHERE order_id = $1 AND status = 'pending' AND ($2::uuid IS NULL OR id <> $2)
       RETURNING id`,
      [orderId, exceptId]
    );
  }

  /**
   * "Giành quyền" xử lý giao dịch: chỉ MỘT lời gọi (IPN hoặc return URL, có thể
   * đến cùng lúc) đổi được trạng thái sang processing. Lời gọi còn lại nhận null.
   */
  async claimForProcessing(ref, fromStatuses) {
    return db.queryOne(
      `UPDATE payment_transactions SET status = 'processing', updated_at = NOW()
       WHERE txn_ref = $1 AND status = ANY($2) RETURNING *`,
      [ref, fromStatuses]
    );
  }

  async markResult(id, { status, provider_txn_id, provider_payload, failure_reason, invoice_id, invoice_code }) {
    return db.queryOne(
      `UPDATE payment_transactions SET
         status = $2,
         provider_txn_id  = COALESCE($3, provider_txn_id),
         provider_payload = COALESCE($4, provider_payload),
         failure_reason   = $5,
         invoice_id       = COALESCE($6, invoice_id),
         invoice_code     = COALESCE($7, invoice_code),
         completed_at     = CASE WHEN $2 IN ('succeeded','failed','needs_review') THEN NOW() ELSE completed_at END,
         updated_at       = NOW()
       WHERE id = $1 RETURNING *`,
      [id, status, provider_txn_id || null, provider_payload ? JSON.stringify(provider_payload) : null,
        failure_reason || null, invoice_id || null, invoice_code || null]
    );
  }

  /**
   * Huỷ giao dịch CHỈ khi còn đang chờ — một câu UPDATE có điều kiện (T12-L14).
   * Trước đây đọc trạng thái rồi markResult vô điều kiện: IPN "đã trả tiền" giành
   * giao dịch xen vào giữa thì vẫn bị ghi đè thành 'cancelled', hai lệnh huỷ cùng
   * lúc cùng thành công. Trả null nếu giao dịch không còn 'pending'.
   */
  async cancelIfPending(id, { failure_reason }) {
    return db.queryOne(
      `UPDATE payment_transactions SET status = 'cancelled', failure_reason = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'pending' RETURNING *`,
      [id, failure_reason || null]
    );
  }

  /** Chỉ đánh dấu thất bại khi còn đang chờ (không ghi đè kết quả thành công). */
  async failIfPending(ref, { failure_reason, provider_payload }) {
    return db.queryOne(
      `UPDATE payment_transactions SET status = 'failed', failure_reason = $2,
         provider_payload = COALESCE($3, provider_payload), completed_at = NOW(), updated_at = NOW()
       WHERE txn_ref = $1 AND status = 'pending' RETURNING *`,
      [ref, failure_reason || null, provider_payload ? JSON.stringify(provider_payload) : null]
    );
  }

  async expireOverdue() {
    return db.query(
      `UPDATE payment_transactions SET status = 'expired', updated_at = NOW()
       WHERE status = 'pending' AND expires_at < NOW() RETURNING id, order_id, txn_ref`
    );
  }

  async countByStatus() {
    return db.query(
      `SELECT status, COUNT(*)::int AS count FROM payment_transactions
       WHERE created_at > NOW() - INTERVAL '1 day' GROUP BY status`
    );
  }
}

module.exports = new PaymentRepository();
