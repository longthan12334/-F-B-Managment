// =============================================================================
//  MODULE analytics · INFRASTRUCTURE — Đọc/ghi hình chiếu báo cáo
// =============================================================================
const db = require('../../../platform/database/pool');
const { config } = require('../../../shared/config');

const TZ = config.business.timezone;

class AnalyticsRepository {
  /** Cộng dồn một hoá đơn vào ô (ngày, giờ) tương ứng. */
  async applyInvoice({ created_at, total_amount, discount, vat_amount, final_amount, payment_method }, client) {
    const r = db.runner(client);
    return r.queryOne(
      `INSERT INTO analytics_revenue_hourly AS a
         (bucket_day, bucket_hour, invoice_count, gross_amount, discount_total, vat_total, net_revenue, by_method)
       VALUES (
         ($1::timestamptz AT TIME ZONE $8)::date,
         EXTRACT(HOUR FROM $1::timestamptz AT TIME ZONE $8)::smallint,
         1, $2, $3, $4, $5, jsonb_build_object($6::text, $7::numeric)
       )
       ON CONFLICT (bucket_day, bucket_hour) DO UPDATE SET
         invoice_count  = a.invoice_count  + 1,
         gross_amount   = a.gross_amount   + EXCLUDED.gross_amount,
         discount_total = a.discount_total + EXCLUDED.discount_total,
         vat_total      = a.vat_total      + EXCLUDED.vat_total,
         net_revenue    = a.net_revenue    + EXCLUDED.net_revenue,
         by_method      = a.by_method ||
           jsonb_build_object($6::text,
             COALESCE((a.by_method ->> $6::text)::numeric, 0) + $7::numeric),
         updated_at     = NOW()
       RETURNING *`,
      [created_at, total_amount, discount, vat_amount, final_amount, payment_method, final_amount, TZ]
    );
  }

  /** Cộng dồn các dòng món của hoá đơn vào bảng xếp hạng. */
  async applyItems(created_at, items, client) {
    const r = db.runner(client);
    for (const it of items) {
      await r.query(
        `INSERT INTO analytics_item_sales AS s (bucket_day, item_name, quantity, revenue, last_price)
         VALUES (($1::timestamptz AT TIME ZONE $5)::date, $2, $3, $4, $6)
         ON CONFLICT (bucket_day, item_name) DO UPDATE SET
           quantity   = s.quantity + EXCLUDED.quantity,
           revenue    = s.revenue  + EXCLUDED.revenue,
           last_price = EXCLUDED.last_price,
           updated_at = NOW()`,
        [created_at, it.item_name, it.quantity, it.total_price, TZ, it.price]
      );
    }
  }

  async revenueBetween(from, to) {
    return db.queryOne(
      `SELECT COALESCE(SUM(invoice_count),0)::int        AS invoice_count,
              COALESCE(SUM(gross_amount),0)::numeric     AS gross_amount,
              COALESCE(SUM(discount_total),0)::numeric   AS discount_total,
              COALESCE(SUM(vat_total),0)::numeric        AS vat_total,
              COALESCE(SUM(net_revenue),0)::numeric      AS net_revenue
       FROM analytics_revenue_hourly
       WHERE bucket_day BETWEEN ($1::timestamptz AT TIME ZONE $3)::date
                            AND ($2::timestamptz AT TIME ZONE $3)::date`,
      [from, to, TZ]
    );
  }

  async hourlyForDay(day) {
    return db.query(
      `SELECT bucket_hour AS hour, invoice_count::int AS count, net_revenue::numeric AS revenue
       FROM analytics_revenue_hourly
       WHERE bucket_day = ($1::timestamptz AT TIME ZONE $2)::date
       ORDER BY bucket_hour`,
      [day, TZ]
    );
  }

  async dailySeries(days = 14) {
    return db.query(
      `SELECT bucket_day AS day,
              SUM(invoice_count)::int      AS invoice_count,
              SUM(net_revenue)::numeric    AS revenue
       FROM analytics_revenue_hourly
       WHERE bucket_day >= (NOW() AT TIME ZONE $2)::date - ($1::int - 1)
       GROUP BY bucket_day ORDER BY bucket_day`,
      [days, TZ]
    );
  }

  async paymentBreakdown(from, to) {
    return db.query(
      `SELECT key AS payment_method, SUM(value::numeric)::numeric AS revenue
       FROM analytics_revenue_hourly, jsonb_each_text(by_method)
       WHERE bucket_day BETWEEN ($1::timestamptz AT TIME ZONE $3)::date
                            AND ($2::timestamptz AT TIME ZONE $3)::date
       GROUP BY key ORDER BY revenue DESC`,
      [from, to, TZ]
    );
  }

