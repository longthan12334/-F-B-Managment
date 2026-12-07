// =============================================================================
//  StaffReservations — Nhân viên quản lý đặt bàn trước
//  - Danh sách theo ngày, lọc trạng thái
//  - Xác nhận / Khách tới / Hoàn tất / Huỷ / Không đến
//  - Ghi nhận đặt bàn qua điện thoại (xác nhận ngay)
// =============================================================================
import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Plus, Phone, Users, RefreshCw } from 'lucide-react';
import { Api } from '../api/client';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/Confirm';
import { useSocket } from '../hooks/useSocket';
import Modal from '../components/Modal';

const todayVn = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const hhmm = (iso) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });

const STATUS_CLS = {
  pending: 'bg-amber-100 text-amber-800',
  confirmed: 'bg-emerald-100 text-emerald-800',
  seated: 'bg-sky-100 text-sky-800',
  completed: 'bg-slate-100 text-slate-600',
  cancelled: 'bg-red-100 text-red-700',
  no_show: 'bg-zinc-200 text-zinc-700',
};

const ACTIONS = {
  pending:   [['confirmed', 'Xác nhận', 'btn-primary'], ['cancelled', 'Từ chối', 'btn-ghost']],
  confirmed: [['seated', 'Khách tới', 'btn-primary'], ['no_show', 'Không đến', 'btn-ghost'], ['cancelled', 'Huỷ', 'btn-ghost']],
  seated:    [['completed', 'Hoàn tất', 'btn-ghost']],
};

export default function StaffReservations() {
  const toast = useToast();
  const confirm = useConfirm();
  const [date, setDate] = useState(todayVn());
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState([]);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try { setRows(await Api.listReservations({ date, status: status || undefined })); }
    catch (e) { toast.err('Không tải được danh sách', e.message); }
  }, [date, status, toast]);

  useEffect(() => { load(); }, [load]);
  useSocket({ 'reservations:changed': () => load() });

  const change = async (r, to, label) => {
    let reason;
    if (to === 'cancelled' || to === 'no_show') {
      const ok = await confirm({ title: `${label} lượt ${r.code}?`, message: `${r.customer_name} · ${hhmm(r.reserved_at)}`, okText: label, danger: true });
      if (!ok) return;
      reason = label;
    }
    try { await Api.setReservationStatus(r.id, to, reason); toast.ok('Đã cập nhật', `${r.code}: ${label}`); load(); }
    catch (e) { toast.err('Không cập nhật được', e.message); }
  };

  const counts = rows.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] || 0) + 1 }), {});

  return (
    <div className="p-4 max-w-3xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <CalendarDays className="w-5 h-5 text-primary" />
        <h1 className="text-lg font-bold mr-auto">Đặt bàn trước</h1>
        <input type="date" className="field w-auto py-1.5" value={date} onChange={(e) => setDate(e.target.value)} />
        <button className="btn-ghost text-sm" onClick={load}><RefreshCw className="w-4 h-4" /></button>
        <button className="btn-primary text-sm" onClick={() => setCreating(true)}><Plus className="w-4 h-4" /> Đặt qua điện thoại</button>
      </div>

      <div className="flex gap-2 overflow-x-auto text-xs">
        {[['', 'Tất cả'], ['pending', 'Chờ xác nhận'], ['confirmed', 'Đã xác nhận'], ['seated', 'Đã tới'], ['cancelled', 'Đã huỷ'], ['no_show', 'Không đến']].map(([k, l]) => (
          <button key={k} onClick={() => setStatus(k)}
            className={'px-3 py-1.5 rounded-full border whitespace-nowrap font-semibold ' + (status === k ? 'bg-primary text-white border-primary' : 'bg-white border-border')}>
            {l}{k && counts[k] ? ` (${counts[k]})` : ''}
          </button>
        ))}
      </div>

      {rows.length === 0 && <div className="card p-6 text-center text-muted text-sm">Không có lượt đặt nào.</div>}
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.id} className="card p-3">
            <div className="flex items-center gap-3">
              <div className="text-xl font-bold w-14 text-primary">{hhmm(r.reserved_at)}</div>
              <div className="flex-1 min-w-0">
                <div className="font-semibold truncate">{r.customer_name}
                  <span className="text-xs text-muted font-mono ml-2">{r.code}</span></div>
                <div className="text-xs text-muted flex flex-wrap gap-x-3">
                  <span className="flex items-center gap-1"><Phone className="w-3 h-3" /><a href={`tel:${r.phone}`}>{r.phone}</a></span>
                  <span className="flex items-center gap-1"><Users className="w-3 h-3" />{r.party_size} khách</span>
                  <span>Bàn {r.table_code || '—'}</span>
                  {r.source && <span>{r.source === 'online' ? 'Đặt online' : r.source === 'phone' ? 'Qua điện thoại' : r.source}</span>}
                </div>
                {r.note && <div className="text-xs text-amber-700 italic mt-0.5">“{r.note}”</div>}
              </div>
              <span className={'text-xs px-2 py-1 rounded-full font-semibold ' + (STATUS_CLS[r.status] || '')}>{r.status_label}</span>
            </div>
            {ACTIONS[r.status] && (
              <div className="flex gap-2 mt-2 justify-end">
                {ACTIONS[r.status].map(([to, label, cls]) => (
                  <button key={to} className={cls + ' text-xs py-1.5'} onClick={() => change(r, to, label)}>{label}</button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <CreateModal open={creating} date={date} onClose={() => setCreating(false)} onDone={() => { setCreating(false); load(); }} />
    </div>
  );
}

function CreateModal({ open, date, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ customer_name: '', phone: '', party_size: 2, time: '19:00', note: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const reserved_at = new Date(`${date}T${f.time}:00+07:00`).toISOString();
      const r = await Api.createReservation({
        customer_name: f.customer_name, phone: f.phone, party_size: Number(f.party_size),
        reserved_at, note: f.note || undefined, source: 'phone',
      });
      toast.ok('Đã ghi nhận', `${r.code} · bàn ${r.table_code || 'chưa xếp'}`);
      setF({ customer_name: '', phone: '', party_size: 2, time: '19:00', note: '' });
      onDone();
    } catch (e) { toast.err('Không đặt được', [e.message, ...(e.details || [])].join(' · ')); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={`Đặt bàn ngày ${date}`}
      footer={<><button className="btn-ghost" onClick={onClose}>Đóng</button>
        <button className="btn-primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu…' : 'Lưu'}</button></>}>
      <div className="space-y-3">
        <input className="field" placeholder="Tên khách" value={f.customer_name} onChange={(e) => setF({ ...f, customer_name: e.target.value })} />
        <input className="field" placeholder="Số điện thoại" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="text-xs text-muted">Giờ</span>
            <input type="time" step="1800" className="field mt-1" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></label>
          <label className="block"><span className="text-xs text-muted">Số khách</span>
            <input type="number" min="1" max="50" className="field mt-1" value={f.party_size} onChange={(e) => setF({ ...f, party_size: e.target.value })} /></label>
        </div>
        <textarea className="field" rows={2} placeholder="Ghi chú" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <p className="text-xs text-muted">Hệ thống tự xếp bàn nhỏ nhất còn trống đủ chỗ.</p>
      </div>
    </Modal>
  );
}
