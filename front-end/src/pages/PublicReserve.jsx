// =============================================================================
//  PublicReserve — Khách tự đặt bàn trước (công khai, không cần đăng nhập)
//    /reserve            chọn ngày + số khách → chọn giờ trống → điền thông tin
//    tab "Tra cứu"       nhập mã đặt bàn + SĐT để xem / huỷ
// =============================================================================
import React, { useEffect, useState } from 'react';
import { CalendarDays, Users, Clock3, CheckCircle2, Search, XCircle } from 'lucide-react';
import { ReservationApi } from '../api/public';

const todayVn = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const fmtTime = (iso) => new Date(iso).toLocaleString('vi-VN', {
  weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh',
});

export default function PublicReserve() {
  const [tab, setTab] = useState('book');
  return (
    <div className="min-h-screen bg-surface">
      <header className="bg-primary text-white px-4 py-5">
        <div className="max-w-xl mx-auto flex items-center gap-3">
          <img src="/icon-192.png" alt="" className="w-9 h-9 rounded-lg bg-white" />
          <div>
            <div className="font-bold text-lg">Đặt bàn trước</div>
            <div className="text-xs opacity-80">Giữ chỗ miễn phí · nhà hàng xác nhận qua điện thoại</div>
          </div>
        </div>
      </header>
      <div className="max-w-xl mx-auto p-4">
        <div className="flex bg-white rounded-xl p-1 border border-border-soft mb-4">
          {[['book', 'Đặt bàn'], ['lookup', 'Tra cứu / huỷ']].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)}
              className={'flex-1 py-2 rounded-lg text-sm font-semibold ' + (tab === k ? 'bg-primary text-white' : 'text-muted')}>{l}</button>
          ))}
        </div>
        {tab === 'book' ? <BookForm /> : <Lookup />}
      </div>
    </div>
  );
}

