-- =============================================================================
--  MODULE: guest-access — Mã yêu cầu gọi món đủ dài để không trùng khi nhiều giao dịch cùng giây
-- -----------------------------------------------------------------------------
--  Mã cũ: 'REQ-' + giây bắt đầu transaction (NOW()) + 4 ký tự hex = 65.536 giá
--  trị mỗi giây. Kiểm thử tải (tests/load) cho thấy nhiều transaction cùng giây
--  thỉnh thoảng sinh trùng mã → vi phạm UNIQUE → thao tác lỗi 409.
--  Mã mới: clock_timestamp() (giờ thực, không phải giờ bắt đầu transaction)
--  + 8 ký tự hex (≈4,3 tỷ giá trị mỗi giây). Mã đã phát hành giữ nguyên.
-- =============================================================================
ALTER TABLE guest_order_requests ALTER COLUMN code
  SET DEFAULT ('REQ-' || to_char(clock_timestamp(),'YYMMDDHH24MISS') || '-' || substr(md5(gen_random_uuid()::text),1,8));
