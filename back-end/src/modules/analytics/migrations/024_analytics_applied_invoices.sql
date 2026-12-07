-- =============================================================================
--  MODULE: analytics — Sổ các hoá đơn đã cộng vào hình chiếu (T12-H9)
--  Sở hữu: analytics_applied_invoices
-- -----------------------------------------------------------------------------
--  Hình chiếu báo cáo được cộng dồn từ HAI nguồn: sự kiện billing.invoice.issued
--  và lệnh dựng lại (rebuild). Nếu một hoá đơn được cả hai cùng cộng, doanh thu
--  bị đếm đôi; nếu rebuild xoá phần sự kiện vừa cộng mà không nạp lại, nó mất.
--  Bảng này ghi id mỗi hoá đơn đã cộng: ai đến sau thấy id đã có thì bỏ qua.
--
--  Không đặt khoá ngoại tới invoices: bảng đó thuộc module billing.
-- =============================================================================

CREATE TABLE IF NOT EXISTS analytics_applied_invoices (
    invoice_id  UUID        PRIMARY KEY,
    bucket_day  DATE        NOT NULL,          -- ngày (theo TZ) của hoá đơn, để xoá theo khoảng
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS analytics_applied_invoices_day_idx ON analytics_applied_invoices (bucket_day);

COMMENT ON TABLE analytics_applied_invoices IS
  'Id các hoá đơn đã cộng vào hình chiếu báo cáo — chống cộng trùng giữa sự kiện và rebuild (module analytics)';
