// =============================================================================
//  AdminLoyalty — Khách hàng thân thiết
//  - Quy tắc tích / đổi điểm, hạng thành viên (đọc từ server)
//  - Danh sách thành viên, tìm theo SĐT / tên, lọc hạng
//  - Lịch sử điểm của từng khách, điều chỉnh điểm thủ công (có lý do)
// =============================================================================
import React, { useCallback, useEffect, useState } from 'react';
import { Gift, Search, Plus, Edit2 } from 'lucide-react';
import { Api, fmt } from '../api/client';
import { useToast } from '../components/Toast';
import Modal from '../components/Modal';

const TIER_CLS = { gold: 'bg-yellow-100 text-yellow-800', silver: 'bg-slate-200 text-slate-700', member: 'bg-teal-50 text-teal-800' };
const KIND = { earn: 'Tích điểm', redeem: 'Đổi điểm', adjust: 'Điều chỉnh' };

export default function AdminLoyalty() {
  const toast = useToast();
  const [program, setProgram] = useState(null);
  const [q, setQ] = useState('');
  const [tier, setTier] = useState('');
  const [rows, setRows] = useState([]);
  const [sel, setSel] = useState(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, list] = await Promise.all([Api.loyaltyProgram(), Api.loyaltyMembers({ q: q || undefined, tier: tier || undefined })]);
      setProgram(p); setRows(list);
    } catch (e) { toast.err('Không tải được', e.message); }
  }, [q, tier, toast]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  return (
    <div className="p-4 lg:p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center gap-2">
        <Gift className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold mr-auto">Khách hàng thân thiết</h1>
        <button className="btn-primary" onClick={() => setAdding(true)}><Plus className="w-4 h-4" /> Thêm thành viên</button>
      </div>

      {program && (
        <div className="grid md:grid-cols-[1fr_1fr] gap-3">
          <div className="card p-4 text-sm space-y-1">
            <div className="font-bold mb-1">Quy tắc</div>
            <div>Mỗi <b>{fmt(program.earnPerAmount)}</b> thanh toán = <b>1 điểm</b> (nhân hệ số theo hạng)</div>
            <div>1 điểm đổi được <b>{fmt(program.pointValue)}</b>, tối đa <b>{program.maxRedeemPercent}%</b> tiền hàng mỗi hoá đơn</div>
            <div className="flex gap-2 flex-wrap pt-1">
              {program.tiers.map((t) => (
                <span key={t.code} className={'px-2 py-1 rounded-full text-xs font-semibold ' + TIER_CLS[t.code]}>
                  {t.label}: từ {t.minLifetime} điểm · ×{t.multiplier}
                </span>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Thành viên" value={program.stats.members} />
            <Stat label="Điểm chưa dùng" value={program.stats.outstanding_points} hint={fmt(program.stats.outstanding_points * program.pointValue)} />
            <Stat label="Hạng Vàng" value={program.stats.gold} />
            <Stat label="Hạng Bạc" value={program.stats.silver} />
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input className="field pl-9" placeholder="Tìm SĐT hoặc tên…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="field w-40 py-2" value={tier} onChange={(e) => setTier(e.target.value)}>
          <option value="">Mọi hạng</option>
          {program?.tiers.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </select>
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-surface-low text-xs text-muted">
            <tr><th className="text-left p-3">Khách</th><th className="p-3">Hạng</th><th className="text-right p-3">Điểm</th>
              <th className="text-right p-3">Lượt</th><th className="text-right p-3">Đã chi</th><th className="text-left p-3">Ghé gần nhất</th></tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-muted">Chưa có thành viên.</td></tr>}
            {rows.map((m) => (
              <tr key={m.id} className="border-t border-border-soft hover:bg-surface-low cursor-pointer" onClick={() => setSel(m)}>
                <td className="p-3"><div className="font-semibold">{m.full_name || 'Khách'}</div><div className="text-xs text-muted">{m.phone}</div></td>
                <td className="p-3 text-center"><span className={'px-2 py-1 rounded-full text-xs font-semibold ' + TIER_CLS[m.tier]}>{m.tier_label}</span></td>
                <td className="p-3 text-right font-bold text-primary">{m.points_balance}</td>
                <td className="p-3 text-right">{m.visit_count ?? '—'}</td>
                <td className="p-3 text-right">{fmt(m.total_spent)}</td>
                <td className="p-3 text-xs">{m.last_visit_at ? new Date(m.last_visit_at).toLocaleDateString('vi-VN') : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sel && <MemberModal member={sel} onClose={() => setSel(null)} onChanged={load} />}
      {adding && <AddModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); load(); }} />}
    </div>
  );
}

function MemberModal({ member: initial, onClose, onChanged }) {
  const toast = useToast();
  const [m, setM] = useState(initial);
  const [tx, setTx] = useState([]);
  const [name, setName] = useState(initial.full_name || '');
  const [adj, setAdj] = useState({ points: '', note: '' });

  const load = useCallback(async () => {
    try {
      setTx(await Api.loyaltyTx(initial.id));
    } catch (e) { toast.err('Không tải được lịch sử', e.message); }
  }, [initial.id, toast]);
  useEffect(() => { load(); }, [load]);

  const saveName = async () => {
    try { setM(await Api.loyaltyUpdate(m.id, { full_name: name })); toast.ok('Đã lưu tên'); onChanged(); }
    catch (e) { toast.err('Không lưu được', e.message); }
  };
  const adjust = async () => {
    const points = parseInt(adj.points, 10);
    if (!points || !adj.note.trim()) { toast.info('Nhập số điểm (âm để trừ) và lý do'); return; }
    try {
      const r = await Api.loyaltyAdjust(m.id, { points, note: adj.note.trim() });
      setM(r); setAdj({ points: '', note: '' }); toast.ok('Đã điều chỉnh điểm'); load(); onChanged();
    } catch (e) { toast.err('Không điều chỉnh được', e.message); }
  };

  return (
    <Modal open onClose={onClose} size="xl" title={`${m.full_name || 'Khách'} · ${m.phone}`}>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Điểm hiện có" value={m.points_balance} />
          <Stat label="Hạng" value={m.tier_label} hint={m.next_tier ? `Còn ${m.next_tier.points_needed} điểm lên ${m.next_tier.label}` : 'Hạng cao nhất'} />
          <Stat label="Tổng chi" value={fmt(m.total_spent)} />
        </div>
        <div className="flex gap-2">
          <input className="field flex-1" placeholder="Tên khách" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-ghost" onClick={saveName}><Edit2 className="w-4 h-4" /> Lưu tên</button>
        </div>
        <div className="flex gap-2">
          <input type="number" className="field w-28" placeholder="± điểm" value={adj.points} onChange={(e) => setAdj({ ...adj, points: e.target.value })} />
          <input className="field flex-1" placeholder="Lý do điều chỉnh (bắt buộc)" value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} />
          <button className="btn-primary" onClick={adjust}>Điều chỉnh</button>
        </div>
        <div className="max-h-72 overflow-y-auto border border-border-soft rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-surface-low text-xs text-muted sticky top-0">
              <tr><th className="text-left p-2">Lúc</th><th className="text-left p-2">Loại</th><th className="text-right p-2">Điểm</th><th className="text-right p-2">Số dư</th><th className="text-left p-2">Chứng từ / ghi chú</th></tr>
            </thead>
            <tbody>
              {tx.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-muted">Chưa có giao dịch điểm.</td></tr>}
              {tx.map((t) => (
                <tr key={t.id} className="border-t border-border-soft">
                  <td className="p-2 text-xs whitespace-nowrap">{new Date(t.created_at).toLocaleString('vi-VN')}</td>
                  <td className="p-2 text-xs">{KIND[t.kind] || t.kind}</td>
                  <td className={'p-2 text-right font-bold ' + (t.points < 0 ? 'text-red-700' : 'text-emerald-700')}>{t.points > 0 ? '+' : ''}{t.points}</td>
                  <td className="p-2 text-right">{t.balance_after}</td>
                  <td className="p-2 text-xs">{t.ref_code}{t.ref_code && t.note ? ' · ' : ''}{t.note}{t.created_by_name ? ` (${t.created_by_name})` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

function AddModal({ onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ phone: '', full_name: '' });
  const save = async () => {
    try { await Api.loyaltyRegister({ phone: f.phone, full_name: f.full_name || undefined }); toast.ok('Đã thêm thành viên'); onDone(); }
    catch (e) { toast.err('Không thêm được', e.message); }
  };
  return (
    <Modal open onClose={onClose} title="Thêm thành viên"
      footer={<><button className="btn-ghost" onClick={onClose}>Huỷ</button><button className="btn-primary" onClick={save}>Lưu</button></>}>
      <div className="space-y-3">
        <input className="field" placeholder="Số điện thoại" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        <input className="field" placeholder="Tên khách (tuỳ chọn)" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} />
      </div>
    </Modal>
  );
}

function Stat({ label, value, hint }) {
  return (
    <div className="card p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="text-xl font-bold">{value}</div>
      {hint && <div className="text-xs text-muted">{hint}</div>}
    </div>
  );
}
