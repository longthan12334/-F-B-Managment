# Tính năng mở rộng: Bếp · Thanh toán online · Đặt bàn · Kho · Thành viên

Tài liệu này mô tả 5 module mới (tổng cộng 13 module), cách cấu hình cổng
thanh toán thật, kết quả kiểm thử tải và quy trình kiểm tra hệ thống sau khi
triển khai lên VPS với tên miền thật.

---

## 1. Tổng quan module mới

| Module | Vai trò | Bảng sở hữu | Phụ thuộc (qua contract) |
|---|---|---|---|
| `kitchen` | Màn hình bếp (KDS): phiếu theo bàn, chờ → đang nấu → ra món, báo trễ | *(không có — đọc qua `ordering`)* | identity, ordering |
| `payment-gateway` | VNPay / MoMo: tạo QR, nhận IPN có chữ ký, tự lập hoá đơn | `payment_transactions` | identity, billing |
| `reservation` | Khách đặt bàn online, nhân viên xác nhận / check-in, tự xếp bàn | `reservations` | identity, dining |
| `inventory` | Nguyên liệu, định mức món, tự trừ kho khi xuất hoá đơn, cảnh báo sắp hết | `inventory_ingredients`, `inventory_recipes`, `inventory_movements` | identity, catalog, ordering |
| `loyalty` | Tích điểm theo SĐT, hạng thành viên, đổi điểm khi thanh toán | `loyalty_members`, `loyalty_transactions` | identity |

Thay đổi ở module cũ (giữ nguyên ranh giới — `npm run check:boundaries` sạch):

- `ordering`: thêm trạng thái món **`cooking`** (vẫn được tính tiền như `confirmed`/`served`).
- `billing`: nhận `customer_phone`, `redeem_points`, `payment_ref`; trừ điểm **trong cùng transaction** lập hoá đơn.
- `identity`: thêm vai trò **`kitchen`** (tài khoản mẫu `kitchen` / `123`) và các quyền mới.
- Mã đơn / hoá đơn / yêu cầu gọi món dài hơn (8 ký tự ngẫu nhiên) — xem mục 4.3.

### Giao diện

| Đường dẫn | Ai dùng | Nội dung |
|---|---|---|
| `/kitchen` | bếp, admin | 3 cột phiếu, bấm *Nấu* / *Xong* / *Hoàn tác*, nấu/ra cả phiếu, tổng hợp theo món, âm báo món mới |
| `/kitchen/inventory`, `/admin/inventory` | bếp (nhập hàng, báo huỷ), admin (toàn quyền) | Tồn kho, định mức, số phần còn làm được, sổ kho |
| `/cashier/detail/:code` → **Thanh toán** | thu ngân | Tra điểm theo SĐT, đổi điểm, **QR VNPay/MoMo** tự chuyển sang hoá đơn khi tiền về |
| `/reserve` | khách (công khai) | Chọn ngày, số khách, giờ trống → nhận mã; tra cứu / huỷ bằng mã + SĐT |
| `/cashier/reservations`, `/waiter/reservations`, `/admin/reservations` | nhân viên | Danh sách theo ngày, xác nhận / khách tới / không đến, ghi nhận đặt qua điện thoại |
| `/payment/result` | khách (công khai) | Trang cổng thanh toán chuyển về; hỏi lại server trạng thái thật |
| `/admin/loyalty` | admin | Quy tắc, thành viên, lịch sử điểm, điều chỉnh điểm có lý do |
| `/admin/payments` | admin | Trạng thái cấu hình từng cổng, danh sách giao dịch, xử lý giao dịch "cần kiểm tra" |

---

## 2. Thanh toán online — cách hoạt động

```
Thu ngân bấm "VNPay"  ──►  POST /api/payments  (tính tiền qua billing.previewCheckout)
                            │  lưu payment_transactions (pending, hết hạn sau 15')
                            ▼
                 URL thanh toán đã ký HMAC-SHA512 → hiện mã QR
Khách quét, trả tiền ──►  VNPay gọi IPN  GET /api/payments/vnpay/ipn  (server ↔ server)
                            │  1. kiểm chữ ký        → sai: RspCode 97
                            │  2. tìm giao dịch      → không có: 01
                            │  3. so số tiền         → lệch: 04 (KHÔNG đổi trạng thái)
                            │  4. đã xử lý rồi       → 02 (idempotent)
                            │  5. tính lại tiền, gọi billing.checkout(payment_method=vnpay)
                            ▼
                 Hoá đơn + cộng điểm + trừ kho  →  socket "payment:updated"  →  màn thu ngân hiện hoá đơn
Trình duyệt khách ──► GET /api/payments/vnpay/return → chuyển tới /payment/result (chỉ hiển thị)
```

