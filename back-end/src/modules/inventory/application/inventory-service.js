// =============================================================================
//  MODULE inventory · APPLICATION — Nhập kho, kiểm kê, định mức, xuất kho tự động
// -----------------------------------------------------------------------------
//  Xuất kho chạy khi nghe INVOICE_ISSUED (đã bán thật), KHÔNG chạy lúc duyệt món:
//    • Món duyệt rồi vẫn có thể bị huỷ/xoá trước khi thanh toán → phải hoàn kho,
//      phức tạp và dễ lệch. Hoá đơn thì bất biến.
//    • Đổi lại, tồn kho trong ca có độ trễ "tới lúc khách trả tiền". Với nhà
//      hàng 50 bàn, độ trễ này chấp nhận được; màn "số phần còn làm được" vẫn
//      giúp bếp biết sắp hết.
// =============================================================================
const db = require('../../../platform/database/pool');
const repo = require('../infrastructure/inventory-repository');
const domain = require('../domain/stock');
const ordering = require('../../ordering/contract');
const catalog = require('../../catalog/contract');
const { AppError } = require('../../../shared/errors');
const EVENTS = require('../../../platform/events/event-names');
const bus = require('../../../platform/events/event-bus');
const log = require('../../../shared/logger').child('inventory');

const { q3 } = domain;

async function listIngredients({ level } = {}) {
  const rows = (await repo.listIngredients()).map(domain.toView);
  return level ? rows.filter((r) => level.split(',').includes(r.level)) : rows;
}

async function getIngredient(id) {
  const ing = await repo.findIngredient(id);
  if (!ing || !ing.is_active) throw AppError.notFound('Nguyên liệu không tồn tại');
  return domain.toView(ing);
}

function mapDuplicate(err) {
  if (err?.code === '23505') return AppError.conflict('Đã có nguyên liệu cùng tên.');
  return err;
}

async function createIngredient(input, actor) {
  domain.assertValidIngredient(input);
  const ing = await repo.insertIngredient({
    name: String(input.name).trim(), unit: String(input.unit).trim(),
    min_quantity: input.min_quantity, cost_per_unit: input.cost_per_unit, note: input.note,
  }).catch((e) => { throw mapDuplicate(e); });
  // Tồn đầu kỳ ghi như một lần nhập kho để sổ kho khớp số dư
  if (Number(input.initial_quantity) > 0) {
    return stockIn(ing.id, { quantity: input.initial_quantity, unit_cost: input.cost_per_unit, note: 'Tồn đầu kỳ' }, actor);
  }
  return domain.toView(ing);
}

async function updateIngredient(id, input) {
  domain.assertValidIngredient(input, { partial: true });
  const ing = await repo.updateIngredient(id, {
    ...input, name: input.name?.trim(), unit: input.unit?.trim(),
  }).catch((e) => { throw mapDuplicate(e); });
  if (!ing) throw AppError.notFound('Nguyên liệu không tồn tại');
  return domain.toView(ing);
}

async function removeIngredient(id) {
  const ing = await repo.deactivate(id);
  if (!ing) throw AppError.notFound('Nguyên liệu không tồn tại');
  return domain.toView(ing);
}

/** Ghi một biến động kho cho MỘT nguyên liệu (khoá dòng, tính số dư mới). */
async function move(id, { kind, delta, unitCost, note, actor, setCost = false }) {
  const result = await db.transaction(async (client) => {
    const ing = await repo.findIngredient(id, client, { forUpdate: true });
    if (!ing || !ing.is_active) throw AppError.notFound('Nguyên liệu không tồn tại');
    const balance = q3(Number(ing.quantity) + delta);

    // Nhập hàng có giá mới → giá vốn bình quân gia quyền
    let newCost;
    if (setCost && unitCost !== undefined && unitCost !== null && delta > 0) {
      const oldQty = Math.max(0, Number(ing.quantity));
      newCost = oldQty + delta > 0
        ? Math.round((oldQty * Number(ing.cost_per_unit) + delta * Number(unitCost)) / (oldQty + delta))
        : Number(unitCost);
    }

    await repo.insertMovement({
      ingredient_id: id, kind, quantity: q3(delta), balance_after: balance,
      unit_cost: unitCost ?? null, ref_type: 'manual', note,
      created_by: actor?.id, created_by_name: actor?.full_name,
    }, client);
    const updated = await repo.setQuantity(id, balance, { costPerUnit: newCost }, client);
    return { before: ing, after: updated };
  });
  afterChange([result]);
  return domain.toView(result.after);
}

