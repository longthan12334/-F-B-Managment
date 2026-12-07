-- =============================================================================
--  MODULE: billing — Ghi nhận khách thân thiết trên hoá đơn
-- -----------------------------------------------------------------------------
--  customer_phone          : SĐT khách đọc tại quầy → loyalty cộng điểm sau khi
--                            hoá đơn phát hành (qua sự kiện, không gọi hàm).
--  loyalty_points_redeemed : số điểm khách dùng để trừ tiền trên hoá đơn này.
--  loyalty_discount        : số tiền được giảm nhờ điểm (đã gộp trong `discount`).
-- =============================================================================
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS customer_phone          TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS loyalty_points_redeemed INTEGER       NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS loyalty_discount        NUMERIC(12,2) NOT NULL DEFAULT 0;
-- Thanh toán qua cổng online lưu mã giao dịch để đối soát với VNPay/MoMo
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_ref             TEXT;

CREATE INDEX IF NOT EXISTS invoices_customer_phone_idx ON invoices (customer_phone) WHERE customer_phone IS NOT NULL;