  async topItems(from, to, limit = 5) {
    return db.query(
      `SELECT item_name AS name, SUM(quantity)::int AS qty,
              SUM(revenue)::numeric AS revenue, MAX(last_price)::numeric AS price
       FROM analytics_item_sales
       WHERE bucket_day BETWEEN ($1::timestamptz AT TIME ZONE $4)::date
                            AND ($2::timestamptz AT TIME ZONE $4)::date
       GROUP BY item_name ORDER BY qty DESC LIMIT $3`,
      [from, to, limit, TZ]
    );
  }

  async isEmpty() {
    const row = await db.queryOne('SELECT COUNT(*)::int AS count FROM analytics_revenue_hourly');
    return (row?.count ?? 0) === 0;
  }

  // ---------------------------------------------------------------------------
  //  Cộng dồn không trùng + dựng lại an toàn (T12-H9)
  //
  //  Hai khoá advisory (tự nhả khi transaction kết thúc):
  //    'analytics:rebuild'    — mỗi lúc chỉ một lượt rebuild.
  //    'analytics:projection' — sự kiện hoá đơn giữ khoá CHIA SẺ (chạy song song
  //                             với nhau), rebuild giữ khoá ĐỘC QUYỀN: sự kiện
  //                             đến giữa chừng phải chờ rebuild commit xong.
  // ---------------------------------------------------------------------------

  /**
   * Sự kiện hoá đơn: false nếu đang rebuild (bên gọi nhả kết nối rồi thử lại —
   * không ngồi chờ khoá mà giữ kết nối pool, vì rebuild còn cần pool để đọc
   * hoá đơn). Gọi trong transaction.
   */
  async tryLockForEvent(client) {
    const { rows } = await client.query(
      "SELECT pg_try_advisory_xact_lock_shared(hashtext('analytics:projection')) AS ok"
    );
    return rows[0].ok;
  }

