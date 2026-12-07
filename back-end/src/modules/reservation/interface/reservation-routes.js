// =============================================================================
//  MODULE reservation · INTERFACE — REST /api/reservations
// -----------------------------------------------------------------------------
//  /api/reservations/public/*  : khách đặt / tra cứu / huỷ (không đăng nhập,
//                                giới hạn tần suất riêng như trang gọi món QR)
//  /api/reservations/*         : nhân viên quản lý (JWT)
// =============================================================================
const express = require('express');
const service = require('../application/reservation-service');
const identity = require('../../identity/contract');
const { publicLimiter } = require('../../../platform/http/rate-limit');
const { ok, created, paged, pageQuery, asyncHandler } = require('../../../shared/http');
const { validateBody, validateParams } = require('../../../shared/validation');
const { STATUS } = require('../domain/reservation');

const router = express.Router();
const idParam = validateParams({ id: { required: true, type: 'uuid' } });
const auth = identity.requireAuth;

const createSchema = {
  customer_name:    { required: true, type: 'string', maxLength: 100 },
  phone:            { required: true, type: 'string', maxLength: 20 },
  party_size:       { required: true, type: 'integer', min: 1, max: 50 },
  reserved_at:      { required: true, type: 'string', maxLength: 40 },
  note:             { type: 'string', maxLength: 500 },
};

// ═════════════════════════════ KHÁCH (công khai) ═════════════════════════════
const pub = express.Router();
pub.use(publicLimiter);

pub.get('/availability', asyncHandler(async (req, res) =>
  ok(res, await service.availability({ date: req.query.date, party_size: req.query.party_size }))));

pub.post('/', validateBody(createSchema), asyncHandler(async (req, res) =>
  created(res, await service.createPublic(req.body), 'Đã gửi yêu cầu đặt bàn — nhà hàng sẽ xác nhận sớm')));

pub.get('/:code', asyncHandler(async (req, res) =>
  ok(res, await service.lookupPublic(req.params.code, req.query.phone))));

pub.post('/:code/cancel',
  validateBody({ phone: { required: true, type: 'string', maxLength: 20 }, reason: { type: 'string', maxLength: 255 } }),
  asyncHandler(async (req, res) =>
    ok(res, await service.cancelPublic(req.params.code, req.body.phone, req.body.reason), { message: 'Đã huỷ đặt bàn' })));

router.use('/public', pub);

// ═════════════════════════════ NHÂN VIÊN ═════════════════════════════════════
router.get('/', auth, identity.requirePermission('reservation.read'), asyncHandler(async (req, res) => {
  const { page, limit, offset } = pageQuery(req.query, { defaultLimit: 200 });
  const { items, total } = await service.list(
    { date: req.query.date, status: req.query.status, q: req.query.q }, { limit, offset });
  return paged(res, { items, total, page, limit });
}));

router.get('/upcoming', auth, identity.requirePermission('reservation.read'), asyncHandler(async (req, res) =>
  ok(res, await service.upcoming(Math.min(Number(req.query.hours) || 3, 24)))));

router.get('/stats/today', auth, identity.requirePermission('reservation.read'),
  asyncHandler(async (_req, res) => ok(res, await service.todayStats())));

router.post('/', auth, identity.requirePermission('reservation.write'),
  validateBody({
    ...createSchema,
    table_id: { type: 'uuid' },
    duration_minutes: { type: 'integer', min: 30, max: 360 },
    source: { enum: ['phone', 'walk_in'] },
  }),
  asyncHandler(async (req, res) => created(res, await service.createByStaff(req.body, req.user), 'Đã ghi nhận đặt bàn')));

router.get('/:id', auth, identity.requirePermission('reservation.read'), idParam,
  asyncHandler(async (req, res) => ok(res, await service.get(req.params.id))));

router.put('/:id', auth, identity.requirePermission('reservation.write'), idParam,
  validateBody({
    customer_name: { type: 'string', maxLength: 100 },
    phone: { type: 'string', maxLength: 20 },
    party_size: { type: 'integer', min: 1, max: 50 },
    reserved_at: { type: 'string', maxLength: 40 },
    duration_minutes: { type: 'integer', min: 30, max: 360 },
    table_id: { type: 'uuid' },
    note: { type: 'string', maxLength: 500 },
  }),
  asyncHandler(async (req, res) => ok(res, await service.update(req.params.id, req.body, req.user), { message: 'Đã cập nhật' })));

router.post('/:id/status', auth, identity.requirePermission('reservation.write'), idParam,
  validateBody({
    status: { required: true, enum: Object.values(STATUS).filter((s) => s !== 'pending') },
    reason: { type: 'string', maxLength: 255 },
  }),
  asyncHandler(async (req, res) => ok(res,
    await service.changeStatus(req.params.id, req.body.status, { reason: req.body.reason, actor: req.user }),
    { message: 'Đã cập nhật trạng thái' })));

module.exports = router;
