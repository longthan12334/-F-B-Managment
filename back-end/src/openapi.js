// =============================================================================
//  Đặc tả OpenAPI 3.0 — sinh tại thời điểm khởi động
// -----------------------------------------------------------------------------
//  Tag của tài liệu được sinh TỪ manifest của các module, nên Swagger UI luôn
//  phản ánh đúng cấu trúc module hiện tại: thêm module mới là tài liệu tự có
//  mục mới, không cần cập nhật tay.
// =============================================================================
const { config } = require('./shared/config');

const ENVELOPE_OK = (schema) => ({
  type: 'object',
  properties: {
    success: { type: 'boolean', example: true },
    data: schema || { nullable: true },
    message: { type: 'string' },
    meta: { type: 'object', nullable: true },
  },
});

const ERROR = {
  type: 'object',
  properties: {
    success: { type: 'boolean', example: false },
    message: { type: 'string', example: 'Dữ liệu không hợp lệ' },
    error: {
      type: 'object',
      properties: {
        code: { type: 'string', example: 'VALIDATION_ERROR' },
        details: { nullable: true },
        request_id: { type: 'string', nullable: true },
      },
    },
  },
};

const errorResponse = (description) => ({ description, content: { 'application/json': { schema: ERROR } } });
const okResponse = (description, schema) => ({
  description, content: { 'application/json': { schema: ENVELOPE_OK(schema) } },
});

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

