-- =============================================================================
--  MODULE: ordering — Dọn món "mồ côi" chờ duyệt trong đơn đã đóng (T12-M1)
-- -----------------------------------------------------------------------------
--  Trước bản sửa T12-M1, huỷ đơn / dọn bàn không đụng tới món khách gọi đang
--  chờ duyệt (pending_confirm): món nằm lại trong đơn đã huỷ, lượt gọi món của
--  khách treo mãi trong hàng đợi, và nhân viên còn duyệt được nó vào đơn đã huỷ.
--  (Một số ít món cũng lọt vào đơn đã thanh toán do lỗi T12-C1, đã sửa.)
--
--  Nay huỷ đơn huỷ luôn các món này. Migration này áp dụng cùng quy tắc cho dữ
--  liệu sẵn có. Món chờ duyệt không bao giờ được tính tiền, nên hoá đơn và báo
--  cáo không đổi. guest-access tự đối soát trạng thái lượt gọi món lúc khởi động.
-- =============================================================================

UPDATE order_items AS oi
SET status        = 'cancelled',
    reviewed_at   = COALESCE(oi.reviewed_at, NOW()),
    reject_reason = COALESCE(oi.reject_reason, 'Đơn đã đóng trước khi duyệt')
FROM orders AS o
WHERE o.id = oi.order_id
  AND oi.status = 'pending_confirm'
  AND o.status IN ('completed', 'cancelled');
