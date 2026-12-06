-- =============================================================================
--  MODULE: reservation — Đặt bàn trước
--  Sở hữu: reservations
--  Phụ thuộc: tables (dining), users (identity)
-- -----------------------------------------------------------------------------
--  Vòng đời:  pending ──xác nhận──→ confirmed ──khách tới──→ seated ──→ completed
--               │                       ├──→ no_show (quá giờ mà không tới)
--               └──────────────┬────────┘
--                              └──→ cancelled (khách/nhân viên huỷ)
--
--  BẤT BIẾN QUAN TRỌNG: một bàn không bị đặt CHỒNG GIỜ. Đặt bằng ràng buộc
--  EXCLUDE của PostgreSQL (cần btree_gist) chứ không chỉ kiểm tra ở ứng dụng:
--  hai khách bấm "Đặt" cùng lúc cho cùng bàn, cùng khung giờ → một người nhận
--  lỗi 23P01, không bao giờ có hai lượt đặt trùng nhau trong CSDL.
-- =============================================================================
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS reservations (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    code             TEXT        NOT NULL UNIQUE,         -- mã xác nhận đưa cho khách
    customer_name    TEXT        NOT NULL,
    phone            TEXT        NOT NULL,
    party_size       INTEGER     NOT NULL CHECK (party_size BETWEEN 1 AND 50),
    reserved_at      TIMESTAMPTZ NOT NULL,
    ends_at          TIMESTAMPTZ NOT NULL,
    table_id         UUID        REFERENCES tables(id) ON DELETE SET NULL,
    table_code       TEXT,
    status           TEXT        NOT NULL DEFAULT 'pending'
                                 CHECK (status IN ('pending','confirmed','seated','completed','cancelled','no_show')),
    source           TEXT        NOT NULL DEFAULT 'online' CHECK (source IN ('online','phone','walk_in')),
    note             TEXT,
    cancel_reason    TEXT,
    created_by       UUID        REFERENCES users(id),
    created_by_name  TEXT,
    confirmed_at     TIMESTAMPTZ,
    seated_at        TIMESTAMPTZ,
    closed_at        TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ends_at > reserved_at)
);

ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_no_overlap;
ALTER TABLE reservations ADD CONSTRAINT reservations_no_overlap
  EXCLUDE USING gist (table_id WITH =, tstzrange(reserved_at, ends_at, '[)') WITH &&)
  WHERE (table_id IS NOT NULL AND status IN ('pending','confirmed','seated'));

CREATE INDEX IF NOT EXISTS reservations_time_idx   ON reservations (reserved_at);
CREATE INDEX IF NOT EXISTS reservations_phone_idx  ON reservations (phone);
CREATE INDEX IF NOT EXISTS reservations_active_idx ON reservations (reserved_at)
  WHERE status IN ('pending','confirmed');

COMMENT ON TABLE reservations IS 'Đặt bàn trước (module reservation)';