const SCHEMAS = {
  User: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      username: { type: 'string' },
      full_name: { type: 'string' },
      role: { type: 'string', enum: ['admin', 'cashier', 'waiter', 'kitchen'] },
      email: { type: 'string', nullable: true },
      phone: { type: 'string', nullable: true },
      is_active: { type: 'boolean' },
      last_login_at: { type: 'string', format: 'date-time', nullable: true },
    },
  },
  LoginRequest: {
    type: 'object', required: ['username', 'password'],
    properties: { username: { type: 'string', example: 'admin' }, password: { type: 'string', example: '123' } },
  },
  TokenPair: {
    type: 'object',
    properties: {
      token: { type: 'string' },
      refresh_token: { type: 'string' },
      expires_in: { type: 'integer', example: 900 },
      refresh_expires_in: { type: 'integer', example: 2592000 },
      token_type: { type: 'string', example: 'Bearer' },
      user: ref('User'),
    },
  },
  MenuItem: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      name: { type: 'string' },
      description: { type: 'string', nullable: true },
      price: { type: 'integer', description: 'Số nguyên đồng (VND)' },
      category_code: { type: 'string', nullable: true },
      emoji: { type: 'string', nullable: true },
      image_url: { type: 'string', nullable: true },
      is_active: { type: 'boolean' },
    },
  },
  Table: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      code: { type: 'string', example: 'T1-01' },
      zone: { type: 'string', example: 'indoor' },
      zone_name: { type: 'string', example: 'Trong nhà' },
      capacity: { type: 'integer' },
      qr_slug: { type: 'string', description: 'Tham số trong URL mã QR của bàn' },
      is_active: { type: 'boolean' },
      state: {
        type: 'string',
        enum: ['empty', 'ordering', 'serving', 'awaiting_payment', 'inactive'],
        description: 'Chỉ có khi gọi với ?with_status=true',
      },
      current_order_code: { type: 'string', nullable: true },
      current_amount: { type: 'integer' },
      pending_guest_requests: { type: 'integer', description: 'Số yêu cầu khách QR đang chờ duyệt' },
      minutes_occupied: { type: 'integer' },
    },
  },
  OrderItem: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      item_name: { type: 'string' },
      quantity: { type: 'integer' },
      price: { type: 'integer' },
      total_price: { type: 'integer' },
      notes: { type: 'string', nullable: true },
      status: {
        type: 'string',
        enum: ['pending_confirm', 'confirmed', 'rejected', 'served', 'cancelled'],
        description: 'pending_confirm = khách gọi qua QR, chờ nhân viên duyệt',
      },
      source: { type: 'string', enum: ['staff', 'qr'] },
      guest_request_id: { type: 'string', format: 'uuid', nullable: true },
      reject_reason: { type: 'string', nullable: true },
    },
  },
  Order: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      code: { type: 'string', example: 'ORD-260301120000-ab12' },
      table_code: { type: 'string' },
      waiter_name: { type: 'string' },
      status: { type: 'string', enum: ['pending', 'serving', 'completed', 'cancelled'] },
      source: { type: 'string', enum: ['staff', 'qr'] },
      total_amount: { type: 'integer', description: 'Chỉ tính các món đã xác nhận' },
      pending_amount: { type: 'integer', description: 'Tiền các món khách gọi đang chờ duyệt' },
      pending_count: { type: 'integer' },
      items: { type: 'array', items: ref('OrderItem') },
    },
  },
  Invoice: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      code: { type: 'string', example: 'INV-260301120500-cd34' },
      order_id: { type: 'string', format: 'uuid' },
      table_code: { type: 'string' },
      cashier_name: { type: 'string' },
      total_amount: { type: 'integer' },
      discount: { type: 'integer' },
      vat_rate: { type: 'number' },
      vat_amount: { type: 'integer' },
      final_amount: { type: 'integer' },
      paid_amount: { type: 'integer' },
      change_amount: { type: 'integer' },
      payment_method: { type: 'string' },
      payment_label: { type: 'string' },
      items: { type: 'array', items: ref('OrderItem') },
    },
  },
  GuestSession: {
    type: 'object',
    properties: {
      session_id: { type: 'string', format: 'uuid' },
      table_code: { type: 'string' },
      display_name: { type: 'string', nullable: true },
      status: { type: 'string', enum: ['active', 'closed', 'expired', 'blocked'] },
      expires_at: { type: 'string', format: 'date-time' },
      request_count: { type: 'integer' },
      total_amount: { type: 'integer' },
    },
  },
  GuestRequest: {
    type: 'object',
    properties: {
      request_id: { type: 'string', format: 'uuid' },
      code: { type: 'string', example: 'REQ-260301120000-ef56' },
      status: {
        type: 'string',
        enum: ['pending', 'confirmed', 'partially_confirmed', 'rejected', 'cancelled'],
      },
      status_label: { type: 'string', example: 'Đang chờ nhà hàng xác nhận' },
      table_code: { type: 'string' },
      order_code: { type: 'string', nullable: true },
      items_count: { type: 'integer' },
      amount: { type: 'integer' },
      confirmed_amount: { type: 'integer' },
      reject_reason: { type: 'string', nullable: true },
      submitted_at: { type: 'string', format: 'date-time' },
      items: { type: 'array', items: ref('OrderItem') },
    },
  },
  GuestOrderHistory: {
    type: 'object',
    properties: {
      session: { type: 'object' },
      summary: {
        type: 'object',
        properties: {
          request_count: { type: 'integer' },
          confirmed_amount: { type: 'integer' },
          pending_amount: { type: 'integer' },
          estimated_total: { type: 'integer' },
          has_pending: { type: 'boolean' },
        },
      },
      requests: { type: 'array', items: ref('GuestRequest') },
      table_order: {
        type: 'object', nullable: true,
        description: 'Đơn đang mở của cả bàn (null nếu bàn chưa có đơn)',
        properties: {
          total_amount: { type: 'integer', description: 'Tổng tiền cả bàn (món đã xác nhận/phục vụ, chưa VAT), do server tính' },
          other_items: {
            type: 'array',
            description: 'Món trên bàn không thuộc phiên này: nhân viên nhập hoặc khách khác gọi',
            items: { type: 'object', properties: {
              item_name: { type: 'string' }, quantity: { type: 'integer' },
              status: { type: 'string', enum: ['pending_confirm', 'confirmed', 'served', 'rejected', 'cancelled'] },
              source: { type: 'string', enum: ['staff', 'qr'] },
            } },
          },
        },
      },
    },
  },
};

const bearer = [{ bearerAuth: [] }];
const guestAuth = [{ guestToken: [] }];

const uuidPath = (name, desc) => ({
  name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: desc,
});