function BookForm() {
  const [date, setDate] = useState(todayVn());
  const [party, setParty] = useState(2);
  const [avail, setAvail] = useState(null);
  const [slot, setSlot] = useState(null);
  const [form, setForm] = useState({ customer_name: '', phone: '', note: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  useEffect(() => {
    let alive = true;
    setSlot(null); setErr('');
    ReservationApi.availability(date, party)
      .then((a) => alive && setAvail(a))
      .catch((e) => alive && (setAvail(null), setErr(e.message)));
    return () => { alive = false; };
  }, [date, party]);

  const submit = async (e) => {
    e.preventDefault();
    if (!slot) { setErr('Vui lòng chọn giờ'); return; }
    setBusy(true); setErr('');
    try {
      setDone(await ReservationApi.create({ ...form, party_size: party, reserved_at: slot.reserved_at }));
    } catch (e2) {
      setErr([e2.message, ...(e2.details || [])].join(' · '));
    } finally { setBusy(false); }
  };

  if (done) {
    return (
      <div className="card p-5 text-center space-y-3">
        <CheckCircle2 className="w-12 h-12 text-success mx-auto" />
        <div className="font-bold text-lg">Đã gửi yêu cầu đặt bàn</div>
        <div className="text-sm text-muted">Mã đặt bàn của bạn</div>
        <div className="text-3xl font-mono font-bold tracking-widest text-primary">{done.code}</div>
        <div className="text-sm">{fmtTime(done.reserved_at)} · {done.party_size} khách</div>
        <div className="text-xs text-muted">{done.status_label}. Giữ mã này để tra cứu hoặc huỷ.</div>
        <button className="btn-ghost w-full" onClick={() => { setDone(null); setSlot(null); }}>Đặt thêm bàn khác</button>
      </div>
    );
  }

  const maxParty = avail?.max_party_per_table || 20;
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="card p-4 grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-xs text-muted flex items-center gap-1"><CalendarDays className="w-3 h-3" /> Ngày</span>
          <input type="date" className="field mt-1" value={date} min={todayVn()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-xs text-muted flex items-center gap-1"><Users className="w-3 h-3" /> Số khách</span>
          <input type="number" min="1" max={maxParty} className="field mt-1" value={party}
            onChange={(e) => setParty(Math.max(1, Math.min(maxParty, Number(e.target.value) || 1)))} />
        </label>
      </div>

      <div className="card p-4">
        <div className="text-xs text-muted flex items-center gap-1 mb-2"><Clock3 className="w-3 h-3" /> Giờ đến</div>
        {!avail ? <div className="text-sm text-muted">Đang kiểm tra bàn trống…</div> : (
          <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
            {avail.slots.map((s) => (
              <button type="button" key={s.time} disabled={!s.available} onClick={() => setSlot(s)}
                className={'py-2 rounded-lg text-sm font-semibold border ' +
                  (slot?.time === s.time ? 'bg-primary text-white border-primary'
                    : s.available ? 'bg-white border-border hover:border-primary' : 'bg-surface-low text-muted/50 border-transparent line-through')}>
                {s.time}
              </button>
            ))}
          </div>
        )}
        {avail && !avail.slots.some((s) => s.available) && (
          <div className="text-sm text-amber-700 mt-2">Ngày này đã hết bàn cho {party} khách, vui lòng chọn ngày khác.</div>
        )}
      </div>

      <div className="card p-4 space-y-3">
        <input className="field" placeholder="Họ tên" required maxLength={100}
          value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} />
        <input className="field" placeholder="Số điện thoại" required inputMode="tel" maxLength={20}
          value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        <textarea className="field" placeholder="Ghi chú (sinh nhật, ghế trẻ em…)" rows={2} maxLength={500}
          value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      </div>

      {err && <div className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{err}</div>}
      <button className="btn-primary w-full h-12" disabled={busy || !slot}>
        {busy ? 'Đang gửi…' : slot ? `Đặt bàn lúc ${slot.time}` : 'Chọn giờ để đặt'}
      </button>
    </form>
  );
}

function Lookup() {
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [r, setR] = useState(null);
  const [err, setErr] = useState('');

  const find = async (e) => {
    e?.preventDefault(); setErr('');
    try { setR(await ReservationApi.lookup(code.trim().toUpperCase(), phone.trim())); }
    catch (e2) { setR(null); setErr(e2.message); }
  };
  const cancel = async () => {
    if (!window.confirm('Huỷ lượt đặt bàn này?')) return;
    try { setR(await ReservationApi.cancel(r.code, phone.trim())); }
    catch (e2) { setErr(e2.message); }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={find} className="card p-4 space-y-3">
        <input className="field font-mono uppercase" placeholder="Mã đặt bàn (VD: DBABC234)" required
          value={code} onChange={(e) => setCode(e.target.value)} />
        <input className="field" placeholder="Số điện thoại đã đặt" required inputMode="tel"
          value={phone} onChange={(e) => setPhone(e.target.value)} />
        <button className="btn-primary w-full"><Search className="w-4 h-4" /> Tra cứu</button>
      </form>
      {err && <div className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{err}</div>}
      {r && (
        <div className="card p-4 space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-muted">Mã</span><b className="font-mono">{r.code}</b></div>
          <div className="flex justify-between"><span className="text-muted">Khách</span><b>{r.customer_name} · {r.phone_masked}</b></div>
          <div className="flex justify-between"><span className="text-muted">Thời gian</span><b>{fmtTime(r.reserved_at)}</b></div>
          <div className="flex justify-between"><span className="text-muted">Số khách</span><b>{r.party_size}</b></div>
          {r.table_code && <div className="flex justify-between"><span className="text-muted">Bàn</span><b>{r.table_code}</b></div>}
          <div className="flex justify-between"><span className="text-muted">Trạng thái</span><b className="text-primary">{r.status_label}</b></div>
          {r.can_cancel && (
            <button onClick={cancel} className="w-full mt-2 py-2 rounded-lg border border-red-300 text-red-700 font-semibold flex items-center justify-center gap-2">
              <XCircle className="w-4 h-4" /> Huỷ đặt bàn
            </button>
          )}
        </div>
      )}
    </div>
  );
}
