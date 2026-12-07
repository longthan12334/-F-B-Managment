// =============================================================================
//  CashierDetail — chi tiết bàn cho thu ngân
//  - Xem order đang mở, sửa số lượng/xoá món chưa vào bếp, huỷ món đã nấu/đã ra (kèm lý do)
//  - Thanh toán: chọn phương thức + nhập tiền + xác nhận
//  - Realtime: cập nhật khi waiter thêm món
// =============================================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus, Minus, Trash2, ArrowLeft, ChevronRight, X,
         CreditCard, Banknote, QrCode, Smartphone, Gift, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import QRCode from 'qrcode';
import { Api, fmt } from '../api/client';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/Confirm';
import { useSocket } from '../hooks/useSocket';

// Tiền KHÔNG tính ở đây: mọi con số lấy từ POST /api/invoices/preview, cùng công
// thức với lúc lập hoá đơn (chỉ món confirmed/served, thuế suất của server) — T12-H2.
const ITEM_STATUS = {
  pending_confirm: { label: 'Chờ xác nhận', cls: 'bg-amber-100 text-amber-800' },
  confirmed:       { label: 'Đã xác nhận',  cls: 'bg-emerald-100 text-emerald-800' },
  cooking:         { label: 'Bếp đang nấu', cls: 'bg-orange-100 text-orange-800' },
  served:          { label: 'Đã phục vụ',   cls: 'bg-teal-100 text-teal-800' },
  rejected:        { label: 'Từ chối',      cls: 'bg-red-100 text-red-700' },
  cancelled:       { label: 'Đã huỷ',       cls: 'bg-slate-100 text-slate-600' },
};
const BILLABLE = ['confirmed', 'cooking', 'served'];
// Server chỉ cho sửa/xoá món CHƯA vào bếp; món đang nấu/đã ra thì "Huỷ món" kèm lý do (T12-H4)
const EDITABLE = ['pending_confirm', 'confirmed'];
const CANCELLABLE = ['cooking', 'served'];
const QUICK_REASONS = ['Khách đổi món', 'Món lỗi / không đạt', 'Nhập nhầm', 'Hết nguyên liệu'];

const PAY_METHODS = [
  { key: 'cash',     label: 'Tiền mặt',     icon: Banknote },
  { key: 'transfer', label: 'Chuyển khoản', icon: QrCode },
  { key: 'card',     label: 'Quẹt thẻ',     icon: CreditCard },
];

