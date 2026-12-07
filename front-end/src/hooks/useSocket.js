// =============================================================================
//  useSocket — một kết nối socket.io dùng chung cho các màn nhân viên
// -----------------------------------------------------------------------------
//  Kết nối realtime là "phiên đăng nhập thứ hai" (T12-H10):
//   • `auth` là HÀM → mỗi lần nối (lại) đọc token MỚI NHẤT trong tokenStore.
//     Trước đây token bị chụp lúc tạo socket (sống 15 phút): rớt mạng một lần là
//     nối lại bằng token cũ, bị từ chối mãi, màn POS ngừng cập nhật âm thầm.
//   • Server từ chối lúc bắt tay, hoặc chủ động ngắt (token hết hạn, đổi vai
//     trò, khoá tài khoản) → làm mới token rồi nối lại chính socket này (giữ
//     nguyên các handler đã đăng ký). Làm mới thất bại → client.js phát
//     'session-expired', AuthContext đưa về màn đăng nhập.
//   • Đăng nhập / đăng xuất / phiên hết hạn → ngắt hẳn (disconnectSocket).
// =============================================================================
import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { tokenStore, AuthEvents, Api } from '../api/client';

let _sock = null;
let _recovering = false;
let _authFailures = 0;     // số lần liên tiếp bị server từ chối vì xác thực
let _forceRefresh = false; // server báo bị thu hồi (auth:revoked) → phải lấy token mới
const MAX_AUTH_FAILURES = 4;

/** true nếu JWT còn hạn ít nhất `marginSec` giây (chỉ đọc payload, không xác minh chữ ký). */
export function tokenFresh(token, marginSec = 10) {
  try {
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64));
    return typeof payload.exp === 'number' && payload.exp * 1000 > Date.now() + marginSec * 1000;
  } catch {
    return false;
  }
}

/**
 * Server không nhận token hiện tại (hoặc vừa ngắt mình) → lấy token mới rồi nối
 * lại. `force`: bỏ qua kiểm tra hạn, luôn gọi refresh (server đã nói token này
 * không còn dùng được — vd. tài khoản bị khoá thì refresh sẽ thất bại → đăng xuất).
 */
async function recover(sock, force) {
  if (_recovering || sock !== _sock) return;
  _recovering = true;
  try {
    _authFailures += 1;
    if (_authFailures > MAX_AUTH_FAILURES) {
      console.warn('[socket] server từ chối nhiều lần liên tiếp, dừng nối lại');
      return;
    }
    await new Promise((r) => setTimeout(r, Math.min(5000, 300 * 2 ** (_authFailures - 1))));
    if (force || !tokenFresh(tokenStore.token)) {
      const ok = await Api.refresh();   // gom chung với các lần refresh khác; hỏng → session-expired
      if (!ok) return;
    }
    if (sock === _sock && tokenStore.token) sock.connect();
  } finally {
    _recovering = false;
  }
}

/** Socket dùng chung (tạo nếu chưa có). Export để kiểm thử ngoài trình duyệt. */
export function ensureSocket() {
  if (_sock) return _sock;
  const sock = io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    auth: (cb) => cb({ token: tokenStore.token || '' }),
  });
  sock.on('connect', () => { _authFailures = 0; _forceRefresh = false; console.log('[socket] connected', sock.id); });
  sock.on('auth:revoked', (p) => { _forceRefresh = true; console.warn('[socket] bị thu hồi:', p && p.reason); });
  sock.on('auth:expired', () => console.log('[socket] token hết hạn, sẽ làm mới và nối lại'));
  sock.on('disconnect', (reason) => {
    console.log('[socket] disconnect', reason);
    // Server chủ động ngắt: socket.io KHÔNG tự nối lại trong trường hợp này
    if (reason === 'io server disconnect') recover(sock, _forceRefresh);
  });
  sock.on('connect_error', (err) => {
    console.warn('[socket] error:', err.message);
    // Bị middleware xác thực từ chối: socket.io cũng không tự thử lại
    if (/^UNAUTHORIZED/.test(err.message || '')) recover(sock, true);
  });
  _sock = sock;
  return sock;
}

export function disconnectSocket() {
  if (_sock) { try { _sock.disconnect(); } catch (_) { /* ignore */ } _sock = null; }
  _authFailures = 0;
  _forceRefresh = false;
}

// Refresh token hỏng (đăng xuất cưỡng bức) → ngắt hẳn; đăng nhập lại sẽ tạo socket mới
AuthEvents.on('session-expired', disconnectSocket);

/**
 * Subscribe many events at once. Tự động cleanup khi unmount.
 * @param {Record<string, (payload:any)=>void>} handlers
 */
export function useSocket(handlers) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    if (!tokenStore.token) return;
    const sock = ensureSocket();
    const wrapped = {};
    Object.keys(handlers || {}).forEach((evt) => {
      wrapped[evt] = (payload) => {
        const h = ref.current && ref.current[evt];
        if (typeof h === 'function') h(payload);
      };
      sock.on(evt, wrapped[evt]);
    });
    return () => {
      Object.entries(wrapped).forEach(([evt, fn]) => sock.off(evt, fn));
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
