// =============================================================================
//  PaymentResult — trang cổng thanh toán chuyển khách về sau khi trả tiền
//    /payment/result?txn=RM...&status=...
//  Trạng thái trên URL chỉ để hiển thị tạm: con số đáng tin là trạng thái do
//  server ghi nhận từ IPN có chữ ký, nên trang hỏi lại server vài lần.
// =============================================================================
import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, XCircle, Loader2 } from 'lucide-react';
import { fmtVnd } from '../api/public';

export default function PaymentResult() {
  const [params] = useSearchParams();
  const ref = params.get('txn');
  const [txn, setTxn] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!ref) { setErr('Thiếu mã giao dịch'); return undefined; }
    let tries = 0; let timer;
    const poll = async () => {
      try {
        const res = await fetch('/api/payments/public/status/' + encodeURIComponent(ref));
        const json = await res.json();
        if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
        setTxn(json.data);
        if (['pending', 'processing'].includes(json.data.status) && ++tries < 20) timer = setTimeout(poll, 3000);
      } catch (e) { setErr(e.message); }
    };
    poll();
    return () => clearTimeout(timer);
  }, [ref]);

  const ok = txn?.status === 'succeeded';
  const waiting = !txn || ['pending', 'processing'].includes(txn.status);
  return (
    <div className="min-h-screen bg-surface flex items-center justify-center p-4">
      <div className="card p-6 max-w-sm w-full text-center space-y-3">
        {err ? (
          <><XCircle className="w-14 h-14 text-red-600 mx-auto" /><div className="font-bold">{err}</div></>
        ) : waiting ? (
          <><Loader2 className="w-14 h-14 text-primary mx-auto animate-spin" /><div className="font-bold">Đang xác nhận thanh toán…</div></>
        ) : ok ? (
          <><CheckCircle2 className="w-14 h-14 text-success mx-auto" /><div className="font-bold text-lg">Thanh toán thành công</div></>
        ) : (
          <><XCircle className="w-14 h-14 text-red-600 mx-auto" /><div className="font-bold text-lg">{txn.status_label}</div></>
        )}
        {txn && (
          <div className="text-sm space-y-1 pt-2 border-t border-border-soft">
            <div className="flex justify-between"><span className="text-muted">Số tiền</span><b>{fmtVnd(txn.amount)}</b></div>
            {txn.table_code && <div className="flex justify-between"><span className="text-muted">Bàn</span><b>{txn.table_code}</b></div>}
            <div className="flex justify-between"><span className="text-muted">Mã GD</span><b className="font-mono text-xs">{txn.txn_ref}</b></div>
            {txn.invoice_code && <div className="flex justify-between"><span className="text-muted">Hoá đơn</span><b>{txn.invoice_code}</b></div>}
          </div>
        )}
        <div className="text-xs text-muted">Bạn có thể đóng trang này. Cảm ơn quý khách!</div>
      </div>
    </div>
  );
}
