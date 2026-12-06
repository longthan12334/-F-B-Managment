-- =============================================================================
--  MODULE: loyalty — Khách hàng thân thiết (tích điểm theo số điện thoại)
--  Sở hữu: loyalty_members, loyalty_transactions
--  Phụ thuộc: users (identity) — người thao tác
-- -----------------------------------------------------------------------------
--  Thiết kế:
--    • Định danh khách bằng SỐ ĐIỆN THOẠI đã chuẩn hoá (0xxxxxxxxx). Không cần
--      tài khoản, không mật khẩu — đúng thói quen "cho em xin số điện thoại".
--    • Số dư điểm lưu sẵn ở loyalty_members (đọc nhanh tại quầy), mọi biến động
--      ghi vào loyalty_transactions (sổ cái, chỉ thêm không sửa) để đối soát.
--    • Chống cộng điểm hai lần: mỗi (loại, chứng từ) chỉ ghi được một lần —
--      UNIQUE INDEX bên dưới. Sự kiện hoá đơn có bị phát lại cũng không sao.
-- =============================================================================
CREATE TABLE IF NOT EXISTS loyalty_members (
    id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    phone           TEXT          NOT NULL UNIQUE,
    full_name       TEXT,
    points_balance  INTEGER       NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
    lifetime_points INTEGER       NOT NULL DEFAULT 0 CHECK (lifetime_points >= 0),
    total_spent     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (total_spent >= 0),
    visit_count     INTEGER       NOT NULL DEFAULT 0,
    tier            TEXT          NOT NULL DEFAULT 'member'
                                  CHECK (tier IN ('member','silver','gold')),
    note            TEXT,
    last_visit_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS loyalty_members_name_idx ON loyalty_members (lower(full_name));

CREATE TABLE IF NOT EXISTS loyalty_transactions (
    id            UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    member_id     UUID          NOT NULL REFERENCES loyalty_members(id) ON DELETE CASCADE,
    kind          TEXT          NOT NULL CHECK (kind IN ('earn','redeem','adjust')),
    points        INTEGER       NOT NULL,            -- dương: cộng · âm: trừ
    balance_after INTEGER       NOT NULL CHECK (balance_after >= 0),
    ref_type      TEXT,                              -- 'invoice' | 'order' | 'manual'
    ref_id        TEXT,
    ref_code      TEXT,                              -- mã hoá đơn/đơn để người đọc dễ tra
    amount        NUMERIC(14,2),                     -- số tiền liên quan (tiền hoá đơn / tiền được giảm)
    note          TEXT,
    created_by    UUID          REFERENCES users(id),
    created_by_name TEXT,                            -- bản sao tên, không JOIN sang bảng của identity
    created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- Mỗi chứng từ chỉ cộng/trừ điểm đúng một lần
CREATE UNIQUE INDEX IF NOT EXISTS loyalty_tx_once_per_ref
  ON loyalty_transactions (kind, ref_type, ref_id) WHERE ref_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS loyalty_tx_member_idx ON loyalty_transactions (member_id, created_at DESC);

COMMENT ON TABLE loyalty_members      IS 'Khách hàng thân thiết (module loyalty)';
COMMENT ON TABLE loyalty_transactions IS 'Sổ cái điểm thưởng — chỉ thêm, không sửa';
