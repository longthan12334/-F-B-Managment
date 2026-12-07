// =============================================================================
//  PLATFORM — Lớp thời gian thực (Socket.IO)
// -----------------------------------------------------------------------------
//  Đây là hạ tầng, KHÔNG phải module nghiệp vụ: nó không biết "đơn hàng" hay
//  "hoá đơn" là gì, chỉ biết phát gói tin tới đúng phòng (room).
//
//  Phân vùng phòng:
//    staff            — mọi nhân viên đã đăng nhập (đơn hàng, bàn, hoá đơn)
//    role:<role>      — riêng theo vai trò (admin / cashier / waiter)
//    guest:<sid>      — RIÊNG cho một phiên khách quét QR; khách chỉ nhận
//                       thông tin đơn của chính bàn mình, không thấy doanh thu
//                       hay đơn của bàn khác.
//
//    user:<id>        — mọi kết nối của một nhân viên (để thu hồi riêng người đó)
//
//  Khách KHÔNG có JWT nhân viên: họ xác thực bằng guest token (chữ ký HMAC do
//  module guest-access phát hành). Hàm xác thực được tiêm vào từ ngoài để
//  platform không phụ thuộc ngược vào module nghiệp vụ.
//
//  Kết nối realtime là "phiên đăng nhập thứ hai" (T12-H10): bắt tay có tra
//  CSDL, socket tự ngắt khi token/phiên khách hết hạn, và bị ngắt ngay khi
//  tài khoản bị khoá, đổi vai trò hay phiên khách đóng.
// =============================================================================
const { Server } = require('socket.io');
const { config } = require('../../shared/config');
const log = require('../../shared/logger').child('realtime');

let io = null;
/** @type {{verifyStaffToken?:Function, verifyGuestToken?:Function}} */
let verifiers = {};

/**
 * Cùng quy tắc với HTTP (xem platform/http/security.js): danh sách trắng,
 * cộng thêm request cùng nguồn — để ứng dụng chạy được cả khi truy cập bằng
 * IP hay tên máy khác với tên đã khai báo.
 */
function isOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;                        // app native, server-to-server

  const list = config.http.allowedOrigins;
  if (list.includes(origin)) return true;

  // Cùng nguồn với chính máy chủ đang phục vụ → luôn cho phép
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (host) {
    try {
      if (new URL(origin).host.toLowerCase() === String(host).toLowerCase()) return true;
    } catch { /* origin không phải URL hợp lệ */ }
  }

  if (list.length === 0) return !config.isProd;    // chưa cấu hình: chỉ chấp nhận ngoài production
  return false;
}

/**
 * @param {import('http').Server} httpServer
 * @param {{verifyStaffToken:Function, verifyGuestToken:Function}} tokenVerifiers
 */