function buildPaths() {
  return {
    // ─── identity ───────────────────────────────────────────────────────────
    '/api/auth/login': {
      post: {
        tags: ['identity'], summary: 'Đăng nhập', security: [],
        requestBody: { required: true, content: { 'application/json': { schema: ref('LoginRequest') } } },
        responses: {
          200: okResponse('Đăng nhập thành công', ref('TokenPair')),
          401: errorResponse('Sai tên đăng nhập hoặc mật khẩu'),
          429: errorResponse('Quá nhiều lần thử'),
        },
      },
    },
    '/api/auth/refresh': {
      post: {
        tags: ['identity'], summary: 'Làm mới phiên (xoay vòng refresh token)', security: [],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['refresh_token'],
            properties: { refresh_token: { type: 'string' } } } } },
        },
        responses: { 200: okResponse('Cặp token mới', ref('TokenPair')), 401: errorResponse('Refresh token không hợp lệ') },
      },
    },
    '/api/auth/logout': {
      post: { tags: ['identity'], summary: 'Đăng xuất', security: bearer,
        responses: { 200: okResponse('Đã đăng xuất') } },
    },
    '/api/auth/me': {
      get: { tags: ['identity'], summary: 'Thông tin tài khoản hiện tại', security: bearer,
        responses: { 200: okResponse('Tài khoản', ref('User')) } },
    },
    '/api/users': {
      get: { tags: ['identity'], summary: 'Danh sách nhân viên (admin)', security: bearer,
        responses: { 200: okResponse('Danh sách', { type: 'array', items: ref('User') }) } },
      post: { tags: ['identity'], summary: 'Tạo nhân viên (admin)', security: bearer,
        responses: { 201: okResponse('Đã tạo', ref('User')), 409: errorResponse('Trùng tên đăng nhập') } },
    },
    '/api/users/{id}': {
      put: { tags: ['identity'], summary: 'Cập nhật nhân viên (admin)', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã cập nhật', ref('User')) } },
      delete: { tags: ['identity'], summary: 'Xoá nhân viên (admin)', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã xoá') } },
    },

    // ─── catalog ────────────────────────────────────────────────────────────
    '/api/menu': {
      get: {
        tags: ['catalog'], summary: 'Thực đơn', security: bearer,
        parameters: [
          { name: 'active', in: 'query', schema: { type: 'string', enum: ['true', 'false'] } },
          { name: 'category', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { 200: okResponse('Danh sách món', { type: 'array', items: ref('MenuItem') }) },
      },
      post: {
        tags: ['catalog'], summary: 'Thêm món (admin, multipart)', security: bearer,
        requestBody: { content: { 'multipart/form-data': { schema: { type: 'object',
          properties: {
            name: { type: 'string' }, price: { type: 'number' },
            description: { type: 'string' }, category_id: { type: 'string', format: 'uuid' },
            emoji: { type: 'string' }, image: { type: 'string', format: 'binary' },
          } } } } },
        responses: { 201: okResponse('Đã thêm', ref('MenuItem')) },
      },
    },
    '/api/menu/{id}': {
      put: { tags: ['catalog'], summary: 'Sửa món (admin)', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã cập nhật', ref('MenuItem')) } },
      delete: { tags: ['catalog'], summary: 'Xoá món (admin)', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã xoá') } },
    },
    '/api/files/upload': {
      post: { tags: ['catalog'], summary: 'Tải tệp lên kho MinIO/S3/R2', security: bearer,
        responses: { 201: okResponse('Đã tải lên', { type: 'object',
          properties: { key: { type: 'string' }, url: { type: 'string' }, size: { type: 'integer' } } }) } },
    },

    // ─── dining ─────────────────────────────────────────────────────────────
    '/api/tables': {
      get: {
        tags: ['dining'], summary: 'Sơ đồ bàn', security: bearer,
        parameters: [
          { name: 'zone', in: 'query', schema: { type: 'string' } },
          { name: 'with_status', in: 'query', schema: { type: 'string', enum: ['true', 'false'] },
            description: 'true = kèm trạng thái bàn theo thời gian thực' },
        ],
        responses: { 200: okResponse('Danh sách bàn', { type: 'array', items: ref('Table') }) },
      },
      post: { tags: ['dining'], summary: 'Thêm bàn (admin)', security: bearer,
        responses: { 201: okResponse('Đã tạo', ref('Table')) } },
    },
    '/api/tables/{id}/qr': {
      get: { tags: ['dining'], summary: 'Dữ liệu in mã QR của bàn', security: bearer,
        parameters: [uuidPath('id')],
        responses: { 200: okResponse('Thông tin mã QR', { type: 'object', properties: {
          table_code: { type: 'string' }, qr_slug: { type: 'string' }, order_path: { type: 'string' },
        } }) } },
    },
    '/api/tables/{id}/rotate-qr': {
      post: { tags: ['dining'], summary: 'Cấp mã QR mới cho bàn (admin)', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã cấp mã mới') } },
    },
    '/api/tables/{id}/active': {
      patch: { tags: ['dining'], summary: 'Bật/tắt bàn', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã cập nhật', ref('Table')) } },
    },

    // ─── ordering ───────────────────────────────────────────────────────────
    '/api/orders': {
      get: { tags: ['ordering'], summary: 'Danh sách đơn', security: bearer,
        parameters: [{ name: 'status', in: 'query', schema: { type: 'string' },
          description: 'Nhiều giá trị cách nhau bằng dấu phẩy: pending,serving' }],
        responses: { 200: okResponse('Danh sách', { type: 'array', items: ref('Order') }) } },
      post: { tags: ['ordering'], summary: 'Mở đơn mới', security: bearer,
        description: 'Tên phục vụ ghi theo tài khoản đăng nhập (trường waiter_name gửi kèm bị bỏ qua). '
          + 'Món ngoài thực đơn phải có giá lớn hơn 0.',
        responses: { 201: okResponse('Đã mở đơn', ref('Order')),
          409: errorResponse('Bàn đang có đơn mở'), 422: errorResponse('Dữ liệu món không hợp lệ') } },
    },
    '/api/orders/{id}/status': {
      put: { tags: ['ordering'], summary: 'Đổi trạng thái đơn bằng tay (chỉ pending → serving)', security: bearer,
        description: '"completed" chỉ đạt được khi lập hoá đơn (POST /api/invoices); "cancelled" dùng DELETE /api/orders/{id}.',
        parameters: [uuidPath('id')],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object',
          required: ['status'], properties: { status: { type: 'string', enum: ['serving'] } } } } } },
        responses: { 200: okResponse('Đã đổi trạng thái', ref('Order')),
          409: errorResponse('Không đổi được sang trạng thái này') } },
    },
    '/api/orders/{id}': {
      delete: { tags: ['ordering'], summary: 'Huỷ đơn (không lập hoá đơn) — admin/thu ngân', security: bearer,
        description: 'Cần quyền order.cancel. Đơn đã có món được tính tiền thì bắt buộc lý do (≥ 3 ký tự).',
        parameters: [uuidPath('id')],
        requestBody: { content: { 'application/json': { schema: { type: 'object',
          properties: { reason: { type: 'string', maxLength: 255 } } } } } },
        responses: { 200: okResponse('Đã huỷ đơn', ref('Order')), 403: errorResponse('Không có quyền huỷ đơn'),
          409: errorResponse('Đơn đã đóng'), 422: errorResponse('Thiếu lý do huỷ') } },
    },
    '/api/orders/{id}/items/{itemId}': {
      put: { tags: ['ordering'], summary: 'Sửa số lượng/ghi chú món chưa vào bếp', security: bearer,
        parameters: [uuidPath('id'), uuidPath('itemId')],
        responses: { 200: okResponse('Đã cập nhật', ref('Order')),
          409: errorResponse('Món đã nấu/đã ra hoặc đã huỷ — không sửa được') } },
      delete: { tags: ['ordering'], summary: 'Xoá món chưa vào bếp (pending_confirm/confirmed)', security: bearer,
        parameters: [uuidPath('id'), uuidPath('itemId')],
        responses: { 200: okResponse('Đã xoá', ref('Order')),
          409: errorResponse('Món đã nấu/đã ra — dùng "Huỷ món" kèm lý do') } },
    },
    '/api/orders/{id}/items/{itemId}/cancel': {
      post: { tags: ['ordering'], summary: 'Huỷ món đang tính tiền (kể cả đã nấu/đã ra) — admin/thu ngân', security: bearer,
        description: 'Cần quyền order.item.cancel. Món chuyển sang "cancelled", lưu lý do và người huỷ; tổng tiền đơn tính lại.',
        parameters: [uuidPath('id'), uuidPath('itemId')],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object',
          required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 255 } } } } } },
        responses: { 200: okResponse('Đã huỷ món', ref('Order')), 403: errorResponse('Không có quyền huỷ món'),
          409: errorResponse('Món không ở trạng thái huỷ được'), 422: errorResponse('Thiếu lý do') } },
    },
    '/api/orders/pending-items': {
      get: { tags: ['ordering'], summary: 'Món khách gọi qua QR đang chờ duyệt', security: bearer,
        responses: { 200: okResponse('Hàng đợi', { type: 'array', items: ref('OrderItem') }) } },
    },
    '/api/orders/{id}/items': {
      post: { tags: ['ordering'], summary: 'Thêm món vào đơn', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã thêm', ref('Order')) } },
    },
    '/api/orders/{id}/items/{itemId}/confirm': {
      post: { tags: ['ordering'], summary: 'Xác nhận một món khách gọi', security: bearer,
        parameters: [uuidPath('id'), uuidPath('itemId')],
        responses: { 200: okResponse('Đã xác nhận', ref('Order')) } },
    },
    '/api/orders/{id}/items/{itemId}/reject': {
      post: { tags: ['ordering'], summary: 'Từ chối một món khách gọi', security: bearer,
        parameters: [uuidPath('id'), uuidPath('itemId')],
        responses: { 200: okResponse('Đã từ chối', ref('Order')) } },
    },
    '/api/orders/guest-requests/{requestId}/review': {
      post: {
        tags: ['ordering'], summary: 'Duyệt / từ chối cả lượt khách gửi', security: bearer,
        parameters: [uuidPath('requestId')],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object',
          required: ['approve'],
          properties: { approve: { type: 'boolean' }, reason: { type: 'string' } } } } } },
        responses: { 200: okResponse('Đã xử lý'), 409: errorResponse('Yêu cầu đã được xử lý') },
      },
    },
    '/api/orders/{id}/move': {
      post: { tags: ['ordering'], summary: 'Chuyển đơn sang bàn khác', security: bearer,
        parameters: [uuidPath('id')], responses: { 200: okResponse('Đã chuyển', ref('Order')) } },
    },
    '/api/orders/clear-table/{tableId}': {
      post: { tags: ['ordering'], summary: 'Dọn bàn (huỷ đơn, không lập hoá đơn)', security: bearer,
        parameters: [uuidPath('tableId')], responses: { 200: okResponse('Đã dọn bàn') } },
    },

    // ─── billing ────────────────────────────────────────────────────────────
    '/api/invoices': {
      get: { tags: ['billing'], summary: 'Lịch sử hoá đơn', security: bearer,
        responses: { 200: okResponse('Danh sách', { type: 'array', items: ref('Invoice') }) } },
      post: {
        tags: ['billing'], summary: 'Thanh toán & lập hoá đơn', security: bearer,
        description: 'Thay cho POST /api/orders/{id}/checkout của phiên bản 2 (vẫn còn hoạt động nhưng đã lỗi thời). '
          + 'Thuế suất lấy từ cấu hình server, tên thu ngân lấy từ tài khoản đăng nhập; vat_rate, cashier_name, '
          + 'payment_ref gửi kèm sẽ bị bỏ qua.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object',
          required: ['order_id'],
          properties: {
            order_id: { type: 'string', format: 'uuid' },
            discount: { type: 'number' }, discount_note: { type: 'string' },
            payment_method: { type: 'string', enum: ['cash', 'card', 'transfer', 'momo', 'vnpay', 'zalopay', 'banking', 'grab', 'online'] },
            paid_amount: { type: 'number' },
          } } } } },
        responses: {
          201: okResponse('Đã thanh toán', ref('Invoice')),
          409: errorResponse('Đơn đã thanh toán hoặc còn món chờ duyệt'),
        },
      },
    },
    '/api/invoices/preview': {
      post: {
        tags: ['billing'], summary: 'Xem trước số tiền phải thu (không lập hoá đơn)', security: bearer,
        description: 'Cùng công thức với POST /api/invoices: chỉ món confirmed/served, thuế suất lấy từ cấu hình server. '
          + 'Không ném 409 khi chưa thanh toán được mà trả can_checkout=false kèm blocked_reason.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object',
          required: ['order_id'],
          properties: { order_id: { type: 'string', format: 'uuid' }, discount: { type: 'number' } } } } } },
        responses: {
          200: okResponse('Số tiền xem trước', { type: 'object', properties: {
            order_id: { type: 'string', format: 'uuid' }, order_code: { type: 'string' }, table_code: { type: 'string' },
            total_amount: { type: 'integer', description: 'Tiền các món được tính (confirmed/served)' },
            discount: { type: 'integer' }, vat_rate: { type: 'number' }, vat_amount: { type: 'integer' },
            final_amount: { type: 'integer', description: 'Số tiền phải thu' },
            billable_count: { type: 'integer' }, pending_count: { type: 'integer' },
            pending_amount: { type: 'integer', description: 'Tiền món chờ duyệt, CHƯA tính' },
            can_checkout: { type: 'boolean' }, blocked_reason: { type: 'string', nullable: true },
          } }),
          404: errorResponse('Đơn không tồn tại'),
        },
      },
    },

    // ─── guest-access (công khai) ───────────────────────────────────────────
    '/api/public/table/{qrKey}': {
      get: { tags: ['guest-access'], summary: 'Thông tin bàn từ mã QR', security: [],
        parameters: [{ name: 'qrKey', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: okResponse('Thông tin bàn') } },
    },
    '/api/public/session/{qrKey}': {
      post: {
        tags: ['guest-access'], summary: 'Khách quét QR: mở phiên gọi món', security: [],
        parameters: [{ name: 'qrKey', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: {
          display_name: { type: 'string', description: 'Không bắt buộc' },
          phone: { type: 'string', description: 'Không bắt buộc' },
        } } } } },
        responses: { 201: okResponse('Đã mở phiên', { type: 'object', properties: {
          token: { type: 'string', description: 'Lưu vào localStorage, gửi qua header X-Guest-Token' },
          session: ref('GuestSession'),
        } }) },
      },
    },
    '/api/public/menu': {
      get: { tags: ['guest-access'], summary: 'Thực đơn cho khách', security: guestAuth,
        responses: { 200: okResponse('Thực đơn') } },
    },
    '/api/public/orders': {
      post: {
        tags: ['guest-access'], summary: 'Khách gửi món', security: guestAuth,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object',
          required: ['items'],
          properties: {
            items: { type: 'array', items: { type: 'object',
              required: ['menu_item_id', 'quantity'],
              properties: {
                menu_item_id: { type: 'string', format: 'uuid' },
                quantity: { type: 'integer', minimum: 1 },
                notes: { type: 'string' },
              } } },
            note: { type: 'string' },
          } } } } },
        responses: { 201: okResponse('Đã gửi yêu cầu', ref('GuestRequest')) },
      },
      get: {
        tags: ['guest-access'],
        summary: 'LỊCH SỬ ĐẶT MÓN CỦA KHÁCH ("Đơn của tôi")',
        description: 'Trả về toàn bộ các lần khách bấm "Gửi", kèm trạng thái xác nhận của từng món.',
        security: guestAuth,
        responses: { 200: okResponse('Lịch sử đơn', ref('GuestOrderHistory')) },
      },
    },
    '/api/guest-requests/pending': {
      get: { tags: ['guest-access'], summary: 'Hàng đợi yêu cầu khách chờ duyệt (nhân viên)', security: bearer,
        responses: { 200: okResponse('Danh sách', { type: 'array', items: ref('GuestRequest') }) } },
    },

    // ─── analytics & auditing ───────────────────────────────────────────────
    '/api/stats/overview': {
      get: { tags: ['analytics'], summary: 'Tổng quan doanh thu', security: bearer,
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
        ],
        responses: { 200: okResponse('Số liệu tổng quan') } },
    },
    '/api/stats/daily': {
      get: { tags: ['analytics'], summary: 'Doanh thu theo ngày', security: bearer,
        parameters: [{ name: 'days', in: 'query', schema: { type: 'integer', default: 14, maximum: 90 } }],
        responses: { 200: okResponse('Chuỗi thời gian') } },
    },
    '/api/logs': {
      get: { tags: ['auditing'], summary: 'Nhật ký hoạt động (admin)', security: bearer,
        responses: { 200: okResponse('Danh sách nhật ký') } },
    },

    // ─── kitchen (3.1) ──────────────────────────────────────────────────────
    '/api/kitchen/board': {
      get: { tags: ['kitchen'], summary: 'Màn hình bếp: phiếu chờ nấu / đang nấu / vừa ra món + tổng hợp theo món', security: bearer,
        parameters: [{ name: 'recent_minutes', in: 'query', schema: { type: 'integer', default: 10 } }],
        responses: { 200: okResponse('Bảng bếp') } },
    },
    '/api/kitchen/orders/{orderId}/items/{itemId}/{action}': {
      post: { tags: ['kitchen'], summary: 'Bắt đầu nấu (start) / trả về chờ (undo) / ra món (done) một món', security: bearer,
        parameters: [
          { name: 'orderId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'itemId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'action', in: 'path', required: true, schema: { type: 'string', enum: ['start', 'undo', 'done'] } },
        ],
        responses: { 200: okResponse('Đã cập nhật'), 409: errorResponse('Chuyển trạng thái không hợp lệ') } },
    },
    '/api/kitchen/orders/{orderId}/bulk': {
      post: { tags: ['kitchen'], summary: 'Nấu / ra món cả phiếu', security: bearer,
        parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['action'],
          properties: { action: { type: 'string', enum: ['start', 'done'] } } } } } },
        responses: { 200: okResponse('Kết quả từng món') } },
    },

    // ─── payment-gateway (3.1) ──────────────────────────────────────────────
    '/api/payments/gateways': {
      get: { tags: ['payment-gateway'], summary: 'Cổng nào đang bật, thiếu biến môi trường nào', security: bearer,
        responses: { 200: okResponse('Danh sách cổng') } },
    },
    '/api/payments': {
      post: { tags: ['payment-gateway'], summary: 'Tạo giao dịch online cho một đơn → URL thanh toán + dữ liệu QR', security: bearer,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['order_id', 'provider'],
          properties: {
            order_id: { type: 'string', format: 'uuid' },
            provider: { type: 'string', enum: ['vnpay', 'momo', 'mock'] },
            customer_phone: { type: 'string' }, redeem_points: { type: 'integer' },
          } } } } },
        responses: { 201: okResponse('Giao dịch chờ thanh toán'), 503: errorResponse('Cổng chưa được cấu hình') } },
      get: { tags: ['payment-gateway'], summary: 'Danh sách giao dịch (lọc status)', security: bearer,
        responses: { 200: okResponse('Danh sách') } },
    },
    '/api/payments/vnpay/ipn': {
      get: { tags: ['payment-gateway'], summary: 'IPN của VNPay (máy chủ VNPay gọi). Trả {RspCode, Message}', security: [],
        description: '00 thành công · 01 không thấy giao dịch · 02 đã xử lý · 04 sai số tiền · 97 sai chữ ký · 99 lỗi khác',
        responses: { 200: { description: 'Luôn 200 theo đặc tả VNPay' } } },
    },
    '/api/payments/momo/ipn': {
      post: { tags: ['payment-gateway'], summary: 'IPN của MoMo (máy chủ MoMo gọi)', security: [],
        responses: { 204: { description: 'Đã nhận' } } },
    },
    '/api/payments/public/status/{ref}': {
      get: { tags: ['payment-gateway'], summary: 'Trạng thái giao dịch cho trang kết quả của khách (không lộ dữ liệu nội bộ)', security: [],
        parameters: [{ name: 'ref', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: okResponse('Trạng thái'), 404: errorResponse('Không có giao dịch') } },
    },

    // ─── reservation (3.1) ──────────────────────────────────────────────────
    '/api/reservations/public/availability': {
      get: { tags: ['reservation'], summary: 'Khung giờ còn bàn trong ngày', security: [],
        parameters: [
          { name: 'date', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'party_size', in: 'query', schema: { type: 'integer', default: 2 } },
        ],
        responses: { 200: okResponse('Danh sách khung giờ') } },
    },
    '/api/reservations/public': {
      post: { tags: ['reservation'], summary: 'Khách đặt bàn online (chờ nhà hàng xác nhận)', security: [],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object',
          required: ['customer_name', 'phone', 'party_size', 'reserved_at'],
          properties: {
            customer_name: { type: 'string' }, phone: { type: 'string' },
            party_size: { type: 'integer' }, reserved_at: { type: 'string', format: 'date-time' }, note: { type: 'string' },
          } } } } },
        responses: { 201: okResponse('Mã đặt bàn'), 409: errorResponse('Hết bàn / trùng giờ') } },
    },
    '/api/reservations/public/{code}': {
      get: { tags: ['reservation'], summary: 'Tra cứu lượt đặt bằng mã + SĐT', security: [],
        parameters: [
          { name: 'code', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'phone', in: 'query', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: okResponse('Lượt đặt'), 404: errorResponse('Không tìm thấy') } },
    },
    '/api/reservations': {
      get: { tags: ['reservation'], summary: 'Danh sách lượt đặt theo ngày (nhân viên)', security: bearer,
        responses: { 200: okResponse('Danh sách') } },
      post: { tags: ['reservation'], summary: 'Ghi nhận đặt bàn qua điện thoại (xác nhận ngay)', security: bearer,
        responses: { 201: okResponse('Đã ghi nhận') } },
    },
    '/api/reservations/{id}/status': {
      post: { tags: ['reservation'], summary: 'Xác nhận / khách tới / hoàn tất / huỷ / không đến', security: bearer,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: okResponse('Đã cập nhật'), 409: errorResponse('Chuyển trạng thái không hợp lệ') } },
    },

    // ─── inventory (3.1) ────────────────────────────────────────────────────
    '/api/inventory/ingredients': {
      get: { tags: ['inventory'], summary: 'Nguyên liệu + mức tồn (ok/low/out)', security: bearer,
        responses: { 200: okResponse('Danh sách') } },
      post: { tags: ['inventory'], summary: 'Thêm nguyên liệu (admin)', security: bearer,
        responses: { 201: okResponse('Đã thêm') } },
    },
    '/api/inventory/ingredients/{id}/{op}': {
      post: { tags: ['inventory'], summary: 'Nhập hàng (stock-in) / báo huỷ (waste) / kiểm kê (stocktake)', security: bearer,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'op', in: 'path', required: true, schema: { type: 'string', enum: ['stock-in', 'waste', 'stocktake'] } },
        ],
        responses: { 200: okResponse('Đã ghi sổ kho') } },
    },
    '/api/inventory/recipes/{menuItemId}': {
      put: { tags: ['inventory'], summary: 'Đặt định mức nguyên liệu cho 1 phần món (admin)', security: bearer,
        parameters: [{ name: 'menuItemId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: okResponse('Định mức mới') } },
    },
    '/api/inventory/menu-availability': {
      get: { tags: ['inventory'], summary: 'Mỗi món còn làm được bao nhiêu phần', security: bearer,
        responses: { 200: okResponse('Danh sách') } },
    },

    // ─── loyalty (3.1) ──────────────────────────────────────────────────────
    '/api/loyalty/lookup': {
      get: { tags: ['loyalty'], summary: 'Tra điểm theo SĐT, số điểm tối đa được đổi cho tiền hàng', security: bearer,
        parameters: [
          { name: 'phone', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'subtotal', in: 'query', schema: { type: 'number' } },
        ],
        responses: { 200: okResponse('Thành viên (hoặc null)') } },
    },
    '/api/loyalty/members': {
      get: { tags: ['loyalty'], summary: 'Danh sách thành viên', security: bearer, responses: { 200: okResponse('Danh sách') } },
      post: { tags: ['loyalty'], summary: 'Đăng ký thành viên', security: bearer, responses: { 201: okResponse('Thành viên') } },
    },
    '/api/loyalty/members/{id}/adjust': {
      post: { tags: ['loyalty'], summary: 'Điều chỉnh điểm thủ công, bắt buộc lý do (admin)', security: bearer,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: okResponse('Số dư mới') } },
    },

    // ─── vận hành ───────────────────────────────────────────────────────────
    '/api/health': {
      get: { tags: ['platform'], summary: 'Kiểm tra sức khoẻ hệ thống', security: [],
        responses: { 200: okResponse('Bình thường'), 503: errorResponse('Suy giảm') } },
    },
    '/api/architecture': {
      get: { tags: ['platform'], summary: 'Bản đồ module & phụ thuộc (tự sinh)', security: [],
        responses: { 200: okResponse('Mô tả kiến trúc') } },
    },
  };
}

