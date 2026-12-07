#!/usr/bin/env node
// =============================================================================
//  Kiểm thử tải — không cần thư viện ngoài (chỉ fetch của Node ≥ 18 và
//  socket.io-client đã có trong devDependencies).
//
//  Chạy:
//    LOAD_BASE=http://127.0.0.1:3000 npm run test:load
//  Biến môi trường:
//    LOAD_BASE         Địa chỉ backend (mặc định http://127.0.0.1:3000)
//    LOAD_DURATION     Số giây cho mỗi kịch bản đọc (mặc định 15)
//    LOAD_CONCURRENCY  Số "người dùng" đồng thời cho kịch bản đọc (mặc định 50)
//    LOAD_FLOWS        Số vòng gọi món → bếp → thanh toán đồng thời (mặc định = số bàn trống, tối đa 10)
//    LOAD_FLOW_ROUNDS  Mỗi vòng lặp bao nhiêu lần (mặc định 5)
//    LOAD_SOCKETS      Số kết nối WebSocket giữ đồng thời (mặc định 200)
//    LOAD_P95_MS       Ngưỡng p95 cho kịch bản đọc (mặc định 300ms)
//    LOAD_USER / LOAD_PASSWORD  Tài khoản (mặc định admin / 123 — CHỈ dùng
//                      với CSDL thử; KHÔNG chạy kịch bản ghi vào CSDL thật)
//    LOAD_READ_ONLY=1  Chỉ đọc (dùng với hệ thống THẬT, VD deploy/verify-vps.sh):
//                      không tạo đơn/đặt bàn, chỉ dùng tài khoản LOAD_USER (có
//                      thể để trống → chỉ đo API công khai), bỏ qua API mà vai
//                      trò đó không được xem.
//    LOAD_ALLOW_429=1  Coi 429 (bị giới hạn tần suất) là bình thường — đúng khi
//                      đo hệ thống thật đang bật rate limit.
//
//  LƯU Ý: giới hạn tần suất (rate limit) của server sẽ trả 429 nếu để mặc định.
//  Khi đo năng lực thật, chạy server với RL_API_MAX / RL_PUBLIC_MAX
//  cao (xem docs/LOAD_TESTING.md). Kết quả ghi ra tests/load/last-result.json.
// =============================================================================
const fs = require('fs');
const path = require('path');

const BASE = (process.env.LOAD_BASE || 'http://127.0.0.1:3000').replace(/\/$/, '');
const DURATION = Number(process.env.LOAD_DURATION || 15) * 1000;
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY || 50);
const ROUNDS = Number(process.env.LOAD_FLOW_ROUNDS || 5);
const SOCKETS = Number(process.env.LOAD_SOCKETS || 200);
const P95_LIMIT = Number(process.env.LOAD_P95_MS || 300);
const USER = process.env.LOAD_USER || 'admin';
const PASSWORD = process.env.LOAD_PASSWORD || '123';
const READ_ONLY = process.env.LOAD_READ_ONLY === '1';
const ALLOW_429 = process.env.LOAD_ALLOW_429 === '1';

// ─── Đo đạc ─────────────────────────────────────────────────────────────────
class Stats {
  constructor(name) { this.name = name; this.lat = []; this.codes = {}; this.errors = 0; this.start = 0; this.end = 0; this.samples = []; }
  add(ms, status, detail) {
    this.lat.push(ms);
    this.codes[status] = (this.codes[status] || 0) + 1;
    if (!(status >= 200 && status < 400) && !(ALLOW_429 && status === 429)) {
      this.errors += 1;
      if (detail && this.samples.length < 5) this.samples.push(`${status} ${detail}`);
    }
  }
  pct(p) {
    if (!this.lat.length) return 0;
    const s = [...this.lat].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
  }
  summary() {
    const secs = Math.max(0.001, (this.end - this.start) / 1000);
    return {
      scenario: this.name,
      requests: this.lat.length,
      rps: +(this.lat.length / secs).toFixed(1),
      p50_ms: +this.pct(50).toFixed(1),
      p95_ms: +this.pct(95).toFixed(1),
      p99_ms: +this.pct(99).toFixed(1),
      max_ms: +Math.max(0, ...this.lat).toFixed(1),
      error_rate: +(this.errors / Math.max(1, this.lat.length)).toFixed(4),
      status_codes: this.codes,
      ...(this.samples.length ? { error_samples: this.samples } : {}),
    };
  }
}

async function call(stats, method, url, { token, body } = {}) {
  const t0 = performance.now();
  let status = 0; let json = null;
  try {
    const r = await fetch(BASE + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    status = r.status;
    json = await r.json().catch(() => null);
  } catch { status = 0; }
  stats?.add(performance.now() - t0, status, `${method} ${url.split('?')[0]}: ${json?.message || ''}`);
  return { status, json };
}

async function login(username, password) {
  const r = await call(null, 'POST', '/api/auth/login', { body: { username, password } });
  if (r.status !== 200) throw new Error(`Đăng nhập ${username} thất bại (HTTP ${r.status}) — đúng LOAD_BASE và tài khoản thử chưa?`);
  return r.json.data.token;
}

/** Kịch bản đọc: CONCURRENCY vòng lặp gọi liên tục trong DURATION. */
async function readScenario(name, fn) {
  const st = new Stats(name);
  st.start = performance.now();
  const until = st.start + DURATION;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (performance.now() < until) await fn(st);
  }));
  st.end = performance.now();
  return st;
}

