-- =============================================================================
--  MODULE: ordering — Trạng thái "đang nấu" cho màn hình bếp (KDS)
-- -----------------------------------------------------------------------------
--  Vòng đời dòng món sau khi bổ sung:
--
--    pending_confirm ──duyệt──→ confirmed ──bếp nhận──→ cooking ──xong──→ served
--          │                        │                                   ▲
--          └──từ chối──→ rejected   └───────── ra món luôn (đồ uống) ───┘
--
--  `cooking` vẫn được TÍNH TIỀN như confirmed/served: món đã được nhà hàng nhận.
-- =============================================================================
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cooking_at TIMESTAMPTZ;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cooked_by  UUID REFERENCES users(id);

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_status_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_status_check
  CHECK (status IN ('pending_confirm','confirmed','cooking','rejected','served','cancelled'));

-- Hàng đợi bếp được tra liên tục: chỉ các món đã nhận mà chưa ra
CREATE INDEX IF NOT EXISTS order_items_kitchen_idx
  ON order_items (created_at)
  WHERE status IN ('confirmed','cooking');

COMMENT ON COLUMN order_items.cooking_at IS 'Thời điểm bếp bắt đầu nấu (màn hình bếp)';
COMMENT ON COLUMN order_items.status IS
  'pending_confirm | confirmed | cooking=bếp đang nấu | rejected | served | cancelled';