export default function CashierDetail() {
  const { code } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();

  const [table, setTable] = useState(null);
  const [order, setOrder] = useState(null);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  // Ảnh chụp {table, order, preview} lúc mở hộp thanh toán: hộp không phụ thuộc
  // vào lần tải lại của trang (đơn đóng → preview null) nên hoá đơn vẫn hiện.
  const [checkout, setCheckout] = useState(null);
  const showCheckout = Boolean(checkout);
  const [cancelling, setCancelling] = useState(null); // món đang mở hộp "Huỷ món"

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const tables = await Api.listTables({ with_status: 'true' });
      const t = tables.find(x => String(x.code) === code);
      if (!t) {
        toast.err('Không tìm thấy bàn', `Bàn ${code} không tồn tại`);
        navigate('/cashier/tables');
        return;
      }
      setTable(t);
      let o = null;
      try { o = await Api.getOpenOrderForTable(t.id); } catch { o = null; }
      setOrder(o);
      setPreview(o?.items?.length ? await Api.previewCheckout(o.id).catch(() => null) : null);
    } catch (e) {
      toast.err('Lỗi tải dữ liệu', e.message);
    } finally { setLoading(false); }
  }, [code, navigate, toast]);

  const checkoutOpen = useRef(false);
  checkoutOpen.current = showCheckout;
  useEffect(() => { if (!checkoutOpen.current) load(); }, [load]);

  // Khi hộp thanh toán đang mở thì KHÔNG tải lại: tải lại làm mất hộp thoại (và
  // hoá đơn vừa lập) ngay lúc tiền online về. Đóng hộp thoại sẽ tải lại sau.
  const live = () => { if (!checkoutOpen.current) load(); };
  useSocket({
    'orders:changed':  live,
    'order:updated':   live,
    'order:created':   live,
    'order:cancelled': live,
    // Chỉ rời trang khi hoá đơn là của CHÍNH bàn này (quầy khác thanh toán bàn
    // khác thì không liên quan).
    'invoice:created': (p) => {
      if (checkoutOpen.current) return;
      if (p?.table_id === table?.id || (order && p?.order_id === order.id)) navigate('/cashier/tables');
    },
    'tables:changed':  live,
  });

  const items = order?.items || [];

  const inc = async (it) => {
    try { await Api.updateOrderItem(order.id, it.id, { quantity: it.quantity + 1 }); load(); }
    catch (e) { toast.err('Không tăng được', e.message); }
  };
  const dec = async (it) => {
    try {
      if (it.quantity <= 1) await Api.removeOrderItem(order.id, it.id);
      else await Api.updateOrderItem(order.id, it.id, { quantity: it.quantity - 1 });
      load();
    } catch (e) { toast.err('Không giảm được', e.message); }
  };
  const del = async (it) => {
    const ok = await confirm({
      title: `Xoá "${it.item_name}"?`,
      message: 'Món sẽ bị gỡ khỏi đơn.',
      okText: 'Xoá', danger: true,
    });
    if (!ok) return;
    try { await Api.removeOrderItem(order.id, it.id); load(); toast.ok('Đã xoá món'); }
    catch (e) { toast.err('Lỗi xoá món', e.message); }
  };

  if (loading && !table) {
    return <div className="p-8 text-center text-muted">Đang tải…</div>;
  }
  if (!table) return null;

  return (
    <div className="max-w-3xl mx-auto px-4 py-4">
      <button onClick={() => navigate('/cashier/tables')}
        className="flex items-center gap-1 text-sm text-muted hover:text-on-surface mb-3">
        <ArrowLeft className="w-4 h-4" /> Quay lại sơ đồ bàn
      </button>

      <div className="card p-4 mb-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold">Bàn {table.code}</h1>
            <p className="text-sm text-muted">{table.zone || '–'} · {table.capacity || '?'} chỗ</p>
          </div>
          <span className={
            'px-3 py-1 rounded-full text-xs font-bold uppercase ' +
            (table.status === 'busy' ? 'pill-busy' : table.status === 'pay' ? 'pill-pay' : 'pill-empty')
          }>{table.status || 'empty'}</span>
        </div>
      </div>

      {!order || items.length === 0 ? (
        <div className="card p-8 text-center">
          <p className="text-muted mb-4">Bàn chưa có món nào.</p>
          <button onClick={() => navigate('/waiter/menu/' + encodeURIComponent(table.code))}
            className="btn-primary">
            <Plus className="w-4 h-4" /> Thêm món
          </button>
        </div>
      ) : (
        <>
          <button onClick={() => navigate('/waiter/menu/' + encodeURIComponent(table.code))}
            className="btn-primary w-full mb-3">
            <Plus className="w-4 h-4" /> Thêm món vào đơn
          </button>

          <div className="card overflow-hidden">
            <div className="px-4 py-3 bg-surface-low border-b border-border-soft flex justify-between items-center">
              <span className="text-xs font-mono font-bold text-on-surface-variant">{order.code}</span>
              <span className="text-xs text-muted">
                {new Date(order.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            {items.map((it, idx) => {
              const st = ITEM_STATUS[it.status] || { label: it.status, cls: 'bg-slate-100 text-slate-600' };
              const billable = BILLABLE.includes(it.status);
              return (
              <div key={it.id}
                className={'px-4 py-3 flex items-center gap-3 ' + (idx > 0 ? 'border-t border-border-soft' : '')}>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={'font-semibold truncate ' + (billable ? 'text-on-surface' : 'text-muted line-through')}>
                      {it.item_name}
                    </span>
                    <span className={'shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold ' + st.cls}>{st.label}</span>
                  </div>
                  <div className="text-xs text-muted mt-0.5">
                    {fmt(it.price)} × {it.quantity} ={' '}
                    <span className={billable ? 'text-primary font-bold' : 'line-through'}>{fmt(it.total_price)}</span>
                    {!billable && <span className="ml-1">(không tính tiền)</span>}
                  </div>
                  {it.status === 'cancelled' && it.reject_reason && (
                    <div className="text-xs text-muted mt-0.5 truncate">Lý do huỷ: {it.reject_reason}</div>
                  )}
                </div>
                {EDITABLE.includes(it.status) && (
                <div className="flex items-center gap-1">
                  <IconBtn onClick={() => dec(it)} aria="Giảm"><Minus className="w-4 h-4" /></IconBtn>
                  <span className="w-7 text-center font-bold">{it.quantity}</span>
                  <IconBtn onClick={() => inc(it)} aria="Tăng" primary><Plus className="w-4 h-4" /></IconBtn>
                  <IconBtn onClick={() => del(it)} aria="Xoá" danger><Trash2 className="w-4 h-4" /></IconBtn>
                </div>
                )}
                {CANCELLABLE.includes(it.status) && (
                  <div className="flex items-center gap-2">
                    <span className="w-7 text-center font-bold">{it.quantity}</span>
                    <button onClick={() => setCancelling(it)}
                      className="px-3 h-8 rounded-full text-xs font-semibold bg-red-50 text-red-600 hover:bg-red-100">
                      Huỷ món
                    </button>
                  </div>
                )}
              </div>
              );
            })}
          </div>

          {/* Totals — số do server tính (POST /api/invoices/preview) */}
          <div className="card p-4 mt-4">
            {!preview ? (
              <div className="text-sm text-muted text-center py-2">Đang tính tiền…</div>
            ) : (
              <>
                <Row label={`Tạm tính (${preview.billable_count} món được tính)`} value={fmt(preview.total_amount)} />
                <Row label={`VAT (${preview.vat_rate}%)`} value={fmt(preview.vat_amount)} />
                <Row label="Tổng cộng" value={fmt(preview.final_amount)} bold big />
                {preview.pending_count > 0 && (
                  <div className="text-xs text-amber-800 mt-2">
                    Chưa tính {preview.pending_count} món chờ xác nhận ({fmt(preview.pending_amount)}).
                  </div>
                )}
                {!preview.can_checkout && (
                  <div className="mt-3 text-sm text-red-700 bg-red-50 px-3 py-2 rounded-lg">
                    {preview.blocked_reason}
                    {preview.pending_count > 0 && (
                      <button onClick={() => navigate('/cashier/guest-requests')}
                        className="block mt-1 font-semibold underline">Mở danh sách món chờ duyệt</button>
                    )}
                  </div>
                )}
              </>
            )}
            <button onClick={() => setCheckout({ table, order, preview })}
              disabled={!preview?.can_checkout}
              className="btn-primary w-full mt-3 h-12 text-base disabled:opacity-50 disabled:cursor-not-allowed">
              Thanh toán <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </>
      )}

      {checkout && (
        <CheckoutModal
          table={checkout.table} order={checkout.order} preview={checkout.preview}
          onClose={() => { setCheckout(null); load(); }}
          onDone={() => { setCheckout(null); navigate('/cashier/tables'); }}
        />
      )}

      {cancelling && order && (
        <CancelItemDialog
          order={order} item={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => { setCancelling(null); load(); }}
        />
      )}
    </div>
  );
}

/**
 * Huỷ món đã nấu/đã ra. Bắt buộc lý do (server từ chối nếu dưới 3 ký tự); món
 * không bị xoá mà chuyển sang "Đã huỷ", lưu lý do và người huỷ để đối soát.
 */
function CancelItemDialog({ order, item, onClose, onDone }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = reason.trim().length >= 3;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await Api.cancelOrderItem(order.id, item.id, reason.trim());
      toast.ok('Đã huỷ món', `${item.item_name} × ${item.quantity}`);
      onDone();
    } catch (e) {
      toast.err('Không huỷ được món', e.message);
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={busy ? undefined : onClose}>
      <div className="bg-white w-full sm:max-w-md sm:rounded-2xl rounded-t-2xl shadow-xl"
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="cancel-item-title">
        <div className="border-b border-border-soft px-4 py-3 flex items-start justify-between">
          <div>
            <h2 id="cancel-item-title" className="font-bold">Huỷ món "{item.item_name}"</h2>
            <p className="text-xs text-muted mt-0.5">
              {item.quantity} × {fmt(item.price)} — trừ {fmt(item.total_price)} khỏi đơn
            </p>
          </div>
          <button onClick={onClose} disabled={busy} aria-label="Đóng"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-surface-container">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4">
          <label htmlFor="cancel-item-reason" className="text-sm font-semibold">Lý do huỷ</label>
          <div className="flex flex-wrap gap-2 mt-2">
            {QUICK_REASONS.map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)}
                className={'px-3 py-1 rounded-full text-xs border ' +
                  (reason === r ? 'border-primary bg-primary/10 text-primary' : 'border-border-soft text-on-surface-variant')}>
                {r}
              </button>
            ))}
          </div>
          <textarea id="cancel-item-reason" value={reason} maxLength={255} rows={3} autoFocus
            onChange={(e) => setReason(e.target.value)}
            placeholder="Ghi rõ lý do (tối thiểu 3 ký tự)"
            className="mt-3 w-full rounded-lg border border-border-soft px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40" />
          <p className="text-xs text-muted mt-1">Món được giữ lại trong đơn với trạng thái "Đã huỷ" và không tính tiền.</p>
        </div>
        <div className="px-4 pb-4 flex gap-2">
          <button onClick={onClose} disabled={busy} className="flex-1 h-11 rounded-xl bg-surface-container font-semibold">
            Quay lại
          </button>
          <button onClick={submit} disabled={!valid || busy}
            className="flex-1 h-11 rounded-xl bg-red-600 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Huỷ món
          </button>
        </div>
      </div>
    </div>
  );
}

