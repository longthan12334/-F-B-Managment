-- =============================================================================
--  MODULE: identity — Thêm vai trò `kitchen` (nhân viên bếp)
-- -----------------------------------------------------------------------------
--  Giảng viên có nhắc tới tác nhân Bếp. Vai trò này chỉ dùng màn hình bếp (KDS)
--  và nhập kho; không thanh toán, không xem báo cáo doanh thu.
-- =============================================================================
DO $$
DECLARE cname TEXT;
BEGIN
  SELECT conname INTO cname FROM pg_constraint
   WHERE conrelid = 'users'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%role%';
  IF cname IS NOT NULL THEN EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', cname); END IF;
END $$;

ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin','cashier','waiter','kitchen'));

COMMENT ON COLUMN users.role IS 'admin | cashier | waiter | kitchen';
