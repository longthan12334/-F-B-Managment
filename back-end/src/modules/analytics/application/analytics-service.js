// =============================================================================
//  MODULE analytics · APPLICATION — Báo cáo & dashboard
// =============================================================================
const db = require('../../../platform/database/pool');
const repo = require('../infrastructure/analytics-repository');
const billing = require('../../billing/contract');
const { AppError } = require('../../../shared/errors');
const { toAmount } = require('../../../shared/money');
const { config } = require('../../../shared/config');
const log = require('../../../shared/logger').child('analytics');

/** Khoảng mặc định: từ 00:00 tới 23:59:59 hôm nay theo giờ Việt Nam. */
function defaultRange(from, to) {
  const now = new Date();
  const start = from ? new Date(from) : new Date(now.setHours(0, 0, 0, 0));
  const end = to ? new Date(to) : new Date(new Date().setHours(23, 59, 59, 999));
  return { from: start.toISOString(), to: end.toISOString() };
}

async function overview({ from, to } = {}) {
  const range = defaultRange(from, to);

  const [summary, byHour, byMethod, topItems] = await Promise.all([
    repo.revenueBetween(range.from, range.to),
    repo.hourlyForDay(range.from),
    repo.paymentBreakdown(range.from, range.to),
    repo.topItems(range.from, range.to, 5),
  ]);

  const invoiceCount = Number(summary.invoice_count || 0);
  const netRevenue = toAmount(summary.net_revenue);

  return {
    summary: {
      invoice_count: invoiceCount,
      total_revenue: netRevenue,
      gross_amount: toAmount(summary.gross_amount),
      discount_total: toAmount(summary.discount_total),
      vat_total: toAmount(summary.vat_total),
      avg_invoice: invoiceCount ? Math.round(netRevenue / invoiceCount) : 0,
    },
    byHour: byHour.map((r) => ({ hour: Number(r.hour), count: Number(r.count), revenue: toAmount(r.revenue) })),
    byPaymentMethod: byMethod.map((r) => ({
      payment_method: r.payment_method,
      payment_label: billing.PAYMENT_LABELS[r.payment_method] || r.payment_method,
      revenue: toAmount(r.revenue),
    })),
    topItems: topItems.map((r) => ({
      name: r.name, qty: Number(r.qty), revenue: toAmount(r.revenue), price: toAmount(r.price),
    })),
    meta: { ...range, timezone: config.business.timezone },
  };
}

async function daily({ days = 14 } = {}) {
  const n = Math.min(Math.max(parseInt(days, 10) || 14, 1), 90);
  const rows = await repo.dailySeries(n);
  return rows.map((r) => ({
    day: r.day,
    invoice_count: Number(r.invoice_count),
    revenue: toAmount(r.revenue),
  }));
}

const REBUILD_PAGE = 200;
const EVENT_RETRY_MAX = 600;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Dựng lại hình chiếu từ nguồn sự thật (bảng invoices của billing).
 * Dùng khi: triển khai lần đầu trên CSDL đã có dữ liệu, hoặc nghi ngờ hình
 * chiếu bị lệch. Đọc hoá đơn qua CONTRACT của billing (từng trang tới hết),
 * không đọc bảng `invoices` trực tiếp — giữ nguyên ranh giới module.
 *
 * `since` (tuỳ chọn): chỉ dựng lại từ 00:00 của ngày chứa mốc đó; bỏ trống =
 * toàn bộ lịch sử. Phần trước ngày đó giữ nguyên.
 *
 * T12-H9 — trước đây hàm này TRUNCATE hai bảng ngoài transaction rồi nạp tối
 * đa 2000 hoá đơn: dashboard rỗng trong lúc chạy, thiếu hoá đơn cũ, hai lượt
 * chạy cùng lúc cộng đôi, `since` ở tương lai xoá sạch báo cáo. Nay:
 *   • xoá + nạp lại trong MỘT transaction → người xem thấy số cũ tới khi
 *     commit, lỗi giữa chừng thì rollback, báo cáo không đổi;
 *   • đọc hết mọi trang hoá đơn, không trần;
 *   • khoá advisory: lượt rebuild thứ hai nhận 409; sự kiện hoá đơn đến giữa
 *     chừng chờ rebuild xong rồi mới cộng, và bỏ qua hoá đơn rebuild đã cộng.
 */
async function rebuild({ since } = {}) {
  const started = Date.now();
  const sinceIso = since ? new Date(since).toISOString() : null;

  const result = await db.transaction(async (client) => {
    if (!(await repo.lockForRebuild(client))) {
      throw AppError.conflict('Đang có một lượt dựng lại báo cáo khác, vui lòng thử lại sau.');
    }
    const win = await repo.rebuildWindow(sinceIso, client);
    await repo.clearFrom(win.from_day, client);
    await repo.createStaging(client);

    const filters = { to: win.up_to, ...(win.from_ts ? { from: win.from_ts } : {}) };
    let count = 0;
    for (let offset = 0; ; offset += REBUILD_PAGE) {
      const { items } = await billing.listInvoicesPage(filters, { limit: REBUILD_PAGE, offset });
      count += await repo.stage(items, client);
      if (items.length < REBUILD_PAGE) break;
    }
    await repo.applyStaged(client);
    return { invoices: count, from: win.from_day };
  });

  const durationMs = Date.now() - started;
  log.info(`Đã dựng lại hình chiếu báo cáo từ ${result.invoices} hoá đơn`
    + ` (${result.from ? `từ ngày ${result.from}` : 'toàn bộ lịch sử'}, ${durationMs}ms)`);
  return { ...result, durationMs };
}

/**
 * Xử lý sự kiện hoá đơn mới — cộng dồn vào hình chiếu, đúng MỘT lần cho mỗi
 * hoá đơn (T12-H9): ghi id vào analytics_applied_invoices cùng transaction với
 * phần cộng; id đã có (rebuild vừa cộng, hoặc sự kiện lặp) thì bỏ qua.
 */
async function onInvoiceIssued(payload) {
  // Payload sự kiện cố ý không mang toàn bộ dòng món (giữ gói tin nhỏ);
  // lấy chi tiết qua contract của billing, lỗi thì dùng số trong payload.
  const invoice = await billing.getInvoice(payload.invoice_id).catch(() => null);
  const src = invoice || payload;
  const createdAt = src.created_at || new Date().toISOString();

  // Đang rebuild → chờ rồi thử lại (tối đa ~10 phút); rebuild commit xong thì
  // hoá đơn nào nó đã cộng sẽ bị markApplied bỏ qua.
  for (let attempt = 0; attempt < EVENT_RETRY_MAX; attempt++) {
    const done = await db.transaction(async (client) => {
      if (!(await repo.tryLockForEvent(client))) return false;
      if (!(await repo.markApplied(payload.invoice_id, createdAt, client))) return true;
      await repo.applyInvoice({
        created_at: createdAt,
        total_amount: src.total_amount || 0,
        discount: src.discount || 0,
        vat_amount: src.vat_amount || 0,
        final_amount: src.final_amount || 0,
        payment_method: src.payment_method || 'cash',
      }, client);
      if (invoice?.items?.length) await repo.applyItems(createdAt, invoice.items, client);
      return true;
    });
    if (done) return;
    await sleep(Math.min(1000, 50 * 2 ** attempt));
  }
  log.error(`Không cộng được hoá đơn ${payload.invoice_id} vào báo cáo: chờ rebuild quá lâu — chạy lại rebuild để bù.`);
}

module.exports = { overview, daily, rebuild, onInvoiceIssued, defaultRange };
