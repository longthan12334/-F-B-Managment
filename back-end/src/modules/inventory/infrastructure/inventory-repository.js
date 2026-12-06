// =============================================================================
//  MODULE inventory · INFRASTRUCTURE — nguyên liệu, định mức, sổ kho
// =============================================================================
const db = require('../../../platform/database/pool');

class InventoryRepository {
  // ── Nguyên liệu ──────────────────────────────────────────────────────────
  async listIngredients({ includeInactive = false } = {}) {
    return db.query(
      `SELECT * FROM inventory_ingredients ${includeInactive ? '' : 'WHERE is_active'}
       ORDER BY lower(name)`
    );
  }

  async findIngredient(id, client = null, { forUpdate = false } = {}) {
    return db.runner(client).queryOne(
      `SELECT * FROM inventory_ingredients WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]
    );
  }

  async insertIngredient(i) {
    return db.queryOne(
      `INSERT INTO inventory_ingredients (name, unit, quantity, min_quantity, cost_per_unit, note)
       VALUES ($1,$2,0,$3,$4,$5) RETURNING *`,
      [i.name, i.unit, i.min_quantity ?? 0, i.cost_per_unit ?? 0, i.note || null]
    );
  }

  async updateIngredient(id, i) {
    return db.queryOne(
      `UPDATE inventory_ingredients SET
         name = COALESCE($2, name), unit = COALESCE($3, unit),
         min_quantity = COALESCE($4, min_quantity), cost_per_unit = COALESCE($5, cost_per_unit),
         note = COALESCE($6, note), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, i.name ?? null, i.unit ?? null, i.min_quantity ?? null, i.cost_per_unit ?? null, i.note ?? null]
    );
  }

  async deactivate(id) {
    return db.queryOne(
      'UPDATE inventory_ingredients SET is_active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING *', [id]
    );
  }

  async setQuantity(id, quantity, { costPerUnit } = {}, client) {
    return db.runner(client).queryOne(
      `UPDATE inventory_ingredients SET quantity = $2,
         cost_per_unit = COALESCE($3, cost_per_unit), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, quantity, costPerUnit ?? null]
    );
  }

  // ── Sổ kho ───────────────────────────────────────────────────────────────
  /** Ghi một dòng sổ kho; null nếu chứng từ này đã được ghi (chống trừ hai lần). */
  async insertMovement(m, client) {
    return db.runner(client).queryOne(
      `INSERT INTO inventory_movements
         (ingredient_id, kind, quantity, balance_after, unit_cost, ref_type, ref_id, ref_code, note,
          created_by, created_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT DO NOTHING RETURNING *`,
      [m.ingredient_id, m.kind, m.quantity, m.balance_after, m.unit_cost ?? null, m.ref_type || null,
        m.ref_id ? String(m.ref_id) : null, m.ref_code || null, m.note || null,
        m.created_by || null, m.created_by_name || null]
    );
  }

  async listMovements({ ingredient_id, kind, limit = 200 } = {}) {
    const conds = []; const params = [];
    if (ingredient_id) { params.push(ingredient_id); conds.push(`m.ingredient_id = $${params.length}`); }
    if (kind) { params.push(kind); conds.push(`m.kind = $${params.length}`); }
    params.push(Math.min(Number(limit) || 200, 1000));
    return db.query(
      `SELECT m.*, i.name AS ingredient_name, i.unit
       FROM inventory_movements m JOIN inventory_ingredients i ON i.id = m.ingredient_id
       ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''}
       ORDER BY m.created_at DESC LIMIT $${params.length}`,
      params
    );
  }

  // ── Định mức ─────────────────────────────────────────────────────────────
  async listRecipes({ menuItemIds } = {}) {
    if (menuItemIds) {
      return db.query(
        `SELECT r.*, i.name AS ingredient_name, i.unit FROM inventory_recipes r
         JOIN inventory_ingredients i ON i.id = r.ingredient_id
         WHERE r.menu_item_id = ANY($1) ORDER BY i.name`,
        [menuItemIds]
      );
    }
    return db.query(
      `SELECT r.*, i.name AS ingredient_name, i.unit FROM inventory_recipes r
       JOIN inventory_ingredients i ON i.id = r.ingredient_id ORDER BY r.menu_item_id, i.name`
    );
  }

  async replaceRecipe(menuItemId, lines) {
    return db.transaction(async (client) => {
      await client.query('DELETE FROM inventory_recipes WHERE menu_item_id = $1', [menuItemId]);
      for (const l of lines) {
        await client.query(
          'INSERT INTO inventory_recipes (menu_item_id, ingredient_id, quantity) VALUES ($1,$2,$3)',
          [menuItemId, l.ingredient_id, l.quantity]
        );
      }
      return lines.length;
    });
  }

  async stats() {
    return db.queryOne(
      `SELECT COUNT(*)::int AS ingredients,
              COUNT(*) FILTER (WHERE quantity <= 0)::int AS out_of_stock,
              COUNT(*) FILTER (WHERE quantity > 0 AND quantity <= min_quantity)::int AS low_stock,
              COALESCE(SUM(GREATEST(quantity,0) * cost_per_unit),0)::bigint AS stock_value
       FROM inventory_ingredients WHERE is_active`
    );
  }
}

module.exports = new InventoryRepository();
