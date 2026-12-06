// =============================================================================
//  MODULE loyalty · INTERFACE — REST /api/loyalty
// =============================================================================
const express = require('express');
const service = require('../application/loyalty-service');
const identity = require('../../identity/contract');
const { ok, created, asyncHandler } = require('../../../shared/http');
const { validateBody, validateParams } = require('../../../shared/validation');

const router = express.Router();
const idParam = validateParams({ id: { required: true, type: 'uuid' } });

router.use(identity.requireAuth);

/** Quy tắc chương trình (để màn hình hiển thị "1 điểm = 1.000đ"). */
router.get('/program', identity.requirePermission('loyalty.read'),
  asyncHandler(async (_req, res) => ok(res, { ...service.program(), stats: await service.stats() })));

router.get('/members', identity.requirePermission('loyalty.read'), asyncHandler(async (req, res) => {
  const items = await service.listMembers({ q: req.query.q, tier: req.query.tier, limit: req.query.limit });
  return ok(res, items, { meta: { total: items.length } });
}));

/** Tra cứu tại quầy theo SĐT: ?phone=0912345678&subtotal=350000 */
router.get('/lookup', identity.requirePermission('loyalty.read'), asyncHandler(async (req, res) =>
  ok(res, await service.lookup(req.query.phone, {
    subtotal: req.query.subtotal !== undefined ? Number(req.query.subtotal) : undefined,
  }))
));

router.post('/members', identity.requirePermission('loyalty.write'),
  validateBody({
    phone: { required: true, type: 'string', maxLength: 20 },
    full_name: { type: 'string', maxLength: 128 },
  }),
  asyncHandler(async (req, res) => created(res, await service.register(req.body), 'Đã đăng ký thành viên')));

router.get('/members/:id', identity.requirePermission('loyalty.read'), idParam,
  asyncHandler(async (req, res) => ok(res, await service.getMember(req.params.id))));

router.put('/members/:id', identity.requirePermission('loyalty.write'), idParam,
  validateBody({ full_name: { type: 'string', maxLength: 128 }, note: { type: 'string', maxLength: 500 } }),
  asyncHandler(async (req, res) => ok(res, await service.updateProfile(req.params.id, req.body), { message: 'Đã cập nhật' })));

router.get('/members/:id/transactions', identity.requirePermission('loyalty.read'), idParam,
  asyncHandler(async (req, res) => ok(res, await service.transactionsOf(req.params.id, req.query.limit))));

/** Điều chỉnh điểm thủ công — chỉ admin. */
router.post('/members/:id/adjust', identity.requireRole('admin'), idParam,
  validateBody({
    points: { required: true, type: 'integer' },
    note: { required: true, type: 'string', maxLength: 255 },
  }),
  asyncHandler(async (req, res) =>
    ok(res, await service.adjust(req.params.id, req.body, req.user), { message: 'Đã điều chỉnh điểm' })));

module.exports = router;