function init(httpServer, tokenVerifiers = {}) {
  if (io) return io;
  verifiers = tokenVerifiers;

  io = new Server(httpServer, {
    // `origin: true` phản chiếu lại Origin của request; chính sách thật nằm ở
    // `allowRequest` bên dưới — nơi duy nhất nhìn thấy đầy đủ request.
    cors: { origin: true, credentials: true },
    allowRequest: (req, cb) => {
      if (isOriginAllowed(req)) return cb(null, true);
      log.warn(`Từ chối kết nối WebSocket từ origin: ${req.headers.origin}`);
      return cb('CORS_FORBIDDEN', false);
    },
    transports: ['websocket', 'polling'],
    path: '/socket.io',
    pingTimeout: 25000,
  });

  // Hàm xác thực có thể bất đồng bộ (tra CSDL): tài khoản bị khoá, phiên khách
  // đã đóng thì bị từ chối ngay cả khi chữ ký token còn hợp lệ (T12-H10).
  io.use(async (socket, next) => {
    const auth = socket.handshake.auth || {};
    const q = socket.handshake.query || {};

    // 1) Khách quét QR
    const guestToken = auth.guestToken || q.guestToken;
    if (guestToken) {
      try {
        const session = await verifiers.verifyGuestToken?.(guestToken);
        if (!session) return next(new Error('UNAUTHORIZED: guest token không hợp lệ'));
        socket.data.kind = 'guest';
        socket.data.guestSessionId = session.sid;
        socket.data.tableCode = session.table_code;
        socket.data.expiresAt = session.expires_at ? new Date(session.expires_at).getTime() : null;
        return next();
      } catch (err) {
        return next(new Error(`UNAUTHORIZED: ${err.message}`));
      }
    }

    // 2) Nhân viên
    const token = auth.token || q.token;
    if (!token) return next(new Error('UNAUTHORIZED: thiếu token'));
    try {
      const user = await verifiers.verifyStaffToken?.(token);
      if (!user || !user.role) return next(new Error('UNAUTHORIZED: token không hợp lệ'));
      socket.data.kind = 'staff';
      socket.data.user = user;
      socket.data.expiresAt = user.exp ? user.exp * 1000 : null;
      return next();
    } catch (err) {
      return next(new Error(`UNAUTHORIZED: ${err.message}`));
    }
  });

  io.on('connection', (socket) => {
    if (socket.data.kind === 'guest') {
      socket.join(`guest:${socket.data.guestSessionId}`);
      socket.emit('hello', { kind: 'guest', table_code: socket.data.tableCode, at: new Date().toISOString() });
    } else {
      const u = socket.data.user;
      socket.join('staff');
      socket.join(`role:${u.role}`);
      socket.join(`user:${u.id}`);   // để thu hồi riêng một người (disconnectUser)
      socket.emit('hello', { kind: 'staff', user: { id: u.id, role: u.role }, at: new Date().toISOString() });
    }
    expireAt(socket, socket.data.expiresAt);

    socket.on('ping:rt', () => socket.emit('pong:rt', { at: Date.now() }));

    if (!config.isProd) {
      log.debug(`kết nối ${socket.id} (${socket.data.kind})`);
      socket.on('disconnect', (reason) => log.debug(`ngắt ${socket.id}: ${reason}`));
    }
  });

  log.info('Socket.IO đã khởi động trên /socket.io');
  return io;
}

const stamp = (payload) => ({ ...(payload || {}), at: new Date().toISOString() });

/**
 * Socket không được sống lâu hơn thứ đã cho phép nó kết nối (T12-H10): access
 * token của nhân viên (`exp`), hạn của phiên khách. Tới hạn → báo `auth:expired`
 * rồi ngắt; client lấy token mới (refresh) và tự nối lại.
 */
function expireAt(socket, epochMs) {
  if (!epochMs) return;
  const delay = Math.min(Math.max(0, epochMs - Date.now()), 2 ** 31 - 1);
  const timer = setTimeout(() => {
    socket.emit('auth:expired', stamp({ reason: 'TOKEN_EXPIRED' }));
    socket.disconnect(true);
  }, delay);
  socket.on('disconnect', () => clearTimeout(timer));
}

/**
 * Ngắt mọi kết nối của một nhân viên — gọi khi khoá/xoá tài khoản hay đổi vai
 * trò. Gửi `auth:revoked` trước để client biết lý do. Tài khoản bị khoá không
 * nối lại được vì lúc bắt tay có tra CSDL.
 */
function disconnectUser(userId, reason = 'REVOKED') {
  if (!io || userId === undefined || userId === null) return;
  const room = `user:${userId}`;
  io.to(room).emit('auth:revoked', stamp({ reason }));
  io.in(room).disconnectSockets(true);
}

/** Ngắt kết nối của một phiên khách — gọi sau khi phiên đóng (thanh toán, dọn bàn, khách tự đóng). */
function disconnectGuest(sessionId) {
  if (!io || !sessionId) return;
  io.in(`guest:${sessionId}`).disconnectSockets(true);
}

/** Phát tới toàn bộ nhân viên đã đăng nhập. */
function toStaff(event, payload) {
  io?.to('staff').emit(event, stamp(payload));
}

/** Phát tới một vai trò cụ thể. */
function toRole(role, event, payload) {
  io?.to(`role:${role}`).emit(event, stamp(payload));
}

/** Phát riêng cho một phiên khách quét QR. */
function toGuest(sessionId, event, payload) {
  if (!sessionId) return;
  io?.to(`guest:${sessionId}`).emit(event, stamp(payload));
}

function stats() {
  if (!io) return { connected: 0 };
  return {
    connected: io.engine?.clientsCount ?? 0,
    rooms: io.sockets.adapter.rooms.size,
  };
}

async function close() {
  if (!io) return;
  await new Promise((resolve) => io.close(resolve));
  io = null;
}

module.exports = {
  init, toStaff, toRole, toGuest, disconnectUser, disconnectGuest, stats, close, getIO: () => io,
};