/** @param {{describe:Function}} registry Module Registry để sinh danh sách tag */
function build(registry) {
  const described = registry?.describe?.() || { modules: [] };
  const tags = [
    ...described.modules.map((m) => ({
      name: m.name,
      description: `${m.description} — sở hữu bảng: ${m.owns.join(', ') || 'không'}`,
    })),
    { name: 'platform', description: 'Endpoint vận hành: sức khoẻ, kiến trúc, tài liệu' },
  ];

  return {
    openapi: '3.0.3',
    info: {
      title: `${config.appName} API`,
      version: config.appVersion,
      description: [
        '## Kiến trúc Modular Monolith',
        '',
        'Hệ thống gồm các module nghiệp vụ độc lập, mỗi module sở hữu bảng CSDL riêng và',
        'chỉ giao tiếp với nhau qua **contract** (gọi hàm) hoặc **event bus** (sự kiện).',
        'Xem bản đồ phụ thuộc thực tế tại `GET /api/architecture`.',
        '',
        '## Hai loại xác thực',
        '',
        '| Loại | Header | Dành cho |',
        '|---|---|---|',
        '| `bearerAuth` | `Authorization: Bearer <access token>` | Nhân viên (admin / thu ngân / phục vụ) |',
        '| `guestToken` | `X-Guest-Token: <guest token>` | Khách quét mã QR tại bàn |',
        '',
        '## Định dạng phản hồi',
        '',
        '```json',
        '{ "success": true,  "data": …, "message": "", "meta": {…} }',
        '{ "success": false, "message": "…", "error": { "code": "…", "details": … } }',
        '```',
        '',
        'Mọi số tiền là **số nguyên đồng (VND)**.',
      ].join('\n'),
      contact: { name: 'RestoManager' },
    },
    servers: [
      { url: '/', description: 'Máy chủ hiện tại' },
      { url: 'http://localhost:8080', description: 'Phát triển cục bộ (qua Nginx)' },
    ],
    tags,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        guestToken: { type: 'apiKey', in: 'header', name: 'X-Guest-Token' },
      },
      schemas: SCHEMAS,
    },
    security: [{ bearerAuth: [] }],
    paths: buildPaths(),
  };
}

module.exports = { build };