// ─── Kịch bản ghi: gọi món → bếp nấu → ra món → thanh toán ─────────────────
async function orderFlows(tokens) {
  const st = new Stats('flow: order → kitchen → checkout (mỗi bước)');
  const flowSt = new Stats('flow: trọn vòng một bàn');
  const tables = (await call(null, 'GET', '/api/tables?with_status=true', { token: tokens.admin })).json?.data || [];
  const free = tables.filter((t) => t.state === 'empty' && t.is_active);
  const menu = ((await call(null, 'GET', '/api/menu?is_active=true', { token: tokens.admin })).json?.data || [])
    .filter((m) => m.is_active !== false);
  const flows = Math.min(Number(process.env.LOAD_FLOWS || 10), free.length);
  if (!flows || menu.length < 2) {
    console.log('  (bỏ qua kịch bản ghi: không có bàn trống hoặc thực đơn quá ít)');
    return [];
  }
  st.start = flowSt.start = performance.now();
  await Promise.all(free.slice(0, flows).map(async (table, idx) => {
    for (let round = 0; round < ROUNDS; round++) {
      const t0 = performance.now();
      const a = menu[(idx + round) % menu.length]; const b = menu[(idx + round + 1) % menu.length];
      const o = await call(st, 'POST', '/api/orders', {
        token: tokens.waiter, body: { table_id: table.id, items: [{ menu_item_id: a.id, quantity: 2 }, { menu_item_id: b.id, quantity: 1 }] },
      });
      const order = o.json?.data;
      if (!order?.id) { flowSt.add(performance.now() - t0, o.status || 0); continue; }
      await call(st, 'POST', `/api/kitchen/orders/${order.id}/bulk`, { token: tokens.kitchen, body: { action: 'start' } });
      await call(st, 'GET', '/api/kitchen/board', { token: tokens.kitchen });
      await call(st, 'POST', `/api/kitchen/orders/${order.id}/bulk`, { token: tokens.kitchen, body: { action: 'done' } });
      const pv = await call(st, 'POST', '/api/invoices/preview', { token: tokens.cashier, body: { order_id: order.id } });
      const amount = pv.json?.data?.final_amount;
      const inv = await call(st, 'POST', '/api/invoices', {
        token: tokens.cashier, body: { order_id: order.id, payment_method: 'cash', discount: 0, paid_amount: amount },
      });
      flowSt.add(performance.now() - t0, inv.status, inv.json?.message);
    }
  }));
  st.end = flowSt.end = performance.now();
  return [st, flowSt];
}

// ─── WebSocket: giữ SOCKETS kết nối + đo độ trễ phát sự kiện ────────────────
async function socketScenario(token) {
  let io;
  try { ({ io } = require('socket.io-client')); } catch { console.log('  (bỏ qua: thiếu socket.io-client)'); return null; }
  const socks = [];
  const t0 = performance.now();
  await Promise.all(Array.from({ length: SOCKETS }, () => new Promise((resolve) => {
    const s = io(BASE, { transports: ['websocket'], auth: { token }, reconnection: false, forceNew: true });
    const done = () => { socks.push(s); resolve(); };
    s.on('connect', done);
    s.on('connect_error', done);
    setTimeout(done, 10000);
  })));
  const connected = socks.filter((s) => s.connected).length;
  const connectMs = performance.now() - t0;

  // Một thay đổi (tạo đặt bàn qua điện thoại) → đo thời gian tới khi MỌI socket nhận sự kiện
  const received = [];
  const tEmit = performance.now();
  const waitAll = Promise.all(socks.filter((s) => s.connected).map((s) => new Promise((resolve) => {
    const timer = setTimeout(resolve, 5000);
    s.once('reservations:changed', () => { received.push(performance.now() - tEmit); clearTimeout(timer); resolve(); });
  })));
  const day = new Date(Date.now() + 7 * 3600e3 + 2 * 86400e3).toISOString().slice(0, 10);
  const create = await call(null, 'POST', '/api/reservations', {
    token, body: { customer_name: 'Load test', phone: '0900000000', party_size: 2, reserved_at: new Date(`${day}T20:00:00+07:00`).toISOString(), source: 'phone' },
  });
  await waitAll;
  if (create.json?.data?.id) {
    await call(null, 'POST', `/api/reservations/${create.json.data.id}/status`, { token, body: { status: 'cancelled', reason: 'Dọn dữ liệu kiểm thử tải' } });
  }
  socks.forEach((s) => s.close());
  const sorted = received.sort((a, b) => a - b);
  return {
    scenario: 'websocket fan-out',
    sockets_requested: SOCKETS,
    sockets_connected: connected,
    connect_all_ms: +connectMs.toFixed(0),
    event_delivered: received.length,
    fanout_p50_ms: +(sorted[Math.floor(sorted.length * 0.5)] || 0).toFixed(1),
    fanout_p95_ms: +(sorted[Math.floor(sorted.length * 0.95)] || 0).toFixed(1),
    fanout_max_ms: +(sorted[sorted.length - 1] || 0).toFixed(1),
  };
}

