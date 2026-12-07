#!/usr/bin/env bash
# =============================================================================
#  verify-vps.sh — Kiểm tra hệ thống ĐÃ CHẠY THẬT trên VPS + tên miền thật
# -----------------------------------------------------------------------------
#  Chạy từ BẤT KỲ máy nào có internet (máy cá nhân, CI) sau khi triển khai:
#
#    ./deploy/verify-vps.sh nhahang.example.com
#
#  Tuỳ chọn (biến môi trường):
#    VERIFY_USER / VERIFY_PASSWORD   Đăng nhập thử một tài khoản (nên là tài
#                                    khoản thu ngân, KHÔNG dùng admin).
#    VERIFY_LOAD=1                   Chạy thêm kiểm thử tải CHỈ ĐỌC 10 giây
#                                    (cần Node ≥ 18 và thư mục back-end).
#
#  Script CHỈ ĐỌC: không tạo đơn, không ghi dữ liệu. Thoát mã 1 nếu có lỗi.
#  Kiểm tra:
#    1. DNS, chứng chỉ TLS hợp lệ + số ngày còn hạn, chuyển hướng http → https
#    2. Health (live/ready), header bảo mật, /api/health chi tiết KHÔNG lộ ra ngoài
#    3. Web: trang chủ, /reserve, /payment/result (SPA fallback)
#    4. WebSocket: bắt tay socket.io (polling) + nâng cấp websocket (101)
#    5. Thanh toán: IPN VNPay/MoMo gọi được từ internet và TỪ CHỐI chữ ký sai;
#       cổng giả lập đã tắt
#    6. API công khai đặt bàn; (tuỳ chọn) đăng nhập + màn hình bếp
# =============================================================================
set -uo pipefail

DOMAIN="${1:-${DOMAIN:-}}"
if [[ -z "$DOMAIN" ]]; then
  echo "Cách dùng: $0 <ten-mien>   (VD: $0 nhahang.example.com)" >&2
  exit 2
fi
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
# VERIFY_SCHEME=http chỉ để chạy thử script với máy cục bộ (mục TLS sẽ báo lỗi — đúng)
BASE="${VERIFY_SCHEME:-https}://$DOMAIN"
CURL=(curl -sS --max-time 15)

errors=0; warns=0
ok()   { echo "  ✓ $*"; }
bad()  { echo "  ✗ $*"; errors=$((errors + 1)); }
warn() { echo "  ! $*"; warns=$((warns + 1)); }
section() { echo; echo "── $* ──"; }
code() { "${CURL[@]}" -o /dev/null -w '%{http_code}' "$@" 2>/dev/null || echo 000; }

echo "Kiểm tra $BASE  ($(date -u +%Y-%m-%dT%H:%M:%SZ))"

# ── 1. DNS & TLS ─────────────────────────────────────────────────────────────
section "1. DNS & TLS"
HOST="${DOMAIN%%:*}"
if [[ "$HOST" =~ ^[0-9.]+$ ]]; then ip="$HOST"
else
  ip="$(getent hosts "$HOST" 2>/dev/null | awk '{print $1; exit}')"
  # nslookup in địa chỉ máy chủ DNS trước — chỉ lấy địa chỉ SAU dòng "Name:"
  [[ -z "$ip" ]] && ip="$(nslookup "$HOST" 2>/dev/null | awk '/^Name:/{f=1} f && /^Address/{print $NF; exit}')"
fi
if [[ -n "$ip" ]]; then ok "DNS $HOST → $ip"; else bad "Không phân giải được $HOST"; fi

# curl KHÔNG có -k: chứng chỉ sai/hết hạn/self-signed sẽ làm lệnh lỗi
if "${CURL[@]}" -o /dev/null "$BASE/" 2>/tmp/verify-tls.$$; then
  ok "Chứng chỉ TLS hợp lệ (trình duyệt tin cậy)"
else
  bad "TLS lỗi: $(head -c 200 /tmp/verify-tls.$$)"
fi
rm -f /tmp/verify-tls.$$
if command -v openssl >/dev/null 2>&1; then
  end="$(echo | openssl s_client -servername "$HOST" -connect "$HOST:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
  if [[ -n "$end" ]]; then
    end_s="$(date -d "$end" +%s 2>/dev/null || date -j -f '%b %d %T %Y %Z' "$end" +%s 2>/dev/null || echo 0)"
    days=$(( (end_s - $(date +%s)) / 86400 ))
    if (( days < 7 )); then bad "Chứng chỉ còn $days ngày"; elif (( days < 21 )); then warn "Chứng chỉ còn $days ngày"; else ok "Chứng chỉ còn $days ngày"; fi
  fi
