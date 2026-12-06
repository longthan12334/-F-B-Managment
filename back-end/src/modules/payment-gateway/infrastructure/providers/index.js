// =============================================================================
//  MODULE payment-gateway · INFRASTRUCTURE — Adapter cho từng cổng thanh toán
// -----------------------------------------------------------------------------
//  Cùng một giao diện cho mọi cổng (mẫu Port & Adapter, giống lớp lưu trữ ảnh):
//
//    isEnabled()                         → đủ cấu hình chưa
//    createPayment(txn, ctx)             → { pay_url, qr_data, provider_payload? }
//    parseCallback(params)               → { valid, txn_ref, success, amount,
//                                            provider_txn_id, message }
//
//  Thêm ZaloPay sau này = thêm một adapter, không sửa use-case.
// =============================================================================
const { config } = require('../../../../shared/config');
const domain = require('../../domain/payment');

const api = () => config.payment.publicApiUrl;

// ─── VNPay ──────────────────────────────────────────────────────────────────
const vnpay = {
  name: 'vnpay',
  label: 'VNPay',
  isEnabled: () => Boolean(config.payment.vnpay.tmnCode && config.payment.vnpay.hashSecret),
  missing: () => ['VNPAY_TMN_CODE', 'VNPAY_HASH_SECRET'].filter((k) =>
    !config.payment.vnpay[k === 'VNPAY_TMN_CODE' ? 'tmnCode' : 'hashSecret']),

  async createPayment(txn, { ip }) {
    const { tmnCode, hashSecret, payUrl } = config.payment.vnpay;
    const params = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: tmnCode,
      vnp_Locale: 'vn',
      vnp_CurrCode: 'VND',
      vnp_TxnRef: txn.txn_ref,
      // Không dấu, không ký tự đặc biệt — khuyến nghị của VNPay
      vnp_OrderInfo: `Thanh toan don ${txn.order_code}`,
      vnp_OrderType: 'other',
      vnp_Amount: Math.round(Number(txn.amount)) * 100,
      vnp_ReturnUrl: `${api()}/api/payments/vnpay/return`,
      vnp_IpAddr: (ip || '127.0.0.1').replace('::ffff:', ''),
      vnp_CreateDate: domain.vnpDate(txn.created_at || new Date()),
      vnp_ExpireDate: domain.vnpDate(txn.expires_at),
    };
    const signData = domain.vnpSignData(params);
    const hash = domain.vnpSign(params, hashSecret);
    const url = `${payUrl}?${signData}&vnp_SecureHash=${hash}`;
    return { pay_url: url, qr_data: url };
  },

  parseCallback(q) {
    const valid = domain.vnpVerify(q, config.payment.vnpay.hashSecret);
    return {
      valid,
      txn_ref: q.vnp_TxnRef,
      success: q.vnp_ResponseCode === '00' && (q.vnp_TransactionStatus === undefined || q.vnp_TransactionStatus === '00'),
      amount: Math.round(Number(q.vnp_Amount || 0) / 100),
      provider_txn_id: q.vnp_TransactionNo || null,
      message: q.vnp_ResponseCode === '24' ? 'Khách huỷ giao dịch' : `Mã phản hồi VNPay ${q.vnp_ResponseCode}`,
      tmn_ok: q.vnp_TmnCode === config.payment.vnpay.tmnCode,
    };
  },
};

