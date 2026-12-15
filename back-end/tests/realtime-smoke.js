// Verify realtime end-to-end directly against the backend (no proxy in between)
const { io } = require('socket.io-client');
const API = process.env.TEST_BASE || 'http://127.0.0.1:3000';
const api = async (m, p, o = {}) => {
  const r = await fetch(API + p, { method: m,
    headers: { 'Content-Type': 'application/json',
      ...(o.token ? { Authorization: 'Bearer ' + o.token } : {}),
      ...(o.guestToken ? { 'X-Guest-Token': o.guestToken } : {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, body: await r.json() };
};

(async () => {
  const results = [];
  const ok = (n, c) => { results.push([n, c]); console.log((c ? '  ✓ ' : '  ✗ ') + n); };

  const admin = (await api('POST', '/api/auth/login', { body: { username:'admin', password:'123' } })).body.data;
  const tables = (await api('GET', '/api/tables?with_status=true', { token: admin.token })).body.data;
  const free = tables.find(t => t.state === 'empty' && t.is_active);

  // Staff socket
  const staffEvents = [];
  const staffSock = io(API, { transports:['websocket'], auth:{ token: admin.token } });
  await new Promise((res, rej) => { staffSock.on('connect', res); staffSock.on('connect_error', rej); });
  ok('Nhân viên kết nối WebSocket bằng JWT', staffSock.connected);
  ['order:created','orders:changed','tables:changed','guest:request-pending','invoice:created','stats:changed']
    .forEach(e => staffSock.on(e, p => staffEvents.push([e, p])));

  // Guest session + socket
  const session = (await api('POST', `/api/public/session/${free.qr_slug}`, { body:{ display_name:'Chị Lan' } })).body.data;
  const guestEvents = [];
  const guestSock = io(API, { transports:['websocket'], auth:{ guestToken: session.token } });
  await new Promise((res, rej) => { guestSock.on('connect', res); guestSock.on('connect_error', rej); });
  ok('Khách kết nối WebSocket bằng guest token', guestSock.connected);
  ['guest:request-reviewed','guest:session-closed','invoice:paid','guest:table-order-changed']
    .forEach(e => guestSock.on(e, p => guestEvents.push([e, p])));

  // Reject unauthenticated socket
  const anon = io(API, { transports:['websocket'] });
  const anonErr = await new Promise(res => { anon.on('connect', () => res(null)); anon.on('connect_error', e => res(e.message)); });
  ok('Kết nối WebSocket không token bị từ chối', Boolean(anonErr));
  anon.close();

  // Guest orders
  const menu = (await api('GET', '/api/public/menu', { guestToken: session.token })).body.data;
  const sub = await api('POST', '/api/public/orders', { guestToken: session.token,
    body: { items: [{ menu_item_id: menu.items[0].id, quantity: 2 }] } });
  await new Promise(r => setTimeout(r, 700));
  ok('Nhân viên nhận sự kiện khách gọi món (guest:request-pending)',
      staffEvents.some(([e]) => e === 'guest:request-pending'));
  ok('Nhân viên nhận sự kiện bàn đổi trạng thái (tables:changed)',
      staffEvents.some(([e]) => e === 'tables:changed'));

  // Approve → guest must be notified
  await api('POST', `/api/orders/guest-requests/${sub.body.data.request_id}/review`,
    { token: admin.token, body: { approve: true } });
  await new Promise(r => setTimeout(r, 900));
  const reviewed = guestEvents.find(([e]) => e === 'guest:request-reviewed');
  ok('Khách nhận được kết quả duyệt theo thời gian thực', Boolean(reviewed));
  ok('Sự kiện mang đúng trạng thái "confirmed"', reviewed?.[1]?.status === 'confirmed');

  // Nhân viên thêm món vào đơn của bàn → MỌI khách đang ngồi bàn đó được báo để
  // "Đơn của tôi" tự tải lại (trước đây không có sự kiện nào → khách không thấy món)
  const session2 = (await api('POST', `/api/public/session/${free.qr_slug}`, { body:{ display_name:'Anh Minh' } })).body.data;
  const guest2Events = [];
  const guest2Sock = io(API, { transports:['websocket'], auth:{ guestToken: session2.token } });
  await new Promise((res, rej) => { guest2Sock.on('connect', res); guest2Sock.on('connect_error', rej); });
  guest2Sock.on('guest:table-order-changed', p => guest2Events.push(p));
  const order = (await api('GET', `/api/orders/by-table/${free.id}`, { token: admin.token })).body.data;
  const changedBefore = guestEvents.filter(([e]) => e === 'guest:table-order-changed').length;
  const added = await api('POST', `/api/orders/${order.id}/items`, { token: admin.token,
    body: { items: [{ menu_item_id: (menu.items[1] || menu.items[0]).id, quantity: 1 }] } });
  await new Promise(r => setTimeout(r, 800));
  const changed = guestEvents.filter(([e]) => e === 'guest:table-order-changed').slice(changedBefore);
  ok('Nhân viên thêm món → cả hai khách cùng bàn nhận guest:table-order-changed',
    added.status === 200 && changed.length > 0 && guest2Events.length > 0);
  ok('Tín hiệu đổi đơn không kèm dữ liệu đơn (khách tự tải lại qua API đã lọc)',
    changed.every(([, p]) => Object.keys(p || {}).join() === 'at'));
  guest2Sock.close();

  // Checkout → guest session closed event
  await api('POST', '/api/invoices', { token: admin.token,
    body: { order_id: order.id, cashier_name:'Admin', payment_method:'cash' } });
  await new Promise(r => setTimeout(r, 1200));
  ok('Nhân viên nhận sự kiện hoá đơn mới', staffEvents.some(([e]) => e === 'invoice:created'));
  ok('Dashboard nhận sự kiện cập nhật thống kê', staffEvents.some(([e]) => e === 'stats:changed'));
  ok('Khách được báo phiên đã kết thúc', guestEvents.some(([e]) => e === 'guest:session-closed'));

  staffSock.close(); guestSock.close();

  // ── T12-H10: kết nối realtime phải bị thu hồi như phiên REST ──────────────
  console.log('\nT12-H10 — thu hồi kết nối realtime');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Mở socket không tự nối lại; trả về khi đã nối hoặc bị từ chối. */
  const open = (auth) => new Promise((res) => {
    const s = io(API, { transports: ['websocket'], auth, reconnection: false });
    const ev = [];
    s.onAny((e, p) => ev.push([e, p]));
    s.on('connect', () => res({ s, ev, err: null }));
    s.on('connect_error', (e) => res({ s, ev, err: e.message }));
  });
  const tag = Math.random().toString(36).slice(2, 7);
  const mkUser = async (n) => (await api('POST', '/api/users', { token: admin.token,
    body: { username: `rt${n}${tag}`, password: 'matkhau123', full_name: `Realtime ${n}`, role: 'waiter' } })).body.data;
  const loginAs = async (u) => (await api('POST', '/api/auth/login',
    { body: { username: u.username, password: 'matkhau123' } })).body.data;

  // Khoá tài khoản (R17)
  const u1 = await mkUser('lock');
  const s1 = await loginAs(u1);
  const c1 = await open({ token: s1.token });
  await api('PUT', `/api/users/${u1.id}`, { token: admin.token, body: { is_active: false } });
  await sleep(500);
  ok('H10: khoá tài khoản → socket đang mở nhận auth:revoked rồi bị ngắt',
    !c1.err && !c1.s.connected && c1.ev.some(([e, p]) => e === 'auth:revoked' && p?.reason === 'ACCOUNT_DISABLED'));
  const c1b = await open({ token: s1.token });
  ok('H10: access token còn hạn của tài khoản đã khoá không mở được socket mới', Boolean(c1b.err));
  c1.s.close(); c1b.s.close();

  // Đổi vai trò
  const u2 = await mkUser('role');
  const s2 = await loginAs(u2);
  const c2 = await open({ token: s2.token });
  await api('PUT', `/api/users/${u2.id}`, { token: admin.token, body: { role: 'cashier' } });
  await sleep(500);
  const c2b = await open({ token: s2.token });
  await sleep(300);
  ok('H10: đổi vai trò → socket cũ bị ngắt, nối lại vào phòng của vai trò mới (theo CSDL)',
    !c2.s.connected && c2b.ev.some(([e, p]) => e === 'hello' && p?.user?.role === 'cashier'));
  c2.s.close(); c2b.s.close();

  // Phiên khách đã đóng (R18)
  const free2 = (await api('GET', '/api/tables?with_status=true', { token: admin.token })).body.data
    .find((t) => t.state === 'empty' && t.is_active);
  const gs = (await api('POST', `/api/public/session/${free2.qr_slug}`, { body: { display_name: 'H10' } })).body.data;
  const g1 = await open({ guestToken: gs.token });
  await api('POST', '/api/public/session/close', { guestToken: gs.token });
  await sleep(500);
  const g2 = await open({ guestToken: gs.token });
  ok('H10: phiên khách đóng → socket khách bị ngắt, token cũ không mở được socket mới',
    !g1.err && !g1.s.connected && g1.ev.some(([e]) => e === 'guest:session-closed') && Boolean(g2.err));
  g1.s.close(); g2.s.close();

  // T12-M1: dọn bàn khi khách còn món chờ duyệt → khách nhận "cancelled" TRƯỚC
  // khi phiên đóng và socket bị ngắt (thứ tự quan trọng sau T12-H10)
  const free3 = (await api('GET', '/api/tables?with_status=true', { token: admin.token })).body.data
    .find((t) => t.state === 'empty' && t.is_active);
  const gs3 = (await api('POST', `/api/public/session/${free3.qr_slug}`, { body: { display_name: 'M1' } })).body.data;
  const g3 = await open({ guestToken: gs3.token });
  const menu3 = (await api('GET', '/api/public/menu', { guestToken: gs3.token })).body.data;
  await api('POST', '/api/public/orders', { guestToken: gs3.token,
    body: { items: [{ menu_item_id: menu3.items[0].id, quantity: 1 }] } });
  await api('POST', `/api/orders/clear-table/${free3.id}`, { token: admin.token, body: { reason: 'Khách bỏ về' } });
  await sleep(800);
  const seq3 = g3.ev.map(([e, p]) => (e === 'guest:request-reviewed' ? `reviewed:${p?.status}` : e));
  const iRev = seq3.indexOf('reviewed:cancelled');
  const iClose = seq3.indexOf('guest:session-closed');
  ok('M1: dọn bàn → khách nhận "Đã huỷ" cho món chờ duyệt, rồi mới đóng phiên và ngắt socket',
    iRev >= 0 && iClose > iRev && !g3.s.connected);
  g3.s.close();

  // Token hết hạn khi socket đang mở — cần JWT_SECRET của server để ký token ngắn hạn
  if (process.env.JWT_SECRET) {
    const jwt = require('jsonwebtoken');
    const short = jwt.sign({ id: admin.user.id, username: admin.user.username, role: 'admin',
      full_name: admin.user.full_name, typ: 'access' }, process.env.JWT_SECRET, { expiresIn: 2 });
    const c4 = await open({ token: short });
    await sleep(3200);
    ok('H10: access token hết hạn → server báo auth:expired và tự ngắt socket',
      !c4.err && !c4.s.connected && c4.ev.some(([e]) => e === 'auth:expired'));
    c4.s.close();
  } else {
    console.log('  - bỏ qua kiểm thử token hết hạn (không có JWT_SECRET trong môi trường)');
  }

  for (const u of [u1, u2]) await api('DELETE', `/api/users/${u.id}`, { token: admin.token });

  const failed = results.filter(([, c]) => !c);
  console.log(failed.length ? `\n✗ ${failed.length} lỗi` : `\n✓ Tất cả ${results.length} kiểm thử realtime đạt`);
  process.exit(failed.length ? 1 : 0);
})();
