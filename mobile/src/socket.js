// =============================================================================
//  Realtime client (Socket.IO) cho mobile.
//  - Chia sẻ apiBase với module api.js (REST)
//  - Auto-reconnect; xác thực bằng JWT (cùng secret với REST API)
//  - useRealtime(events) hook đăng ký nhanh handler trong screen
//
//  T12-H10 — kết nối realtime là "phiên đăng nhập thứ hai":
//  - `auth` là HÀM: mỗi lần nối (lại) đọc token mới nhất, không dùng token
//    chụp lúc tạo socket (15 phút là hết hạn → nối lại bị từ chối mãi).
//  - Server từ chối / chủ động ngắt (token hết hạn, đổi vai trò, khoá tài
//    khoản) → làm mới token rồi nối lại CHÍNH socket này (giữ handler). Làm
//    mới hỏng → api.js phát 'session-expired' → AuthContext đăng xuất.
// =============================================================================
import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { Api, getApiBase, getToken } from './api';

let _socket = null;
let _socketOrigin = null;
let _recovering = false;
let _authFailures = 0;
let _forceRefresh = false;
const MAX_AUTH_FAILURES = 4;

function _origin(base) {
  if (!base) return null;
  return base.replace(/\/api\/?$/, '').replace(/\/+$/, '');
}

/** true nếu JWT còn hạn ít nhất `marginSec` giây (chỉ đọc payload, không xác minh chữ ký). */
function _tokenFresh(token, marginSec = 10) {
  try {
    if (typeof atob !== 'function') return false;
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64));
    return typeof payload.exp === 'number' && payload.exp * 1000 > Date.now() + marginSec * 1000;
  } catch (_) {
    return false;
  }
}

async function _recover(sock, force) {
  if (_recovering || sock !== _socket) return;
  _recovering = true;
  try {
    _authFailures += 1;
    if (_authFailures > MAX_AUTH_FAILURES) {
      console.warn('[socket] server từ chối nhiều lần liên tiếp, dừng nối lại');
      return;
    }
    await new Promise((r) => setTimeout(r, Math.min(5000, 300 * 2 ** (_authFailures - 1))));
    if (force || !_tokenFresh(getToken())) {
      const ok = await Api.refresh();
      if (!ok) return;
    }
    if (sock === _socket && getToken()) sock.connect();
  } finally {
    _recovering = false;
  }
}

export function getSocket() { return _socket; }

export function connectSocket() {
  const origin = _origin(getApiBase());
  if (!origin) return null;
  // Đang nối lại thì dùng tiếp socket cũ (giữ handler của các màn); chỉ tạo
  // mới khi chưa có hoặc đã đổi địa chỉ server ở màn Settings.
  if (_socket && _socketOrigin === origin) return _socket;
  if (_socket) { try { _socket.disconnect(); } catch (_) {} _socket = null; }

  const sock = io(origin, {
    path: '/socket.io',
    transports: ['websocket'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1500,
    timeout: 10000,
    auth: (cb) => cb({ token: getToken() || '' }),
  });

  sock.on('connect', () => { _authFailures = 0; _forceRefresh = false; console.log('[socket] connected', sock.id); });
  sock.on('auth:revoked', (p) => { _forceRefresh = true; console.warn('[socket] bị thu hồi', p && p.reason); });
  sock.on('disconnect', (r) => {
    console.log('[socket] disconnect', r);
    if (r === 'io server disconnect') _recover(sock, _forceRefresh);
  });
  sock.on('connect_error', (e) => {
    console.warn('[socket] error', e && e.message);
    if (/^UNAUTHORIZED/.test((e && e.message) || '')) _recover(sock, true);
  });
  _socket = sock;
  _socketOrigin = origin;
  return sock;
}

export function disconnectSocket() {
  if (_socket) { try { _socket.disconnect(); } catch (_) {} _socket = null; }
  _socketOrigin = null;
  _authFailures = 0;
  _forceRefresh = false;
}

/**
 * useRealtime({ 'tables:changed': fn, 'orders:changed': fn })
 *  - Tự kết nối khi mount (nếu chưa)
 *  - Tự gỡ listener khi unmount
 *  - KHÔNG ngắt socket khi unmount để các screen khác vẫn dùng tiếp
 */
export function useRealtime(handlers) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const sock = connectSocket();
    if (!sock) return;
    const wrapped = {};
    Object.keys(handlers || {}).forEach((ev) => {
      wrapped[ev] = (...args) => {
        const fn = ref.current && ref.current[ev];
        if (typeof fn === 'function') fn(...args);
      };
      sock.on(ev, wrapped[ev]);
    });
    return () => {
      Object.keys(wrapped).forEach((ev) => sock.off(ev, wrapped[ev]));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