const stockIn = (id, { quantity, unit_cost, note }, actor) =>
  move(id, { kind: 'stock_in', delta: domain.assertPositive(quantity), unitCost: unit_cost, note: note || 'Nhập kho', actor, setCost: true });

const waste = (id, { quantity, note }, actor) =>
  move(id, { kind: 'waste', delta: -domain.assertPositive(quantity), note: note || 'Huỷ hỏng', actor });

/** Kiểm kê: nhập số đếm thực tế, hệ thống ghi chênh lệch. */
async function stocktake(id, { actual_quantity, note }, actor) {
  const actual = Number(actual_quantity);
  if (!Number.isFinite(actual) || actual < 0) throw AppError.validation('Số kiểm kê không hợp lệ', ['actual_quantity: số ≥ 0']);
  const ing = await repo.findIngredient(id);
  if (!ing || !ing.is_active) throw AppError.notFound('Nguyên liệu không tồn tại');
  const delta = q3(actual - Number(ing.quantity));
  if (delta === 0) return domain.toView(ing);
  return move(id, { kind: 'adjust', delta, note: note || `Kiểm kê: ${actual} ${ing.unit}`, actor });
}

function afterChange(results) {
  const low = [];
  for (const { before, after } of results) {
    bus.publish(EVENTS.INVENTORY_STOCK_CHANGED, {
      ingredient_id: after.id, name: after.name, quantity: q3(after.quantity), unit: after.unit,
    });
    // Chỉ cảnh báo khi VỪA rơi xuống dưới ngưỡng, không lặp lại mỗi lần bán
    const wasOk = domain.stockLevel(before) === domain.LEVEL.OK;
    if (wasOk && domain.stockLevel(after) !== domain.LEVEL.OK) low.push(domain.toView(after));
  }
  if (low.length) {
    bus.publish(EVENTS.INVENTORY_LOW_STOCK, {
      items: low.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, unit: i.unit, min_quantity: i.min_quantity, level: i.level })),
    });
  }
}

/** Nghe INVOICE_ISSUED: trừ kho theo định mức của các món trong đơn. */
async function consumeForInvoice(p) {
  if (!p?.order_id) return null;
  const items = (await ordering.getOrderItems(p.order_id))
    .filter((i) => ordering.BILLABLE_ITEM_STATUSES.includes(i.status) && i.menu_item_id);
  if (!items.length) return null;

  const recipes = await repo.listRecipes({ menuItemIds: [...new Set(items.map((i) => i.menu_item_id))] });
  const usage = domain.consumptionFor(items, recipes);
  if (!usage.size) return null;

  const results = await db.transaction(async (client) => {
    const out = [];
    // Khoá theo thứ tự id để hai hoá đơn đồng thời không khoá chéo nhau (deadlock)
    for (const ingredientId of [...usage.keys()].sort()) {
      const ing = await repo.findIngredient(ingredientId, client, { forUpdate: true });
      if (!ing) continue;
      const used = usage.get(ingredientId);
      const balance = q3(Number(ing.quantity) - used);
      const mv = await repo.insertMovement({
        ingredient_id: ingredientId, kind: 'consume', quantity: -used, balance_after: balance,
        unit_cost: ing.cost_per_unit, ref_type: 'invoice', ref_id: p.invoice_id, ref_code: p.invoice_code,
        note: `Bán theo hoá đơn ${p.invoice_code} · bàn ${p.table_code}`,
        created_by: p.cashier_id, created_by_name: p.cashier_name,
      }, client);
      if (!mv) continue; // hoá đơn này đã trừ kho nguyên liệu này rồi
      out.push({ before: ing, after: await repo.setQuantity(ingredientId, balance, {}, client) });
    }
    return out;
  });

  if (results.length) {
    afterChange(results);
    log.info(`Trừ kho ${results.length} nguyên liệu cho hoá đơn ${p.invoice_code}`);
  }
  return results.length;
}