// ─── MoMo ───────────────────────────────────────────────────────────────────
const momo = {
  name: 'momo',
  label: 'MoMo',
  isEnabled: () => Boolean(config.payment.momo.partnerCode && config.payment.momo.accessKey && config.payment.momo.secretKey),
  missing: () => [['MOMO_PARTNER_CODE', 'partnerCode'], ['MOMO_ACCESS_KEY', 'accessKey'], ['MOMO_SECRET_KEY', 'secretKey']]
    .filter(([, k]) => !config.payment.momo[k]).map(([n]) => n),

  async createPayment(txn) {
    const { partnerCode, accessKey, secretKey, endpoint, requestType } = config.payment.momo;
    const data = {
      partnerCode,
      accessKey,
      requestId: `${txn.txn_ref}-${Date.now()}`,
      amount: String(Math.round(Number(txn.amount))),
      orderId: txn.txn_ref,
      orderInfo: `Thanh toan don ${txn.order_code}`,
      redirectUrl: `${api()}/api/payments/momo/return`,
      ipnUrl: `${api()}/api/payments/momo/ipn`,
      requestType,
      extraData: '',
    };
    const body = {
      partnerCode, requestId: data.requestId, amount: Number(data.amount), orderId: data.orderId,
      orderInfo: data.orderInfo, redirectUrl: data.redirectUrl, ipnUrl: data.ipnUrl,
      requestType, extraData: '', lang: 'vi', autoCapture: true,
      signature: domain.momoSignCreate(data, secretKey),
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let json;
    try {
      const res = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: ctrl.signal,
      });
      json = await res.json().catch(() => ({}));
    } catch (err) {
      const e = new Error(`Không kết nối được MoMo: ${err.name === 'AbortError' ? 'quá thời gian chờ' : err.message}`);
      e.status = 502; e.code = 'PAYMENT_PROVIDER_UNAVAILABLE';
      throw e;
    } finally { clearTimeout(timer); }

    if (Number(json.resultCode) !== 0 || !json.payUrl) {
      const e = new Error(`MoMo từ chối tạo giao dịch: ${json.message || 'không rõ lý do'} (mã ${json.resultCode})`);
      e.status = 502; e.code = 'PAYMENT_PROVIDER_REJECTED';
      throw e;
    }
    return { pay_url: json.payUrl, qr_data: json.qrCodeUrl || json.payUrl, provider_payload: { deeplink: json.deeplink } };
  },

  parseCallback(d) {
    const valid = domain.momoVerifyResult(d, config.payment.momo);
    return {
      valid,
      txn_ref: d.orderId,
      success: Number(d.resultCode) === 0,
      amount: Math.round(Number(d.amount || 0)),
      provider_txn_id: d.transId ? String(d.transId) : null,
      message: d.message || `Mã kết quả MoMo ${d.resultCode}`,
      tmn_ok: d.partnerCode === config.payment.momo.partnerCode,
    };
  },
};

// ─── Cổng giả lập (chỉ môi trường phát triển) ───────────────────────────────
const mock = {
  name: 'mock',
  label: 'Cổng giả lập (demo)',
  isEnabled: () => config.payment.mockEnabled,
  missing: () => ['PAYMENT_MOCK_ENABLED=true (chỉ khi NODE_ENV khác production)'],
  async createPayment(txn) {
    const url = `${api()}/api/payments/mock/${txn.txn_ref}`;
    return { pay_url: url, qr_data: url };
  },
  parseCallback(d) {
    return {
      valid: config.payment.mockEnabled,
      txn_ref: d.txn_ref,
      success: d.result === 'success',
      amount: Math.round(Number(d.amount || 0)),
      provider_txn_id: `MOCK-${Date.now()}`,
      message: d.result === 'success' ? 'Giả lập thành công' : 'Khách huỷ (giả lập)',
      tmn_ok: true,
    };
  },
};

const ADAPTERS = { vnpay, momo, mock };

function adapterFor(provider) {
  domain.assertProvider(provider);
  return ADAPTERS[provider];
}

/** Danh sách cổng và trạng thái bật/tắt — màn hình thu ngân chỉ hiện cổng đã bật. */
function describe() {
  return Object.values(ADAPTERS).map((a) => ({
    provider: a.name, label: a.label, enabled: a.isEnabled(), missing: a.isEnabled() ? [] : a.missing(),
  }));
}

module.exports = { adapterFor, describe, ADAPTERS };