  /** Rebuild: false nếu đang có lượt rebuild khác; true khi đã giữ cả hai khoá. */
  async lockForRebuild(client) {
    const { rows } = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('analytics:rebuild')) AS ok");
    if (!rows[0].ok) return false;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('analytics:projection'))");
    return true;
  }

  /**
   * Ghi nhận một hoá đơn đã cộng vào hình chiếu. Trả false nếu id đã có (sự
   * kiện lặp, hoặc rebuild vừa cộng nó) → bên gọi bỏ qua, không cộng hai lần.
   */
  async markApplied(invoiceId, createdAt, client) {
    const row = await db.runner(client).queryOne(
      `INSERT INTO analytics_applied_invoices (invoice_id, bucket_day)
       VALUES ($1, ($2::timestamptz AT TIME ZONE $3)::date)
       ON CONFLICT (invoice_id) DO NOTHING
       RETURNING invoice_id`,
      [invoiceId, createdAt, TZ]
    );
    return !!row;
  }

  /**
   * Khoảng dựng lại, tính bằng đồng hồ của CSDL:
   *   from_day / from_ts — 00:00 (theo TZ) của ngày chứa `since`; null = toàn bộ
   *     lịch sử. Làm tròn về đầu ngày để không xoá cả ngày mà chỉ nạp lại nửa sau.
   *   up_to — thời điểm bắt đầu dựng, dạng chuỗi để giữ đủ micro giây. Hoá đơn
   *     sau mốc này do sự kiện cộng (đang chờ khoá), rebuild không đụng tới.
   */
  async rebuildWindow(since, client) {
    const { rows } = await client.query(
      `SELECT d::text                          AS from_day,
              (d::timestamp AT TIME ZONE $2)::text AS from_ts,
              clock_timestamp()::text          AS up_to
       FROM (SELECT ($1::timestamptz AT TIME ZONE $2)::date AS d) s`,
      [since, TZ]
    );
    return rows[0];
  }

  /** Xoá hình chiếu từ ngày `fromDay` trở đi (null = xoá hết) — trong transaction của rebuild. */
  async clearFrom(fromDay, client) {
    for (const table of ['analytics_revenue_hourly', 'analytics_item_sales', 'analytics_applied_invoices']) {
      await client.query(`DELETE FROM ${table} WHERE $1::date IS NULL OR bucket_day >= $1::date`, [fromDay]);
    }
  }

  /** Bảng tạm gom hoá đơn của lượt rebuild; tự huỷ khi transaction kết thúc. */
  async createStaging(client) {
    await client.query(
      `CREATE TEMP TABLE rebuild_invoices (
         invoice_id UUID PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL, method TEXT NOT NULL,
         gross NUMERIC(14,2) NOT NULL, discount NUMERIC(14,2) NOT NULL,
         vat NUMERIC(14,2) NOT NULL, net NUMERIC(14,2) NOT NULL
       ) ON COMMIT DROP`
    );
    await client.query(
      `CREATE TEMP TABLE rebuild_items (
         created_at TIMESTAMPTZ NOT NULL, item_name TEXT NOT NULL,
         quantity INTEGER NOT NULL, revenue NUMERIC(14,2) NOT NULL, price NUMERIC(12,2)
       ) ON COMMIT DROP`
    );
  }

  /**
   * Đưa một trang hoá đơn (dạng billing trả qua contract) vào bảng tạm. Hoá đơn
   * đã có (trang bị lệch do hoá đơn mới chen vào) được bỏ qua cùng dòng món của
   * nó. Trả về số hoá đơn mới thêm.
   */
  async stage(invoices, client) {
    if (!invoices.length) return 0;
    const { rows } = await client.query(
      `INSERT INTO rebuild_invoices (invoice_id, created_at, method, gross, discount, vat, net)
       SELECT * FROM unnest($1::uuid[], $2::timestamptz[], $3::text[],
                            $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[])
       ON CONFLICT (invoice_id) DO NOTHING
       RETURNING invoice_id`,
      [
        invoices.map((i) => i.id),
        invoices.map((i) => i.created_at),
        invoices.map((i) => i.payment_method || 'cash'),
        invoices.map((i) => i.total_amount || 0),
        invoices.map((i) => i.discount || 0),
        invoices.map((i) => i.vat_amount || 0),
        invoices.map((i) => i.final_amount || 0),
      ]
    );
    const fresh = new Set(rows.map((r) => r.invoice_id));
    const items = invoices.filter((i) => fresh.has(i.id))
      .flatMap((i) => (i.items || []).map((it) => ({ ...it, created_at: i.created_at })));
    if (items.length) {
      await client.query(
        `INSERT INTO rebuild_items (created_at, item_name, quantity, revenue, price)
         SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::int[], $4::numeric[], $5::numeric[])`,
        [
          items.map((it) => it.created_at),
          items.map((it) => it.item_name),
          items.map((it) => it.quantity),
          items.map((it) => it.total_price),
          items.map((it) => it.price),
        ]
      );
    }
    return fresh.size;
  }

  /**
   * Cộng gộp bảng tạm vào hình chiếu bằng SQL (một câu cho mỗi bảng). Gom theo
   * ô (ngày, giờ) cùng công thức AT TIME ZONE với applyInvoice/applyItems.
   */
  async applyStaged(client) {
    await client.query(
      `WITH per_method AS (
         SELECT (created_at AT TIME ZONE $1)::date                AS d,
                EXTRACT(HOUR FROM created_at AT TIME ZONE $1)::smallint AS h,
                method, COUNT(*) AS n, SUM(gross) AS gross, SUM(discount) AS discount,
                SUM(vat) AS vat, SUM(net) AS net
         FROM rebuild_invoices GROUP BY 1, 2, 3
       )
       INSERT INTO analytics_revenue_hourly
         (bucket_day, bucket_hour, invoice_count, gross_amount, discount_total, vat_total, net_revenue, by_method)
       SELECT d, h, SUM(n), SUM(gross), SUM(discount), SUM(vat), SUM(net), jsonb_object_agg(method, net)
       FROM per_method GROUP BY d, h`,
      [TZ]
    );
    await client.query(
      `INSERT INTO analytics_item_sales (bucket_day, item_name, quantity, revenue, last_price)
       SELECT (created_at AT TIME ZONE $1)::date, item_name, SUM(quantity), SUM(revenue),
              (array_agg(price ORDER BY created_at DESC))[1]
       FROM rebuild_items GROUP BY 1, 2`,
      [TZ]
    );
    await client.query(
      `INSERT INTO analytics_applied_invoices (invoice_id, bucket_day)
       SELECT invoice_id, (created_at AT TIME ZONE $1)::date FROM rebuild_invoices`,
      [TZ]
    );
  }
}

module.exports = new AnalyticsRepository();
