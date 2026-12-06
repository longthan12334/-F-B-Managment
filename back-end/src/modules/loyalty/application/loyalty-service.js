// =============================================================================
//  MODULE loyalty · APPLICATION — Tích điểm, đổi điểm, quản lý thành viên
// -----------------------------------------------------------------------------
//  Hai điểm chạm với thanh toán, cố tình theo HAI CƠ CHẾ KHÁC NHAU:
//
//   • ĐỔI ĐIỂM (trừ tiền)  → billing gọi `redeemWithin(client, …)` NGAY TRONG
//     transaction lập hoá đơn. Hoá đơn lỗi thì điểm không bị trừ, và ngược lại.
//     Đây là chỗ cần ACID nên dùng lời gọi hàm qua contract.
//
//   • TÍCH ĐIỂM (sau khi trả) → nghe sự kiện INVOICE_ISSUED. Hoá đơn đã chốt,
//     cộng điểm trễ vài mili-giây cũng không sao; billing không cần biết có
//     chương trình tích điểm. Sự kiện phát lại không cộng hai lần nhờ UNIQUE
//     (kind, ref_type, ref_id) trong sổ cái.
// =============================================================================
const db = require('../../../platform/database/pool');
const repo = require('../infrastructure/loyalty-repository');
const domain = require('../domain/member');
const { config } = require('../../../shared/config');
const { AppError } = require('../../../shared/errors');
const EVENTS = require('../../../platform/events/event-names');
const bus = require('../../../platform/events/event-bus');
const log = require('../../../shared/logger').child('loyalty');

const rules = () => ({
  earnPerAmount: config.loyalty.earnPerAmount,
  pointValue: config.loyalty.pointValue,
  maxRedeemPercent: config.loyalty.maxRedeemPercent,
});

function program() {
  return {
    ...rules(),
    tiers: domain.TIERS.map(({ code, label, minLifetime, multiplier }) => ({ code, label, minLifetime, multiplier })),
  };
}

async function listMembers(filters) {
  return (await repo.search(filters)).map(domain.toView);
}

async function getMember(id) {
  const m = await repo.findById(id);
  if (!m) throw AppError.notFound('Thành viên không tồn tại');
  return domain.toView(m);
}

/** Tra cứu theo SĐT; trả null nếu chưa là thành viên. Có `subtotal` thì kèm hạn mức đổi điểm. */
async function lookup(phoneRaw, { subtotal } = {}) {
  const phone = domain.normalizePhone(phoneRaw);
  const m = await repo.findByPhone(phone);
  if (!m) return { phone, member: null, max_redeem_points: 0 };
  const view = domain.toView(m);
  const max = subtotal !== undefined
    ? domain.maxRedeemablePoints({ balance: m.points_balance, subtotal, ...rules() })
    : m.points_balance;
  return { phone, member: view, max_redeem_points: max, point_value: config.loyalty.pointValue };
}

async function register({ phone, full_name }) {
  const p = domain.normalizePhone(phone);
  return domain.toView(await repo.upsert({ phone: p, full_name: full_name?.trim() || null }));
}

async function updateProfile(id, input) {
  const m = await repo.updateProfile(id, input);
  if (!m) throw AppError.notFound('Thành viên không tồn tại');
  return domain.toView(m);
}

async function transactionsOf(id, limit) {
  await getMember(id);
  return repo.transactionsOf(id, limit);
}

/**
 * Xem trước việc đổi điểm (không ghi gì) — billing dùng cho màn xem trước hoá đơn.
 * Không ném lỗi nghiệp vụ mà trả `error` để thu ngân thấy lý do.
 */
async function previewRedeem({ phone: phoneRaw, points, subtotal }) {
  const phone = domain.tryNormalizePhone(phoneRaw);
  if (!phone) return { phone: null, member: null, points: 0, discount: 0, max_points: 0, error: phoneRaw ? 'Số điện thoại không hợp lệ' : null };
  const m = await repo.findByPhone(phone);
  const max = m ? domain.maxRedeemablePoints({ balance: m.points_balance, subtotal, ...rules() }) : 0;
  const wanted = Number(points) || 0;
  let error = null; let discount = 0;
  if (wanted > 0) {
    try {
      if (!m) throw AppError.conflict('Khách chưa là thành viên nên chưa có điểm.');
      discount = domain.assertRedeemable(wanted, { balance: m.points_balance, subtotal, ...rules() });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      error = err.message;
    }
  }
  return {
    phone, member: domain.toView(m), points: error ? 0 : wanted, discount, max_points: max, error,
    point_value: config.loyalty.pointValue,
  };
}

/**
 * Trừ điểm TRONG transaction của bên gọi (billing). Khoá dòng thành viên để hai
 * quầy không cùng tiêu một số dư.
 * @returns {Promise<{discount:number, points:number, member:object}>}
 */
