// =============================================================================
//  MODULE inventory · DOMAIN — Tính toán tồn kho (thuần tuý)
// =============================================================================
const { AppError } = require('../../../shared/errors');

/** Làm tròn 3 chữ số thập phân — tránh 0.1 + 0.2 = 0.30000000000000004 trong sổ kho. */
const q3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

const LEVEL = Object.freeze({ OK: 'ok', LOW: 'low', OUT: 'out' });

function stockLevel(ingredient) {
  const qty = Number(ingredient.quantity);
  if (qty <= 0) return LEVEL.OUT;
  if (qty <= Number(ingredient.min_quantity)) return LEVEL.LOW;
  return LEVEL.OK;
}

function assertValidIngredient({ name, unit, min_quantity, cost_per_unit }, { partial = false } = {}) {
  const errs = [];
  if (!partial || name !== undefined) {
    if (!name || String(name).trim().length < 2) errs.push('name: tối thiểu 2 ký tự');
  }
  if (!partial || unit !== undefined) {
    if (!unit || String(unit).trim().length < 1 || String(unit).length > 16) errs.push('unit: 1–16 ký tự (kg, g, l, quả…)');
  }
  if (min_quantity !== undefined && (!Number.isFinite(Number(min_quantity)) || Number(min_quantity) < 0)) errs.push('min_quantity: số ≥ 0');
  if (cost_per_unit !== undefined && (!Number.isFinite(Number(cost_per_unit)) || Number(cost_per_unit) < 0)) errs.push('cost_per_unit: số ≥ 0');
  if (errs.length) throw AppError.validation('Dữ liệu nguyên liệu không hợp lệ', errs);
}

function assertPositive(qty, field = 'quantity') {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) throw AppError.validation('Số lượng không hợp lệ', [`${field}: số dương`]);
  return q3(n);
}

function assertRecipeLines(lines) {
  if (!Array.isArray(lines)) throw AppError.validation('Định mức không hợp lệ', ['lines: phải là mảng']);
  const seen = new Set(); const errs = [];
  lines.forEach((l, i) => {
    if (!l?.ingredient_id) errs.push(`lines[${i}].ingredient_id: bắt buộc`);
    if (!(Number(l?.quantity) > 0)) errs.push(`lines[${i}].quantity: số dương`);
    if (seen.has(l?.ingredient_id)) errs.push(`lines[${i}]: nguyên liệu bị lặp`);
    seen.add(l?.ingredient_id);
  });
  if (lines.length > 30) errs.push('lines: tối đa 30 nguyên liệu mỗi món');
  if (errs.length) throw AppError.validation('Định mức không hợp lệ', errs);
  return lines.map((l) => ({ ingredient_id: l.ingredient_id, quantity: q3(l.quantity) }));
}

/**
 * Nguyên liệu cần trừ cho một hoá đơn.
 * @param {Array} soldItems  [{menu_item_id, quantity}]  (món đã bán)
 * @param {Array} recipes    [{menu_item_id, ingredient_id, quantity}]
 * @returns {Map<string, number>} ingredient_id → tổng lượng tiêu hao
 */
function consumptionFor(soldItems, recipes) {
  const byMenu = new Map();
  for (const r of recipes) {
    if (!byMenu.has(r.menu_item_id)) byMenu.set(r.menu_item_id, []);
    byMenu.get(r.menu_item_id).push(r);
  }
  const out = new Map();
  for (const item of soldItems) {
    for (const r of byMenu.get(item.menu_item_id) || []) {
      out.set(r.ingredient_id, q3((out.get(r.ingredient_id) || 0) + Number(r.quantity) * Number(item.quantity)));
    }
  }
  return out;
}

/**
 * Mỗi món còn làm được bao nhiêu phần với tồn kho hiện tại.
 * Món chưa khai báo định mức → null (không theo dõi).
 */
function portionsAvailable(recipeLines, stockById) {
  if (!recipeLines?.length) return null;
  let min = Infinity;
  for (const r of recipeLines) {
    const stock = Number(stockById.get(r.ingredient_id) ?? 0);
    min = Math.min(min, Math.floor(Math.max(0, stock) / Number(r.quantity)));
  }
  return Number.isFinite(min) ? min : 0;
}

function toView(ing) {
  if (!ing) return null;
  return {
    ...ing,
    quantity: q3(ing.quantity),
    min_quantity: q3(ing.min_quantity),
    cost_per_unit: Math.round(Number(ing.cost_per_unit) || 0),
    stock_value: Math.round(Math.max(0, Number(ing.quantity)) * Number(ing.cost_per_unit || 0)),
    level: stockLevel(ing),
  };
}

module.exports = {
  LEVEL, q3, stockLevel, assertValidIngredient, assertPositive, assertRecipeLines,
  consumptionFor, portionsAvailable, toView,
};
