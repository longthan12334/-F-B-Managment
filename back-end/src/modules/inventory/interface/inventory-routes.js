// =============================================================================
//  MODULE inventory · INTERFACE — REST /api/inventory
// =============================================================================
const express = require('express');
const service = require('../application/inventory-service');
const identity = require('../../identity/contract');
const { ok, created, asyncHandler } = require('../../../shared/http');
const { validateBody, validateParams } = require('../../../shared/validation');

const router = express.Router();
const idParam = validateParams({ id: { required: true, type: 'uuid' } });
const read = identity.requirePermission('inventory.read');
const write = identity.requirePermission('inventory.write');
const stockInPerm = identity.requirePermission('inventory.stock_in');

router.use(identity.requireAuth);

router.get('/summary', read, asyncHandler(async (_req, res) => ok(res, await service.stats())));
router.get('/alerts', read, asyncHandler(async (_req, res) => ok(res, await service.alerts())));
router.get('/menu-availability', read, asyncHandler(async (_req, res) => ok(res, await service.menuAvailability())));

// ── Nguyên liệu ────────────────────────────────────────────────────────────
router.get('/ingredients', read, asyncHandler(async (req, res) => {
  const items = await service.listIngredients({ level: req.query.level });
  return ok(res, items, { meta: { total: items.length } });
}));

const ingredientSchema = {
  name: { type: 'string', maxLength: 100 },
  unit: { type: 'string', maxLength: 16 },
  min_quantity: { type: 'number', min: 0 },
  cost_per_unit: { type: 'number', min: 0 },
  note: { type: 'string', maxLength: 255 },
};

router.post('/ingredients', write,
  validateBody({
    ...ingredientSchema,
    name: { required: true, type: 'string', maxLength: 100 },
    unit: { required: true, type: 'string', maxLength: 16 },
    initial_quantity: { type: 'number', min: 0 },
  }),
  asyncHandler(async (req, res) => created(res, await service.createIngredient(req.body, req.user), 'Đã thêm nguyên liệu')));

router.get('/ingredients/:id', read, idParam, asyncHandler(async (req, res) => ok(res, await service.getIngredient(req.params.id))));

router.put('/ingredients/:id', write, idParam, validateBody(ingredientSchema),
  asyncHandler(async (req, res) => ok(res, await service.updateIngredient(req.params.id, req.body), { message: 'Đã cập nhật' })));

router.delete('/ingredients/:id', write, idParam,
  asyncHandler(async (req, res) => ok(res, await service.removeIngredient(req.params.id), { message: 'Đã ngừng theo dõi nguyên liệu' })));

router.post('/ingredients/:id/stock-in', stockInPerm, idParam,
  validateBody({
    quantity: { required: true, type: 'number', min: 0 },
    unit_cost: { type: 'number', min: 0 },
    note: { type: 'string', maxLength: 255 },
  }),
  asyncHandler(async (req, res) => ok(res, await service.stockIn(req.params.id, req.body, req.user), { message: 'Đã nhập kho' })));

router.post('/ingredients/:id/waste', stockInPerm, idParam,
  validateBody({ quantity: { required: true, type: 'number', min: 0 }, note: { type: 'string', maxLength: 255 } }),
  asyncHandler(async (req, res) => ok(res, await service.waste(req.params.id, req.body, req.user), { message: 'Đã ghi huỷ hỏng' })));

router.post('/ingredients/:id/stocktake', write, idParam,
  validateBody({ actual_quantity: { required: true, type: 'number', min: 0 }, note: { type: 'string', maxLength: 255 } }),
  asyncHandler(async (req, res) => ok(res, await service.stocktake(req.params.id, req.body, req.user), { message: 'Đã ghi kiểm kê' })));

// ── Sổ kho ─────────────────────────────────────────────────────────────────
router.get('/movements', read, asyncHandler(async (req, res) =>
  ok(res, await service.listMovements({ ingredient_id: req.query.ingredient_id, kind: req.query.kind, limit: req.query.limit }))));

// ── Định mức món ───────────────────────────────────────────────────────────
router.get('/recipes', read, asyncHandler(async (_req, res) => ok(res, await service.listRecipes())));

router.get('/recipes/:menuItemId', read,
  validateParams({ menuItemId: { required: true, type: 'uuid' } }),
  asyncHandler(async (req, res) => ok(res, await service.getRecipe(req.params.menuItemId))));

router.put('/recipes/:menuItemId', write,
  validateParams({ menuItemId: { required: true, type: 'uuid' } }),
  validateBody({ lines: { required: true, type: 'array' } }),
  asyncHandler(async (req, res) => ok(res, await service.setRecipe(req.params.menuItemId, req.body.lines), { message: 'Đã lưu định mức' })));

module.exports = router;