fi
redir="$("${CURL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "http://$DOMAIN/" 2>/dev/null || echo 000)"
if [[ "$redir" =~ ^30[1278]\ https:// ]]; then ok "http:// chuyển hướng sang https://"
elif [[ "$redir" == 000* ]]; then warn "Cổng 80 không mở (chấp nhận được nếu Cloudflare 'Always Use HTTPS')"
else bad "http:// không chuyển sang https:// ($redir)"
fi

# ── 2. Health & header bảo mật ───────────────────────────────────────────────
section "2. Health & header"
[[ "$(code "$BASE/api/health/live")" == 200 ]] && ok "/api/health/live 200" || bad "/api/health/live không trả 200"
ready="$("${CURL[@]}" "$BASE/api/health/ready" 2>/dev/null)"
[[ "$ready" == *'"success":true'* || "$ready" == *'"ready":true'* || "$ready" == *'ok'* ]] \
  && ok "/api/health/ready: sẵn sàng (CSDL kết nối được)" || bad "/api/health/ready lỗi: ${ready:0:160}"
deep="$(code "$BASE/api/health")"
if [[ "$deep" == 200 ]]; then warn "/api/health (chi tiết hạ tầng) đang công khai — nên chặn ở reverse proxy"
else ok "/api/health chi tiết không lộ ra ngoài (HTTP $deep)"; fi
hdr="$("${CURL[@]}" -D - -o /dev/null "$BASE/" 2>/dev/null | tr -d '\r' | tr 'A-Z' 'a-z')"
for h in strict-transport-security x-content-type-options; do
  [[ "$hdr" == *"$h:"* ]] && ok "Header $h" || warn "Thiếu header $h"
done
[[ "$hdr" == *"x-powered-by:"* ]] && warn "Header x-powered-by lộ công nghệ máy chủ"

# ── 3. Web ───────────────────────────────────────────────────────────────────
section "3. Giao diện web"
for p in / /login /reserve "/payment/result?txn=TEST"; do
  c="$(code "$BASE$p")"
  [[ "$c" == 200 ]] && ok "$p → 200" || bad "$p → $c (thiếu SPA fallback?)"
done
"${CURL[@]}" "$BASE/" 2>/dev/null | grep -qi '<div id="root"' && ok "index.html là bản build React" || warn "Không thấy #root trong index.html"

# ── 4. WebSocket ─────────────────────────────────────────────────────────────
section "4. Realtime (socket.io)"
hs="$("${CURL[@]}" "$BASE/socket.io/?EIO=4&transport=polling" 2>/dev/null)"
[[ "$hs" == 0\{* ]] && ok "Bắt tay socket.io (polling) OK" || bad "Bắt tay socket.io lỗi: ${hs:0:120}"
key="$(head -c 16 /dev/urandom | base64)"
up="$("${CURL[@]}" --http1.1 -o /dev/null -w '%{http_code}' --max-time 5 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H "Sec-WebSocket-Key: $key" \
  "$BASE/socket.io/?EIO=4&transport=websocket" 2>/dev/null)"
[[ "$up" == 101 ]] && ok "Nâng cấp WebSocket 101 (proxy chuyển tiếp Upgrade đúng)" \
  || bad "Nâng cấp WebSocket trả $up — kiểm tra proxy (Caddy/nginx/Cloudflare WebSockets)"

# ── 5. Thanh toán ────────────────────────────────────────────────────────────
section "5. Cổng thanh toán"
gw="$("${CURL[@]}" "$BASE/api/payments/vnpay/ipn?vnp_TxnRef=VERIFY&vnp_SecureHash=00" 2>/dev/null)"
if [[ "$gw" == *'"RspCode":"97"'* ]]; then ok "IPN VNPay truy cập được từ internet và từ chối chữ ký sai (97)"
else bad "IPN VNPay không như mong đợi: ${gw:0:160}"; fi
mm="$(code -X POST -H 'Content-Type: application/json' -d '{"orderId":"VERIFY","signature":"00"}' "$BASE/api/payments/momo/ipn")"
[[ "$mm" == 204 ]] && ok "IPN MoMo truy cập được (204)" || bad "IPN MoMo trả $mm"
# Cổng tắt → "Not found"; cổng bật nhưng không có mã → "Không tìm thấy giao dịch"
mk="$("${CURL[@]}" "$BASE/api/payments/mock/VERIFY" 2>/dev/null)"
if [[ "$mk" == "Not found" || "$mk" == *"Cannot GET"* ]]; then ok "Cổng giả lập đã tắt"
else bad "Cổng giả lập còn mở — đặt NODE_ENV=production (phản hồi: ${mk:0:80})"; fi
st="$(code "$BASE/api/payments/public/status/VERIFY")"
[[ "$st" == 404 ]] && ok "Tra cứu trạng thái giao dịch công khai hoạt động (404 cho mã không tồn tại)" || warn "/api/payments/public/status trả $st"

# ── 6. API nghiệp vụ ─────────────────────────────────────────────────────────
section "6. API"
today="$(TZ=Asia/Ho_Chi_Minh date +%F)"
av="$("${CURL[@]}" "$BASE/api/reservations/public/availability?date=$today&party_size=2" 2>/dev/null)"
[[ "$av" == *'"slots"'* ]] && ok "Đặt bàn công khai: trả danh sách giờ trống" || bad "Đặt bàn công khai lỗi: ${av:0:160}"
[[ "$(code "$BASE/api/kitchen/board")" == 401 ]] && ok "API bếp yêu cầu đăng nhập (401)" || bad "API bếp không chặn truy cập ẩn danh"

if [[ -n "${VERIFY_USER:-}" && -n "${VERIFY_PASSWORD:-}" ]]; then
  body="$(printf '{"username":"%s","password":"%s"}' "$VERIFY_USER" "$VERIFY_PASSWORD")"
  token="$("${CURL[@]}" -H 'Content-Type: application/json' -d "$body" "$BASE/api/auth/login" 2>/dev/null \
    | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
  if [[ -n "$token" ]]; then
    ok "Đăng nhập $VERIFY_USER thành công"
    c="$(code -H "Authorization: Bearer $token" "$BASE/api/tables?with_status=true")"
    [[ "$c" == 200 ]] && ok "Sơ đồ bàn 200" || bad "Sơ đồ bàn trả $c"
    g="$("${CURL[@]}" -H "Authorization: Bearer $token" "$BASE/api/payments/gateways" 2>/dev/null)"
    [[ "$g" == *'"enabled":true'* ]] && ok "Có ít nhất một cổng thanh toán đang bật" || warn "Chưa bật cổng thanh toán nào (hoặc tài khoản không có quyền xem)"
  else
    bad "Đăng nhập $VERIFY_USER thất bại"
  fi
else
  echo "  (bỏ qua đăng nhập — đặt VERIFY_USER/VERIFY_PASSWORD để kiểm tra)"
fi

# ── 7. Tải (tuỳ chọn, chỉ đọc) ───────────────────────────────────────────────
if [[ "${VERIFY_LOAD:-0}" == 1 ]]; then
  section "7. Kiểm thử tải chỉ đọc (10 giây/kịch bản)"
  here="$(cd "$(dirname "$0")/.." && pwd)"
  if command -v node >/dev/null 2>&1 && [[ -f "$here/back-end/tests/load/load-test.js" ]]; then
    LOAD_BASE="$BASE" LOAD_READ_ONLY=1 LOAD_ALLOW_429=1 LOAD_DURATION=10 LOAD_CONCURRENCY="${VERIFY_LOAD_CONCURRENCY:-20}" \
      LOAD_USER="${VERIFY_USER:-}" LOAD_PASSWORD="${VERIFY_PASSWORD:-}" \
      node "$here/back-end/tests/load/load-test.js" | grep -E '▶|✓|✗|⚠' || bad "Kiểm thử tải không đạt"
  else
    warn "Cần Node ≥ 18 và mã nguồn back-end để chạy kiểm thử tải"
  fi
fi

echo
if (( errors > 0 )); then echo "KHÔNG ĐẠT: $errors lỗi, $warns cảnh báo."; exit 1; fi
echo "ĐẠT: 0 lỗi, $warns cảnh báo."
