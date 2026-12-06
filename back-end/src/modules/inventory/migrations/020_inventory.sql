-- =============================================================================
--  MODULE: inventory — Kho nguyên liệu
--  Sở hữu: inventory_ingredients, inventory_recipes, inventory_movements
--  Phụ thuộc: menu_items (catalog), users (identity)
-- -----------------------------------------------------------------------------
--  • inventory_ingredients : tồn kho hiện tại + ngưỡng cảnh báo của từng nguyên liệu
--  • inventory_recipes     : định mức — 1 phần món X dùng bao nhiêu nguyên liệu Y
--  • inventory_movements   : sổ kho (nhập, xuất bán, kiểm kê, huỷ hỏng) — chỉ thêm
--
--  Xuất kho tự động khi HOÁ ĐƠN được phát hành (món đã bán thật). Mỗi hoá đơn chỉ
--  trừ kho một lần cho mỗi nguyên liệu nhờ UNIQUE (kind, ref_type, ref_id,
--  ingredient_id) — sự kiện có phát lại cũng không trừ hai lần.
--
--  Tồn kho ĐƯỢC PHÉP ÂM: thực tế bếp vẫn nấu dù sổ sách chưa kịp nhập hàng. Số
--  âm là tín hiệu cần kiểm kê, tốt hơn là chặn bán.
-- =============================================================================
CREATE TABLE IF NOT EXISTS inventory_ingredients (
    id             UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    name           TEXT          NOT NULL,
    unit           TEXT          NOT NULL,                 -- kg, g, l, ml, quả, gói…
    quantity       NUMERIC(14,3) NOT NULL DEFAULT 0,
    min_quantity   NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
    cost_per_unit  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cost_per_unit >= 0),
    is_active      BOOLEAN       NOT NULL DEFAULT TRUE,
    note           TEXT,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_ingredient_name_uq
  ON inventory_ingredients (lower(name)) WHERE is_active;

CREATE TABLE IF NOT EXISTS inventory_recipes (
    menu_item_id   UUID          NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
    ingredient_id  UUID          NOT NULL REFERENCES inventory_ingredients(id) ON DELETE CASCADE,
    quantity       NUMERIC(14,3) NOT NULL CHECK (quantity > 0),   -- theo đơn vị của nguyên liệu
    PRIMARY KEY (menu_item_id, ingredient_id)
);

CREATE INDEX IF NOT EXISTS inventory_recipes_ingredient_idx ON inventory_recipes (ingredient_id);

CREATE TABLE IF NOT EXISTS inventory_movements (
    id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    ingredient_id   UUID          NOT NULL REFERENCES inventory_ingredients(id) ON DELETE CASCADE,
    kind            TEXT          NOT NULL CHECK (kind IN ('stock_in','consume','adjust','waste')),
    quantity        NUMERIC(14,3) NOT NULL,          -- dương: nhập · âm: xuất
    balance_after   NUMERIC(14,3) NOT NULL,
    unit_cost       NUMERIC(12,2),
    ref_type        TEXT,                            -- 'invoice' | 'manual'
    ref_id          TEXT,
    ref_code        TEXT,
    note            TEXT,
    created_by      UUID          REFERENCES users(id),
    created_by_name TEXT,
    created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_movement_once_per_ref
  ON inventory_movements (kind, ref_type, ref_id, ingredient_id) WHERE ref_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inventory_movements_ingredient_idx ON inventory_movements (ingredient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inventory_movements_created_idx    ON inventory_movements (created_at DESC);

COMMENT ON TABLE inventory_ingredients IS 'Nguyên liệu và tồn kho (module inventory)';
COMMENT ON TABLE inventory_recipes     IS 'Định mức nguyên liệu cho 1 phần món';
COMMENT ON TABLE inventory_movements   IS 'Sổ kho — chỉ thêm, không sửa';
