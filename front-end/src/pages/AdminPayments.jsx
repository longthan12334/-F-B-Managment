// =============================================================================
//  AdminPayments — Giao dịch thanh toán online (VNPay / MoMo)
//  - Trạng thái từng cổng (đã cấu hình chưa, thiếu biến môi trường nào)
//  - Danh sách giao dịch, lọc trạng thái
//  - Giao dịch "Cần kiểm tra" (khách đã trả tiền nhưng chưa lập được hoá đơn):
//    admin đối soát rồi đánh dấu đã xử lý kèm ghi chú
// =============================================================================
import React, { useCallback, useEffect, useState } from 'react';
import { CreditCard, RefreshCw, CheckCircle2, XCircle } from 'lucide-react';
import { Api, fmt } from '../api/client';
import { useToast } from '../components/Toast';
import { useSocket } from '../hooks/useSocket';

const STATUS_CLS = {
  pending: 'bg-amber-100 text-amber-800', processing: 'bg-sky-100 text-sky-800',
  succeeded: 'bg-emerald-100 text-emerald-800', failed: 'bg-red-100 text-red-700',
  expired: 'bg-slate-100 text-slate-600', cancelled: 'bg-slate-100 text-slate-600',
  needs_review: 'bg-red-200 text-red-900',
};

export default function AdminPayments() {
  const toast = useToast();
  const [gateways, setGateways] = useState([]);
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState([]);

  const load = useCallback(async () => {
    try {
      const [g, list] = await Promise.all([Api.paymentGateways(), Api.listPayments({ status: status || undefined, limit: 200 })]);
      setGateways(g); setRows(list);
    } catch (e) { toast.err('Không tải được', e.message); }
  }, [status, toast]);
  useEffect(() => { load(); }, [load]);
  useSocket({ 'payment:updated': () => load() });

  const resolve = async (t) => {
    const note = window.prompt(`Ghi chú đối soát cho ${t.txn_ref} (VD: đã hoàn tiền / đã lập hoá đơn tay):`);
    if (!note) return;
    try { await Api.resolvePayment(t.id, note); toast.ok('Đã đánh dấu xử lý'); load(); }
    catch (e) { toast.err('Không cập nhật được', e.message); }
  };

  return (
    <div className="p-4 lg:p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center gap-2">
        <CreditCard className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold mr-auto">Thanh toán online</h1>
        <button className="btn-ghost" onClick={load}><RefreshCw className="w-4 h-4" /></button>
      </div>

      <div className="grid md:grid-cols-3 gap-3">
        {gateways.map((g) => (
          <div key={g.provider} className="card p-3 flex items-start gap-3">
            {g.enabled ? <CheckCircle2 className="w-5 h-5 text-success shrink-0" /> : <XCircle className="w-5 h-5 text-muted shrink-0" />}
            <div className="text-sm">
              <div className="font-semibold">{g.label}</div>
              <div className="text-xs text-muted">{g.enabled ? 'Đang bật' : `Chưa cấu hình: ${g.missing.join(', ')}`}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="flex gap-2 overflow-x-auto text-xs">
        {[['', 'Tất cả'], ['needs_review', 'Cần kiểm tra'], ['pending', 'Đang chờ'], ['succeeded', 'Thành công'], ['failed,expired,cancelled', 'Không thành']].map(([k, l]) => (
          <button key={k} onClick={() => setStatus(k)}
            className={'px-3 py-1.5 rounded-full border whitespace-nowrap font-semibold ' + (status === k ? 'bg-primary text-white border-primary' : 'bg-white border-border')}>{l}</button>
        ))}
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-surface-low text-xs text-muted">
            <tr><th className="text-left p-3">Lúc</th><th className="text-left p-3">Mã GD</th><th className="p-3">Cổng</th><th className="text-left p-3">Bàn / đơn</th>
              <th className="text-right p-3">Số tiền</th><th className="p-3">Trạng thái</th><th className="text-left p-3">Hoá đơn / lý do</th><th className="p-3" /></tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-muted">Không có giao dịch.</td></tr>}
            {rows.map((t) => (
              <tr key={t.id} className="border-t border-border-soft">
                <td className="p-3 text-xs whitespace-nowrap">{new Date(t.created_at).toLocaleString('vi-VN')}</td>
                <td className="p-3 font-mono text-xs">{t.txn_ref}</td>
                <td className="p-3 text-center text-xs uppercase">{t.provider}</td>
                <td className="p-3 text-xs">{t.table_code} · {t.order_code}</td>
                <td className="p-3 text-right font-semibold">{fmt(t.amount)}</td>
                <td className="p-3 text-center"><span className={'px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ' + (STATUS_CLS[t.status] || '')}>{t.status_label}</span></td>
                <td className="p-3 text-xs max-w-xs">{t.invoice_code || t.failure_reason || ''}</td>
                <td className="p-3">{t.status === 'needs_review' && <button className="btn-ghost text-xs py-1" onClick={() => resolve(t)}>Đã xử lý</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