async function redeemWithin(client, { phone: phoneRaw, points, subtotal, refId, refCode, actor }) {
  if (!client) throw new Error('redeemWithin cần chạy trong transaction');
  const phone = domain.normalizePhone(phoneRaw);
  const m = await repo.findByPhone(phone, client, { forUpdate: true });
  if (!m) throw AppError.conflict('Khách chưa là thành viên nên chưa có điểm để đổi.');

  const discount = domain.assertRedeemable(points, { balance: m.points_balance, subtotal, ...rules() });
  const balance = m.points_balance - points;

  const tx = await repo.insertTransaction({
    member_id: m.id, kind: 'redeem', points: -points, balance_after: balance,
    ref_type: 'order', ref_id: refId, ref_code: refCode, amount: discount,
    note: `Đổi ${points} điểm trừ ${discount.toLocaleString('vi-VN')}đ`,
    created_by: actor?.id, created_by_name: actor?.full_name,
  }, client);
  if (!tx) throw AppError.conflict('Đơn này đã được trừ điểm trước đó.');

  const updated = await repo.applyBalance(m.id, { balance }, client);
  return { discount, points, member: domain.toView(updated) };
}

/** Nghe INVOICE_ISSUED: cộng điểm cho hoá đơn có SĐT khách. */
async function earnFromInvoice(p) {
  const phone = domain.tryNormalizePhone(p.customer_phone);
  if (!phone) return null;

  const result = await db.transaction(async (client) => {
    await repo.upsert({ phone, full_name: p.customer_name || null }, client);
    const m = await repo.findByPhone(phone, client, { forUpdate: true });
    const tier = domain.tierFor(m.lifetime_points);
    const points = domain.pointsForAmount(p.final_amount, { earnPerAmount: config.loyalty.earnPerAmount, multiplier: tier.multiplier });
    const balance = m.points_balance + points;

    const tx = await repo.insertTransaction({
      member_id: m.id, kind: 'earn', points, balance_after: balance,
      ref_type: 'invoice', ref_id: p.invoice_id, ref_code: p.invoice_code, amount: p.final_amount,
      note: `Hoá đơn ${p.invoice_code} · bàn ${p.table_code}`,
      created_by: p.cashier_id, created_by_name: p.cashier_name,
    }, client);
    if (!tx) return null; // hoá đơn này đã được cộng điểm

    const newTier = domain.tierFor(m.lifetime_points + points).code;
    const updated = await repo.applyBalance(m.id, {
      balance, lifetimeDelta: points, spentDelta: Number(p.final_amount) || 0, visit: true, tier: newTier,
    }, client);
    return { member: updated, points, tierChanged: newTier !== m.tier };
  });

  if (result) {
    bus.publish(EVENTS.LOYALTY_POINTS_EARNED, {
      member_id: result.member.id, phone, points: result.points,
      balance: result.member.points_balance, tier: result.member.tier, tier_changed: result.tierChanged,
      invoice_id: p.invoice_id, invoice_code: p.invoice_code,
    });
    log.info(`Cộng ${result.points} điểm cho ${phone.slice(0, 3)}****${phone.slice(-3)} (hoá đơn ${p.invoice_code})`);
  }
  return result;
}

/** Điều chỉnh điểm thủ công (admin) — có ghi sổ cái và lý do. */
async function adjust(id, { points, note }, actor) {
  const delta = Number(points);
  if (!Number.isInteger(delta) || delta === 0) {
    throw AppError.validation('Số điểm điều chỉnh không hợp lệ', ['points: số nguyên khác 0 (âm để trừ)']);
  }
  if (!note || String(note).trim().length < 3) {
    throw AppError.validation('Cần ghi lý do điều chỉnh', ['note: tối thiểu 3 ký tự']);
  }
  const updated = await db.transaction(async (client) => {
    const m = await repo.findByIdForUpdate(id, client);
    if (!m) throw AppError.notFound('Thành viên không tồn tại');
    const balance = m.points_balance + delta;
    if (balance < 0) throw AppError.conflict(`Số dư hiện tại ${m.points_balance} điểm, không thể trừ ${-delta}.`);
    await repo.insertTransaction({
      member_id: id, kind: 'adjust', points: delta, balance_after: balance, ref_type: 'manual',
      note: String(note).trim(), created_by: actor?.id, created_by_name: actor?.full_name,
    }, client);
    const lifetimeDelta = delta > 0 ? delta : 0;
    return repo.applyBalance(id, {
      balance, lifetimeDelta, tier: domain.tierFor(m.lifetime_points + lifetimeDelta).code,
    }, client);
  });
  return domain.toView(updated);
}

async function stats() {
  return repo.stats();
}

module.exports = {
  program, listMembers, getMember, lookup, register, updateProfile, transactionsOf,
  previewRedeem, redeemWithin, earnFromInvoice, adjust, stats,
};
