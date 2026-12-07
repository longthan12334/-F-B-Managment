// =============================================================================
//  MODULE loyalty · DOMAIN — Quy tắc tích điểm và đổi điểm
// -----------------------------------------------------------------------------
//  Công thức (cấu hình bằng biến môi trường, xem shared/config):
//    điểm nhận   = floor(tiền thực trả / earnPerAmount × hệ số hạng)
//    tiền giảm   = điểm dùng × pointValue
//    điểm tối đa = min(số dư, floor(tạm tính × maxRedeemPercent% / pointValue))
//
//  Hạng thành viên theo TỔNG ĐIỂM ĐÃ TÍCH (không giảm khi tiêu điểm):
//    member < 500 ≤ silver < 2000 ≤ gold
// =============================================================================
const { AppError } = require('../../../shared/errors');
const { normalizePhone, tryNormalizePhone } = require('../../../shared/phone');

const TIERS = Object.freeze([
  { code: 'gold',   label: 'Vàng',      minLifetime: 2000, multiplier: 1.2 },
  { code: 'silver', label: 'Bạc',       minLifetime: 500,  multiplier: 1.1 },
  { code: 'member', label: 'Thành viên', minLifetime: 0,   multiplier: 1.0 },
]);

function tierFor(lifetimePoints = 0) {
  return TIERS.find((t) => Number(lifetimePoints) >= t.minLifetime) || TIERS[TIERS.length - 1];
}

/** Số điểm nhận được cho một hoá đơn. */
function pointsForAmount(amount, { earnPerAmount, multiplier = 1 }) {
  const a = Number(amount);
  if (!Number.isFinite(a) || a <= 0 || !earnPerAmount) return 0;
  return Math.floor((a / earnPerAmount) * multiplier);
}

/** Số điểm tối đa được dùng cho một hoá đơn có tạm tính `subtotal`. */
function maxRedeemablePoints({ balance, subtotal, pointValue, maxRedeemPercent }) {
  if (!pointValue || pointValue <= 0) return 0;
  const cap = Math.floor((Math.max(0, Number(subtotal) || 0) * maxRedeemPercent) / 100 / pointValue);
  return Math.max(0, Math.min(Number(balance) || 0, cap));
}

/** Kiểm tra yêu cầu đổi điểm; trả về số tiền được giảm. */
function assertRedeemable(points, { balance, subtotal, pointValue, maxRedeemPercent }) {
  const p = Number(points);
  if (!Number.isInteger(p) || p <= 0) {
    throw AppError.validation('Số điểm không hợp lệ', ['redeem_points: số nguyên dương']);
  }
  if (p > balance) {
    throw AppError.conflict(`Khách chỉ còn ${balance} điểm, không đủ ${p} điểm.`);
  }
  const max = maxRedeemablePoints({ balance, subtotal, pointValue, maxRedeemPercent });
  if (p > max) {
    throw AppError.conflict(
      `Hoá đơn này chỉ được dùng tối đa ${max} điểm (${maxRedeemPercent}% tạm tính).`
    );
  }
  return p * pointValue;
}

function toView(member) {
  if (!member) return null;
  const tier = tierFor(member.lifetime_points);
  const next = TIERS.slice().reverse().find((t) => t.minLifetime > Number(member.lifetime_points));
  return {
    ...member,
    total_spent: Math.round(Number(member.total_spent) || 0),
    tier: tier.code,
    tier_label: tier.label,
    earn_multiplier: tier.multiplier,
    next_tier: next ? { code: next.code, label: next.label, points_needed: next.minLifetime - member.lifetime_points } : null,
  };
}

module.exports = {
  TIERS, normalizePhone, tryNormalizePhone, tierFor, pointsForAmount,
  maxRedeemablePoints, assertRedeemable, toView,
};
