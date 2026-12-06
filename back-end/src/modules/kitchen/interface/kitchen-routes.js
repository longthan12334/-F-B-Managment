// =============================================================================
//  MODULE kitchen · INTERFACE — REST /api/kitchen
// =============================================================================
const express = require('express');
const service = require('../application/kitchen-service');
const identity = require('../../identity/contract');
const { ok, asyncHandler } = require('../../../shared/http');
const { validateParams, validateBody } = require('../../../shared/validation');

const router = express.Router();
const itemParams = validateParams({
  orderId: { required: true, type: 'uuid' },
  itemId: { required: true, type: 'uuid' },
});

router.use(identity.requireAuth);

/** Bảng phiếu bếp: 3 cột chờ nấu / đang nấu / vừa xong + tổng hợp theo món. */
router.get('/board', identity.requirePermission('kitchen.read'), asyncHandler(async (req, res) => {
  const recent = Math.min(Math.max(parseInt(req.query.recent_minutes, 10) || 10, 0), 120);
  return ok(res, await service.getBoard({ recentMinutes: recent }));
}));

router.post('/orders/:orderId/items/:itemId/start',
  identity.requirePermission('kitchen.operate'), itemParams,
  asyncHandler(async (req, res) => ok(res,
    await service.startItem(req.params.orderId, req.params.itemId, req.user),
    { message: 'Đã bắt đầu nấu' }))
);

router.post('/orders/:orderId/items/:itemId/undo',
  identity.requirePermission('kitchen.operate'), itemParams,
  asyncHandler(async (req, res) => ok(res,
    await service.undoItem(req.params.orderId, req.params.itemId, req.user),
    { message: 'Đã trả món về hàng chờ' }))
);

router.post('/orders/:orderId/items/:itemId/done',
  identity.requirePermission('kitchen.operate'), itemParams,
  asyncHandler(async (req, res) => ok(res,
    await service.finishItem(req.params.orderId, req.params.itemId, req.user),
    { message: 'Món đã xong, báo phục vụ ra món' }))
);

/** Thao tác cả phiếu của một bàn. */
router.post('/orders/:orderId/bulk',
  identity.requirePermission('kitchen.operate'),
  validateParams({ orderId: { required: true, type: 'uuid' } }),
  validateBody({ action: { required: true, enum: ['start', 'done'] } }),
  asyncHandler(async (req, res) => {
    const r = await service.bulk(req.params.orderId, req.body.action, req.user);
    return ok(res, r, { message: `Đã cập nhật ${r.updated} món` });
  })
);

module.exports = router;