function IconBtn({ children, onClick, aria, primary, danger }) {
  return (
    <button onClick={onClick} aria-label={aria}
      className={
        'w-8 h-8 rounded-full flex items-center justify-center transition ' +
        (primary ? 'bg-primary text-white hover:bg-primary-dark'
         : danger ? 'bg-red-50 text-red-600 hover:bg-red-100'
         : 'bg-surface-container text-on-surface hover:bg-surface-high')
      }>{children}</button>
  );
}

function Row({ label, value, bold, big }) {
  return (
    <div className={'flex justify-between py-1 ' + (bold ? 'border-t border-border-soft pt-2 mt-1' : '')}>
      <span className={(bold ? 'font-bold' : 'text-muted text-sm')}>{label}</span>
      <span className={(bold ? 'font-bold ' : '') + (big ? 'text-lg text-primary' : '')}>{value}</span>
    </div>
  );
}

// ─── Checkout modal ───────────────────────────────────────────────────────
//  Ba phần:
//   1. Khách thân thiết: nhập SĐT → tra điểm → chọn số điểm đổi. Server xem
//      trước lại (POST /invoices/preview) nên tiền giảm luôn khớp hoá đơn.
//   2. Thu tại quầy (tiền mặt / chuyển khoản / thẻ) — như trước.
//   3. Thanh toán online: tạo giao dịch VNPay/MoMo → hiện mã QR → tiền về thì
//      server tự lập hoá đơn, màn hình nhận "payment:updated" và hiện hoá đơn.
function CheckoutModal({ table, order, preview: basePreview, onClose, onDone }) {
  const toast = useToast();
  const [phone, setPhone] = useState('');
  const [member, setMember] = useState(null);      // kết quả tra cứu
  const [redeem, setRedeem] = useState(0);
  const [preview, setPreview] = useState(basePreview);
  const [method, setMethod] = useState('cash');
  const [paid, setPaid] = useState(String(basePreview.final_amount));
  const [busy, setBusy] = useState(false);
  const [invoice, setInvoice] = useState(null);
  const [gateways, setGateways] = useState([]);
  const [payment, setPayment] = useState(null);    // giao dịch online đang chờ
  const [qrImg, setQrImg] = useState('');

  const total = preview.final_amount;
  const loyaltyArgs = phone.trim() ? { customer_phone: phone.trim(), redeem_points: Number(redeem) || 0 } : {};

  useEffect(() => {
    Api.paymentGateways().then((g) => setGateways((g || []).filter((x) => x.enabled))).catch(() => setGateways([]));
  }, []);

  // Mỗi khi đổi SĐT / số điểm → server tính lại số tiền (không tự trừ ở client)
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const p = await Api.previewCheckout(order.id, loyaltyArgs);
        if (!alive) return;
        setPreview(p);
        setPaid(String(p.final_amount));
      } catch { /* giữ số cũ */ }
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, redeem, order.id]);

  const lookup = async () => {
    if (!phone.trim()) return;
    try {
      const r = await Api.loyaltyLookup(phone.trim(), preview.total_amount);
      setMember(r);
      setPhone(r.phone);
      setRedeem(0);
      if (!r.member) toast.info('Khách chưa là thành viên', 'Thanh toán xong sẽ tự đăng ký và cộng điểm.');
    } catch (e) { toast.err('Số điện thoại không hợp lệ', e.message); setMember(null); }
  };

  const loyaltyError = preview.loyalty?.error;
  const paidNum = Number(paid) || 0;
  const change = Math.max(0, paidNum - total);
  const quickAmounts = useMemo(
    () => [total, total + 5000, total + 10000, total + 50000, total + 100000, total + 200000],
    [total]
  );

  const onConfirm = async () => {
    if (loyaltyError) { toast.info('Kiểm tra lại điểm', loyaltyError); return; }
    if (paidNum < total) { toast.info('Khách trả chưa đủ', `Còn thiếu ${fmt(total - paidNum)}`); return; }
    setBusy(true);
    try {
      const inv = await Api.checkout(order.id, { payment_method: method, discount: 0, paid_amount: paidNum, ...loyaltyArgs });
      setInvoice(inv);
      toast.ok('Thanh toán thành công', `Hoá đơn ${inv?.code || ''}`);
    } catch (e) {
      toast.err('Thanh toán thất bại', e.message);
    } finally { setBusy(false); }
  };

  // ── Thanh toán online ──────────────────────────────────────────────────
  const startOnline = async (provider) => {
    if (loyaltyError) { toast.info('Kiểm tra lại điểm', loyaltyError); return; }
    setBusy(true);
    try {
      const p = await Api.createPayment({ order_id: order.id, provider, ...loyaltyArgs });
      setPayment(p);
      setQrImg(await QRCode.toDataURL(p.qr_data || p.pay_url, { width: 260, margin: 1 }));
    } catch (e) { toast.err('Không tạo được giao dịch', e.message); }
    finally { setBusy(false); }
  };

  const refreshPayment = useCallback(async () => {
    if (!payment) return;
    try {
      const p = await Api.getPayment(payment.id);
      setPayment((old) => ({ ...old, ...p }));
      if (p.status === 'succeeded' && p.invoice_id) {
        setInvoice(await Api.getInvoice(p.invoice_id));
        toast.ok('Khách đã thanh toán online', `Hoá đơn ${p.invoice_code}`);
      }
    } catch { /* thử lại lần sau */ }
  }, [payment, toast]);

  // Socket báo ngay khi IPN về; thêm vòng hỏi 4 giây/lần phòng khi mất kết nối
  useSocket({ 'payment:updated': (p) => { if (payment && p.payment_id === payment.id) refreshPayment(); } });
  useEffect(() => {
    if (!payment || payment.is_final) return undefined;
    const t = setInterval(refreshPayment, 4000);
    return () => clearInterval(t);
  }, [payment, refreshPayment]);

  const cancelOnline = async () => {
    try { await Api.cancelPayment(payment.id); } catch { /* đã kết thúc */ }
    setPayment(null); setQrImg('');
  };

  if (invoice) {
    return (
      <Modal onClose={onDone} title="Hoá đơn đã lưu" subtitle={invoice.code}>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <KV k="Bàn" v={invoice.table_code} />
            <KV k="Thu ngân" v={invoice.cashier_name} />
            <KV k="PT" v={invoice.payment_label || invoice.payment_method} />
            <KV k="Lúc" v={invoice.check_out_time && new Date(invoice.check_out_time).toLocaleString('vi-VN')} />
            {invoice.customer_phone && <KV k="Khách" v={invoice.customer_phone} />}
            {invoice.payment_ref && <KV k="Mã GD" v={invoice.payment_ref} />}
          </div>
          <div className="border-t border-border-soft pt-2 space-y-1">
            {(invoice.items || []).map((i, idx) => (
              <div key={idx} className="flex justify-between text-sm">
                <span className="flex-1 truncate">{i.item_name}</span>
                <span className="text-muted mx-2">×{i.quantity}</span>
                <span className="font-bold">{fmt(i.total_price)}</span>
              </div>
            ))}
          </div>
          <div className="border-t border-border-soft pt-2">
            <Row label="Tạm tính" value={fmt(invoice.total_amount)} />
            {invoice.discount > 0 && <Row label={invoice.discount_note || 'Giảm giá'} value={'−' + fmt(invoice.discount)} />}
            <Row label="VAT" value={fmt(invoice.vat_amount)} />
            <Row label="Tổng" value={fmt(invoice.final_amount)} bold big />
            <Row label="Khách trả" value={fmt(invoice.paid_amount ?? invoice.final_amount)} />
            <div className="flex justify-between text-sm pt-1">
              <span className="text-muted">Tiền thừa</span>
              <span className="font-bold text-success">{fmt(invoice.change_amount ?? 0)}</span>
            </div>
          </div>
          {invoice.customer_phone && (
            <div className="text-xs text-secondary bg-secondary-container/40 rounded-lg px-3 py-2">
              Điểm thưởng đang được cộng cho {invoice.customer_phone}.
            </div>
          )}
          <button onClick={onDone} className="btn-primary w-full mt-2">Hoàn tất</button>
        </div>
      </Modal>
    );
  }

  if (payment) {
    const failed = ['failed', 'expired', 'cancelled', 'needs_review'].includes(payment.status);
    return (
      <Modal onClose={cancelOnline} title={`Thanh toán ${payment.provider === 'mock' ? 'online (giả lập)' : payment.provider.toUpperCase()}`}
        subtitle={`Mã GD ${payment.txn_ref}`}>
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="text-3xl font-bold text-primary">{fmt(payment.amount)}</div>
          {qrImg && !failed && <img src={qrImg} alt="Mã QR thanh toán" className="w-60 h-60 rounded-xl border border-border-soft" />}
          <a href={payment.pay_url} target="_blank" rel="noreferrer" className="text-sm text-primary underline">
            Mở trang thanh toán trên máy này
          </a>
          <div className={'flex items-center gap-2 text-sm font-semibold px-3 py-2 rounded-lg ' +
            (failed ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800')}>
            {failed ? <AlertTriangle className="w-4 h-4" /> : <Loader2 className="w-4 h-4 animate-spin" />}
            {payment.status_label}
          </div>
          {payment.failure_reason && <div className="text-xs text-muted">{payment.failure_reason}</div>}
          {!failed && (
            <div className="text-xs text-muted">
              Mời khách quét mã bằng app ngân hàng / ví. Màn hình tự chuyển khi tiền về
              {payment.expires_at && <> (hết hạn lúc {new Date(payment.expires_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })})</>}.
            </div>
          )}
          <button onClick={cancelOnline} className="btn-ghost w-full">
            {failed ? 'Quay lại chọn cách thanh toán' : 'Huỷ, thu cách khác'}
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} title={`Thanh toán bàn ${table.code}`}>
      <div className="space-y-4">
        {/* Khách thân thiết */}
        <div className="rounded-xl border border-border-soft p-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-on-surface-variant mb-2">
            <Gift className="w-4 h-4" /> Khách thân thiết (tuỳ chọn)
          </div>
          <div className="flex gap-2">
            <input className="field flex-1" placeholder="Số điện thoại khách" inputMode="tel"
              value={phone} onChange={(e) => { setPhone(e.target.value); setMember(null); setRedeem(0); }}
              onKeyDown={(e) => e.key === 'Enter' && lookup()} />
            <button onClick={lookup} className="btn-ghost text-sm">Tra điểm</button>
          </div>
          {member?.member && (
            <div className="mt-2 text-sm">
              <div>
                <b>{member.member.full_name || 'Khách'}</b> · hạng {member.member.tier_label} ·{' '}
                <b className="text-primary">{member.member.points_balance}</b> điểm
              </div>
              {member.max_redeem_points > 0 && (
                <div className="flex items-center gap-2 mt-2">
                  <span className="text-xs text-muted">Dùng</span>
                  <input type="number" min="0" max={member.max_redeem_points} className="field w-24 py-1"
                    value={redeem} onChange={(e) => setRedeem(Math.max(0, Math.min(member.max_redeem_points, Number(e.target.value) || 0)))} />
                  <span className="text-xs text-muted">/ tối đa {member.max_redeem_points} điểm (1 điểm = {fmt(member.point_value)})</span>
                  <button className="text-xs text-primary underline" onClick={() => setRedeem(member.max_redeem_points)}>Dùng tối đa</button>
                </div>
              )}
            </div>
          )}
          {loyaltyError && <div className="text-xs text-red-700 mt-2">{loyaltyError}</div>}
        </div>

        <div className="card p-3">
          <Row label="Tạm tính" value={fmt(preview.total_amount)} />
          {preview.discount > 0 && <Row label="Giảm nhờ điểm" value={'−' + fmt(preview.discount)} />}
          <Row label={`VAT (${preview.vat_rate}%)`} value={fmt(preview.vat_amount)} />
          <Row label="Cần thanh toán" value={fmt(total)} bold big />
        </div>

        {gateways.length > 0 && (
          <div>
            <div className="text-xs font-semibold text-on-surface-variant mb-2">Thanh toán online (QR tự xác nhận)</div>
            <div className="grid grid-cols-2 gap-2">
              {gateways.map((g) => (
                <button key={g.provider} onClick={() => startOnline(g.provider)} disabled={busy}
                  className="flex items-center gap-2 px-3 py-3 rounded-xl border-2 border-border bg-white hover:border-primary/60 transition">
                  <Smartphone className="w-4 h-4 text-primary" />
                  <span className="text-sm font-semibold">{g.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="text-xs font-semibold text-on-surface-variant mb-2">Thu tại quầy</div>
          <div className="grid grid-cols-3 gap-2">
            {PAY_METHODS.map(m => (
              <button key={m.key} onClick={() => setMethod(m.key)}
                className={
                  'flex items-center gap-2 px-3 py-3 rounded-xl border-2 transition ' +
                  (method === m.key
                    ? 'border-primary bg-primary-container text-primary'
                    : 'border-border bg-white text-on-surface-variant hover:border-primary/50')
                }>
                <m.icon className="w-4 h-4" />
                <span className="text-sm font-semibold">{m.label}</span>
              </button>
            ))}
          </div>

          {method === 'transfer' && (
            <div className="flex flex-col items-center bg-surface-low rounded-xl p-3 mt-3 border border-border-soft">
              <p className="text-xs text-muted mb-2">Quét mã để chuyển khoản</p>
              <img src="/qr-transfer.png" alt="QR chuyển khoản" className="w-64 max-w-full rounded-lg"
                onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-semibold text-on-surface-variant mb-2">Khách trả</div>
          <input type="number" inputMode="numeric" className="field text-right text-2xl font-bold text-primary"
            value={paid} onChange={(e) => setPaid(e.target.value)} />
          <div className="grid grid-cols-3 gap-2 mt-2">
            {quickAmounts.map(v => (
              <button key={v} onClick={() => setPaid(String(v))}
                className="px-2 py-2 rounded-lg bg-surface-low border border-border text-xs font-semibold hover:bg-surface-container">
                {fmt(v)}
              </button>
            ))}
          </div>
          <div className="flex justify-between mt-3 px-3 py-2 bg-secondary-container rounded-xl">
            <span className="text-sm text-muted">Tiền thừa</span>
            <span className="font-bold text-secondary">{fmt(change)}</span>
          </div>
        </div>

        <button onClick={onConfirm} disabled={busy}
          className="btn-primary w-full h-12 text-base">
          {busy ? 'Đang xử lý…' : <><CheckCircle2 className="w-4 h-4" /> Xác nhận đã thu</>}
        </button>
      </div>
    </Modal>
  );
}

function Modal({ onClose, title, subtitle, children }) {
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}>
      <div className="bg-white w-full sm:max-w-lg sm:rounded-2xl rounded-t-2xl shadow-xl max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-border-soft px-4 py-3 flex items-start justify-between">
          <div>
            <div className="font-bold text-on-surface">{title}</div>
            {subtitle && <div className="text-xs text-muted mt-0.5">{subtitle}</div>}
          </div>
          <button onClick={onClose} className="text-muted hover:text-on-surface" aria-label="Đóng">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

function KV({ k, v }) {
  return (
    <div>
      <div className="text-[10px] uppercase font-semibold text-muted">{k}</div>
      <div className="text-sm font-semibold text-on-surface mt-0.5">{v || '–'}</div>
    </div>
  );
}