Nguyên tắc an toàn:

- **Chỉ IPN có chữ ký mới làm thay đổi tiền.** Trang `return` chỉ để hiển thị.
- So chữ ký bằng `crypto.timingSafeEqual` (chống dò chữ ký theo thời gian phản hồi).
- Chuyển trạng thái `pending → processing` bằng **một câu UPDATE có điều kiện** —
  hai IPN đến cùng lúc chỉ một cái được lập hoá đơn.
- Tiền đã về nhưng lập hoá đơn lỗi (ví dụ thu ngân vừa sửa đơn) → trạng thái
  **`needs_review`**, hiện ở `/admin/payments` để đối soát thủ công. Cổng vẫn nhận
  phản hồi "đã nhận" để không gọi lại vô hạn.
- Cổng **giả lập** (`mock`) để demo/kiểm thử, **luôn tắt khi `NODE_ENV=production`**.

### 2.1. Cấu hình VNPay (sandbox → thật)

1. Đăng ký sandbox: <https://sandbox.vnpayment.vn/devreg/> → nhận `vnp_TmnCode` và `vnp_HashSecret` qua email.
2. Điền vào `.env`:
   ```env
   PUBLIC_API_URL=https://nhahang.example.com
   PUBLIC_WEB_URL=https://nhahang.example.com
   VNPAY_TMN_CODE=<TmnCode>
   VNPAY_HASH_SECRET=<HashSecret>
   ```
3. Khai báo **IPN URL** với VNPay (trang quản trị merchant hoặc email hỗ trợ):
   `https://nhahang.example.com/api/payments/vnpay/ipn`
4. Thanh toán thử bằng thẻ test mà VNPay cung cấp trong email/trang tài liệu sandbox.
5. Lên production: ký hợp đồng với VNPay, đổi `VNPAY_PAY_URL=https://pay.vnpayment.vn/vpcpay.html`
   và bộ mã thật.

> IPN là VNPay gọi **từ internet vào** máy chủ, nên chỉ chạy được khi hệ thống có
> địa chỉ công khai (VPS + tên miền, hoặc tạm thời qua Cloudflare Tunnel / ngrok).
> Khi chạy ở `localhost`, dùng cổng giả lập hoặc kiểm thử tự động (mục 4).

### 2.2. Cấu hình MoMo

1. Tài khoản test: <https://developers.momo.vn> → *Partner Code*, *Access Key*, *Secret Key*.
2. `.env`: `MOMO_PARTNER_CODE`, `MOMO_ACCESS_KEY`, `MOMO_SECRET_KEY`
   (endpoint test mặc định `https://test-payment.momo.vn/v2/gateway/api/create`).
3. IPN của MoMo: `https://nhahang.example.com/api/payments/momo/ipn` (gửi kèm trong mỗi
   yêu cầu tạo giao dịch, không cần khai báo riêng).

`deploy/cloud/scripts/check-env.sh` kiểm tra các biến này trước khi triển khai
(URL công khai phải là `https://`, đủ bộ khoá, cảnh báo khi còn trỏ sandbox).

---

## 3. Quy tắc nghiệp vụ chính

**Tích điểm** — mỗi `LOYALTY_EARN_PER_AMOUNT` (10.000đ) thanh toán = 1 điểm, nhân hệ số
hạng: Thành viên ×1, Bạc (≥ 500 điểm tích luỹ) ×1,1, Vàng (≥ 2.000) ×1,2. Điểm cộng
khi hoá đơn phát hành (sự kiện `INVOICE_ISSUED`), mỗi hoá đơn đúng một lần (UNIQUE
trên chứng từ). Đổi điểm: 1 điểm = 1.000đ, tối đa 50% tiền hàng; trừ trong cùng
transaction với hoá đơn, khoá dòng thành viên để hai quầy không tiêu trùng số dư.

