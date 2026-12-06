-- =============================================================================
--  MODULE: payment-gateway — Giao dịch thanh toán online (VNPay / MoMo)
--  Sở hữu: payment_transactions
--  Phụ thuộc: orders (ordering), users (identity)
-- -----------------------------------------------------------------------------
--  Vòng đời một giao dịch:
--
--    pending ──IPN/return thành công──→ processing ──lập hoá đơn──→ succeeded
--       │                                    └── lỗi nghiệp vụ ──→ needs_review
--       ├── cổng báo thất bại / khách huỷ ──→ failed
--       ├── quá hạn (PAYMENT_TXN_TTL_MINUTES) → expired
--       └── thu ngân tạo giao dịch mới cho cùng đơn → cancelled
--
--  Giao dịch đã cancelled/expired mà cổng vẫn báo "đã trừ tiền" (khách quét mã
--  cũ) vẫn được xử lý: tiền của khách đã đi thì hệ thống phải ghi nhận, không
--  được bỏ qua. Nếu đơn đã đóng thì chuyển needs_review để người xử lý hoàn tiền.
--
--  Tiền: lưu số nguyên đồng; VNPay gửi amount × 100, adapter tự quy đổi.
-- =============================================================================
CREATE TABLE IF NOT EXISTS payment_transactions (
    id               UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    txn_ref          TEXT          NOT NULL UNIQUE,      -- mã gửi sang cổng (vnp_TxnRef / orderId MoMo)
    provider         TEXT          NOT NULL CHECK (provider IN ('vnpay','momo','mock')),
    order_id         UUID          NOT NULL REFERENCES orders(id),
    order_code       TEXT          NOT NULL,
    table_code       TEXT,
    amount           NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    status           TEXT          NOT NULL DEFAULT 'pending'
                                   CHECK (status IN ('pending','processing','succeeded','failed',
                                                     'expired','cancelled','needs_review')),
    -- Tham số thanh toán thu ngân đã chọn (SĐT khách, đổi điểm, giảm giá) —
    -- dùng lại nguyên vẹn khi lập hoá đơn lúc cổng báo tiền về.
    checkout_params  JSONB         NOT NULL DEFAULT '{}'::jsonb,
    pay_url          TEXT,
    qr_data          TEXT,
    provider_txn_id  TEXT,                               -- vnp_TransactionNo / transId MoMo
    provider_payload JSONB,                              -- dữ liệu cổng gửi về (đã xác thực chữ ký)
    failure_reason   TEXT,
    invoice_id       UUID,
    invoice_code     TEXT,
    created_by       UUID          REFERENCES users(id),
    created_by_name  TEXT,
    expires_at       TIMESTAMPTZ   NOT NULL,
    completed_at     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS payment_tx_order_idx   ON payment_transactions (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payment_tx_pending_idx ON payment_transactions (expires_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS payment_tx_review_idx  ON payment_transactions (created_at DESC) WHERE status = 'needs_review';

COMMENT ON TABLE payment_transactions IS 'Giao dịch thanh toán online (module payment-gateway)';