// ─── Chạy ───────────────────────────────────────────────────────────────────
(async () => {
  console.log(`Kiểm thử tải ${BASE} · ${CONCURRENCY} người dùng đồng thời · ${DURATION / 1000}s mỗi kịch bản đọc\n`);
  let tokens;
  if (READ_ONLY) {
    // Hệ thống thật: chỉ một tài khoản (nếu có), dùng cho mọi kịch bản đọc
    const t = process.env.LOAD_USER && PASSWORD ? await login(USER, PASSWORD) : null;
    tokens = { admin: t, waiter: t, kitchen: t, cashier: t };
    console.log(t ? `Chế độ CHỈ ĐỌC · tài khoản ${USER}` : 'Chế độ CHỈ ĐỌC · không đăng nhập (chỉ API công khai)');
  } else {
    tokens = {
      admin: await login(USER, PASSWORD),
      waiter: await login(process.env.LOAD_WAITER || 'waiter', PASSWORD),
      kitchen: await login(process.env.LOAD_KITCHEN || 'kitchen', PASSWORD),
      cashier: await login(process.env.LOAD_CASHIER || 'cashier', PASSWORD),
    };
  }
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

  const results = [];
  const read = [
    ['GET /api/health/live', (st) => call(st, 'GET', '/api/health/live')],
    ['GET /api/tables (sơ đồ bàn)', (st) => call(st, 'GET', '/api/tables?with_status=true', { token: tokens.cashier })],
    ['GET /api/menu', (st) => call(st, 'GET', '/api/menu?is_active=true', { token: tokens.waiter })],
    ['GET /api/kitchen/board', (st) => call(st, 'GET', '/api/kitchen/board', { token: tokens.kitchen })],
    ['GET /api/reservations/public/availability', (st) => call(st, 'GET', `/api/reservations/public/availability?date=${today}&party_size=4`)],
  ];
  for (const [name, fn] of read) {
    if (READ_ONLY) {
      // Thử một lần: API cần đăng nhập/quyền mà tài khoản không có thì bỏ qua
      const probe = new Stats('probe'); await fn(probe);
      if (probe.codes[401] || probe.codes[403]) { console.log(`▷ ${name} — bỏ qua (không có quyền)`); continue; }
    }
    process.stdout.write(`▶ ${name} … `);
    const s = (await readScenario(name, fn)).summary();
    results.push(s);
    console.log(`${s.rps} req/s · p95 ${s.p95_ms}ms · lỗi ${(s.error_rate * 100).toFixed(2)}%`);
  }

  if (!READ_ONLY) {
    process.stdout.write('▶ Luồng ghi (gọi món → bếp → thanh toán) … ');
    const flow = (await orderFlows(tokens)).map((s) => s.summary());
    results.push(...flow);
    if (flow.length) console.log(`${flow[1].requests} lượt thanh toán · mỗi lượt p95 ${flow[1].p95_ms}ms · lỗi ${(flow[1].error_rate * 100).toFixed(2)}%`);

    process.stdout.write(`▶ WebSocket ${SOCKETS} kết nối … `);
    const ws = await socketScenario(tokens.admin);
    if (ws) { results.push(ws); console.log(`${ws.sockets_connected}/${SOCKETS} kết nối · phát sự kiện p95 ${ws.fanout_p95_ms}ms`); }
  }

  console.log('\n' + JSON.stringify(results, null, 2));
  const out = path.join(__dirname, 'last-result.json');
  fs.writeFileSync(out, JSON.stringify({ base: BASE, at: new Date().toISOString(), concurrency: CONCURRENCY, duration_s: DURATION / 1000, results }, null, 2));
  console.log(`\nĐã ghi ${path.relative(process.cwd(), out)}`);

  // Ngưỡng đạt/không đạt (dùng được trong CI)
  const failed = results.filter((r) => r.p95_ms !== undefined && r.scenario.startsWith('GET')
    && (r.p95_ms > P95_LIMIT || r.error_rate > 0.01));
  const rateLimited = results.some((r) => r.status_codes && r.status_codes[429]);
  if (rateLimited && !ALLOW_429) console.log('⚠ Có phản hồi 429: server đang bật giới hạn tần suất — tăng RL_API_MAX / RL_PUBLIC_MAX khi đo năng lực.');
  if (failed.length) {
    console.log(`✗ ${failed.length} kịch bản vượt ngưỡng (p95 > ${P95_LIMIT}ms hoặc lỗi > 1%): ${failed.map((f) => f.scenario).join(', ')}`);
    process.exit(1);
  }
  console.log(`✓ Mọi kịch bản đọc đạt ngưỡng p95 ≤ ${P95_LIMIT}ms, lỗi ≤ 1%`);
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(2); });