// ── Định mức ───────────────────────────────────────────────────────────────
async function getRecipe(menuItemId) {
  const item = await catalog.getItem(menuItemId);
  const lines = await repo.listRecipes({ menuItemIds: [menuItemId] });
  return { menu_item_id: menuItemId, menu_item_name: item.name, lines: lines.map((l) => ({ ...l, quantity: q3(l.quantity) })) };
}

async function setRecipe(menuItemId, rawLines) {
  await catalog.getItem(menuItemId); // 404 nếu món không tồn tại
  const lines = domain.assertRecipeLines(rawLines);
  const known = new Set((await repo.listIngredients()).map((i) => i.id));
  const unknown = lines.filter((l) => !known.has(l.ingredient_id));
  if (unknown.length) throw AppError.validation('Nguyên liệu không tồn tại', unknown.map((l) => `ingredient_id: ${l.ingredient_id}`));
  await repo.replaceRecipe(menuItemId, lines);
  return getRecipe(menuItemId);
}

/** Toàn bộ định mức, gom theo món — cho màn quản trị. */
async function listRecipes() {
  const rows = await repo.listRecipes();
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.menu_item_id)) map.set(r.menu_item_id, []);
    map.get(r.menu_item_id).push({ ingredient_id: r.ingredient_id, ingredient_name: r.ingredient_name, unit: r.unit, quantity: q3(r.quantity) });
  }
  return Object.fromEntries(map);
}

/** Mỗi món đang bán còn làm được bao nhiêu phần. */
async function menuAvailability() {
  const [{ items }, ingredients, recipes] = await Promise.all([
    catalog.guestMenu(), repo.listIngredients(), repo.listRecipes(),
  ]);
  const stock = new Map(ingredients.map((i) => [i.id, Number(i.quantity)]));
  const byMenu = new Map();
  for (const r of recipes) {
    if (!byMenu.has(r.menu_item_id)) byMenu.set(r.menu_item_id, []);
    byMenu.get(r.menu_item_id).push(r);
  }
  return items.map((m) => {
    const lines = byMenu.get(m.id) || [];
    const portions = domain.portionsAvailable(lines, stock);
    const limiting = lines.length
      ? lines.map((l) => ({ name: l.ingredient_name, portions: Math.floor(Math.max(0, stock.get(l.ingredient_id) || 0) / Number(l.quantity)) }))
        .sort((a, b) => a.portions - b.portions)[0]?.name
      : null;
    return { menu_item_id: m.id, name: m.name, tracked: lines.length > 0, portions, limiting_ingredient: limiting };
  }).sort((a, b) => (a.portions ?? Infinity) - (b.portions ?? Infinity));
}

async function listMovements(filters) {
  return (await repo.listMovements(filters)).map((m) => ({
    ...m, quantity: q3(m.quantity), balance_after: q3(m.balance_after),
  }));
}

async function alerts() {
  return listIngredients({ level: 'low,out' });
}

async function stats() {
  const s = await repo.stats();
  return { ...s, stock_value: Number(s.stock_value) };
}

module.exports = {
  listIngredients, getIngredient, createIngredient, updateIngredient, removeIngredient,
  stockIn, waste, stocktake, consumeForInvoice,
  getRecipe, setRecipe, listRecipes, menuAvailability, listMovements, alerts, stats,
};