**Đặt bàn** — giờ mở cửa 9h–22h, mỗi lượt giữ bàn 120 phút, đặt trước tối đa 30 ngày,
khách online đặt trước ít nhất 30 phút và tối đa 3 lượt đang hiệu lực mỗi SĐT. Hệ
thống tự chọn **bàn nhỏ nhất đủ chỗ**; ràng buộc `EXCLUDE USING gist` của PostgreSQL
bảo đảm **không thể** có hai lượt chồng giờ trên cùng một bàn, kể cả khi hai
request đến cùng lúc. Quá giờ hẹn 30 phút chưa tới → tự đánh dấu *không đến*.

**Kho** — khai báo định mức 1 phần món; hoá đơn phát hành → trừ kho theo món thực bán
(chỉ món được tính tiền). Tồn kho **được phép âm** (bếp vẫn nấu khi sổ chưa kịp nhập
hàng — số âm là tín hiệu cần kiểm kê, tốt hơn chặn bán). Nhập hàng tính lại giá vốn
bình quân gia quyền. Chuyển từ *đủ* sang *sắp hết* → bắn sự kiện + realtime cho bếp/admin.

**Bếp** — món vào bếp khi được xác nhận. Món chờ quá `KITCHEN_LATE_AFTER_MINUTES` (15')
bị đánh dấu trễ và đẩy phiếu lên đầu. Nhân viên phục vụ xem được bảng bếp nhưng
không thao tác được (chỉ `kitchen` và `admin`).

---

## 4. Kiểm thử

### 4.1. Tự động

| Loại | Số ca | Lệnh |
|---|:---:|---|
| Đơn vị (domain, gồm 15 ca mới: chữ ký VNPay/MoMo, quyết định IPN, điểm, đặt bàn, kho, phiếu bếp) | 39 | `npm test` |
| Đầu-cuối tính năng mới (bếp, thành viên, thanh toán giả lập + IPN VNPay có chữ ký, đặt bàn, kho) | 74 | `npm run test:features` |
| Kiểm thử tải | 7 kịch bản | `npm run test:load` |

`test:features` ký IPN VNPay bằng cùng thuật toán với VNPay (khoá thử
`TEST_VNPAY_HASH_SECRET`), kiểm tra: chữ ký sai → 97, sai số tiền → 04 và **giao dịch
vẫn chờ**, IPN hợp lệ → hoá đơn, IPN lặp lại → 02 và không lập hoá đơn thứ hai.

### 4.2. Kiểm thử tải — cách chạy

```bash
# Máy chủ thử phải tắt giới hạn tần suất, nếu không sẽ đo... bộ giới hạn:
RL_API_MAX=100000 RL_PUBLIC_MAX=100000 RL_AUTH_MAX=10000 npm start

# Cửa sổ khác (CSDL THỬ — kịch bản ghi tạo đơn và hoá đơn thật):
LOAD_BASE=http://127.0.0.1:3000 npm run test:load
```

Biến điều chỉnh: `LOAD_DURATION` (giây/kịch bản), `LOAD_CONCURRENCY`, `LOAD_FLOWS`,
`LOAD_FLOW_ROUNDS`, `LOAD_SOCKETS`, `LOAD_P95_MS` (ngưỡng đạt). Kết quả đầy đủ (kể cả
mã lỗi mẫu) ghi ra `back-end/tests/load/last-result.json`; lệnh thoát mã 1 nếu
kịch bản đọc nào có p95 vượt ngưỡng hoặc lỗi > 1% — dùng được trong CI.

### 4.3. Kết quả đo (máy phát triển)

Môi trường: 1 tiến trình Node 20, PostgreSQL 16 trong Docker Desktop, cùng một máy
Windows (máy tạo tải và máy chủ dùng chung CPU — số liệu là **cận dưới**). 50 người
dùng đồng thời, 15 giây mỗi kịch bản đọc.

| Kịch bản | Thông lượng | p95 | Lỗi |
|---|---:|---:|---:|
| `GET /api/health/live` | ~4.100 req/s | 23 ms | 0% |
| `GET /api/tables` (sơ đồ bàn + trạng thái) | ~590 req/s | 107 ms | 0% |
| `GET /api/menu` | ~560 req/s | 109 ms | 0% |
| `GET /api/kitchen/board` | ~620 req/s | 102 ms | 0% |
| `GET /api/reservations/public/availability` | ~540 req/s | 113 ms | 0% |
| Luồng ghi: mở đơn → bếp nấu → ra món → xem trước → thanh toán (10 bàn song song × 15 vòng) | 150 hoá đơn | 744 ms / vòng 6 request | 0% |
| WebSocket: 300 kết nối đồng thời, một thay đổi phát tới tất cả | 300/300 | 39 ms | 0% |

**Phát hiện nhờ kiểm thử tải** — ở lần chạy thứ hai, 1/50 lượt thanh toán trả 409
*"Đơn này vừa được thanh toán bởi người khác"* dù mỗi luồng dùng bàn riêng. Nguyên
nhân: mã hoá đơn `INV-<giây>-<4 hex>` chỉ có 65.536 giá trị mỗi giây, và `NOW()` là
giờ **bắt đầu transaction** nên các thanh toán đồng thời dùng chung tiền tố → trùng
mã → vi phạm UNIQUE, và thông báo lỗi lại đổ cho "người khác thanh toán". Sửa:

- migration 021/022/023: mã đơn, hoá đơn, yêu cầu gọi món dùng `clock_timestamp()` +
  8 ký tự hex (~4,3 tỷ giá trị/giây). Mã đã phát hành giữ nguyên;
- billing chỉ báo "đã được thanh toán" khi đúng ràng buộc `order_id` bị vi phạm.

Sau khi sửa: 150 luồng ghi, 0 lỗi.

Ghi chú: `/api/health` (bản chi tiết: CSDL + kho ảnh + từng module) chậm hơn nhiều
(p95 ~700 ms dưới tải) — đúng thiết kế: Caddy production chặn nó từ internet, bộ
cân bằng tải dùng `/api/health/live` và `/api/health/ready`.

---

## 5. Chạy thật trên VPS với tên miền thật

Triển khai theo [DEPLOY-CLOUDFLARE.md](../DEPLOY-CLOUDFLARE.md) (khuyến nghị) hoặc
[DEPLOYMENT.md](../DEPLOYMENT.md). Bổ sung so với trước:

1. Thêm các biến mục 2 vào `.env` trên VPS (mẫu: `deploy/cloud/env.example`), chạy
   `./scripts/check-env.sh`.
2. Cloudflare: bật **WebSockets** (Network) — màn hình bếp và thu ngân cần realtime.
3. Nếu dùng WAF/Bot Fight của Cloudflare: thêm luật **bỏ qua** cho
   `/api/payments/vnpay/ipn` và `/api/payments/momo/ipn` (máy chủ VNPay/MoMo không
   vượt được thử thách JavaScript → IPN bị chặn → giao dịch kẹt ở "chờ").
4. Sau khi triển khai, từ máy bất kỳ:

```bash
./deploy/verify-vps.sh nhahang.example.com
# Kèm đăng nhập thử + tải nhẹ chỉ đọc:
VERIFY_USER=cashier VERIFY_PASSWORD='***' VERIFY_LOAD=1 ./deploy/verify-vps.sh nhahang.example.com
```

`verify-vps.sh` **chỉ đọc**, kiểm tra: DNS; chứng chỉ TLS hợp lệ và số ngày còn hạn;
`http → https`; health live/ready; HSTS; `/api/health` chi tiết không lộ ra ngoài;
SPA fallback cho `/reserve`, `/payment/result`; bắt tay socket.io và nâng cấp
WebSocket (101) qua proxy; IPN VNPay/MoMo gọi được từ internet và **từ chối chữ ký
sai**; cổng giả lập đã tắt; API công khai đặt bàn; API bếp yêu cầu đăng nhập.
Thoát mã 1 nếu có lỗi — đặt được vào bước cuối của GitHub Actions.

Với `VERIFY_LOAD=1`, kiểm thử tải chạy ở chế độ **chỉ đọc** (`LOAD_READ_ONLY=1`): không
tạo đơn, bỏ qua API mà tài khoản không có quyền, và coi 429 là bình thường (rate
limit production đang hoạt động đúng).

> **Trạng thái:** script đã được chạy thử với máy chủ cục bộ (các mục không phụ
> thuộc TLS/tên miền đều đạt, và đã sửa 2 lỗi của chính script nhờ lần chạy này).
> Chưa chạy trên VPS + tên miền thật vì môi trường phát triển không có quyền truy
> cập VPS — cần chạy lại sau lần triển khai đầu tiên.
