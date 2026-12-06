// =============================================================================
//  KitchenBoard — Màn hình bếp (KDS)
//  - 3 cột: Chờ nấu · Đang nấu · Vừa ra món (hoàn tác được trong vài phút)
//  - Mỗi bàn một phiếu; phiếu trễ (quá N phút) tô đỏ và lên đầu
//  - Bảng "cần làm theo món" để bếp nấu gộp
//  - Realtime qua 'kitchen:changed' + tự làm mới 20 giây/lần (cập nhật phút chờ)
// =============================================================================
import React, { useCallback, useEffect, useState } from 'react';
import { ChefHat, Flame, CheckCircle2, Undo2, Clock3, RefreshCw, AlertTriangle, Volume2, VolumeX } from 'lucide-react';
import { Api } from '../api/client';
import { useToast } from '../components/Toast';
import { useSocket } from '../hooks/useSocket';

const COLUMNS = [
  { key: 'queued',  title: 'Chờ nấu',     icon: Clock3,       head: 'bg-amber-50 text-amber-800 border-amber-200' },
  { key: 'cooking', title: 'Đang nấu',    icon: Flame,        head: 'bg-orange-50 text-orange-800 border-orange-200' },
  { key: 'done',    title: 'Vừa ra món',  icon: CheckCircle2, head: 'bg-teal-50 text-teal-800 border-teal-200' },
];

// Sự kiện mang món mới vào bếp → kêu một tiếng
const NEW_WORK = ['ordering.order.created', 'ordering.order.items_added', 'ordering.order_item.confirmed'];

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.frequency.value = 880; g.gain.value = 0.15;
    o.start(); o.stop(ctx.currentTime + 0.25);
  } catch { /* trình duyệt chặn âm thanh khi chưa tương tác */ }
}

export default function KitchenBoard() {
  const toast = useToast();
  const [board, setBoard] = useState(null);
  const [busy, setBusy] = useState({});
  const [sound, setSound] = useState(() => localStorage.getItem('kds_sound') !== 'off');

  const load = useCallback(async () => {
    try { setBoard(await Api.kitchenBoard({ recent_minutes: 10 })); }
    catch (e) { toast.err('Không tải được màn hình bếp', e.message); }
  }, [toast]);

  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [load]);

  useSocket({
    'kitchen:changed': (p) => {
      if (sound && NEW_WORK.includes(p?.reason)) beep();
      load();
    },
    'order:updated': () => load(),
  });

  const toggleSound = () => {
    const next = !sound; setSound(next);
    localStorage.setItem('kds_sound', next ? 'on' : 'off');
    if (next) beep();
  };

  const run = async (key, fn, okMsg) => {
    setBusy((b) => ({ ...b, [key]: true }));
    try { await fn(); if (okMsg) toast.ok(okMsg); await load(); }
    catch (e) { toast.err('Không thực hiện được', e.message); await load(); }
    finally { setBusy((b) => ({ ...b, [key]: false })); }
  };

  if (!board) return <div className="p-6 text-muted">Đang tải màn hình bếp…</div>;

  return (
    <div className="p-4 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <ChefHat className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold">Màn hình bếp</h1>
        <div className="flex gap-2 text-xs">
          <span className="px-2 py-1 rounded-full bg-amber-100 text-amber-800 font-semibold">{board.stats.queued_items} món chờ</span>
          <span className="px-2 py-1 rounded-full bg-orange-100 text-orange-800 font-semibold">{board.stats.cooking_items} đang nấu</span>
          {board.stats.late_items > 0 && (
            <span className="px-2 py-1 rounded-full bg-red-100 text-red-700 font-semibold flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" /> {board.stats.late_items} món chờ quá {board.stats.late_after_minutes} phút
            </span>
          )}
        </div>
        <div className="ml-auto flex gap-2">
          <button onClick={toggleSound} className="btn-ghost text-sm" title="Âm báo món mới">
            {sound ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
          <button onClick={load} className="btn-ghost text-sm"><RefreshCw className="w-4 h-4" /> Làm mới</button>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_1fr_1fr_260px] lg:grid-cols-3">
        {COLUMNS.map((col) => (
          <section key={col.key} className="flex flex-col min-h-[200px]">
            <div className={`flex items-center gap-2 px-3 py-2 rounded-xl border font-bold mb-3 ${col.head}`}>
              <col.icon className="w-4 h-4" /> {col.title}
              <span className="ml-auto text-xs">{board[col.key].length} phiếu</span>
            </div>
            <div className="space-y-3">
              {board[col.key].length === 0 && <div className="text-sm text-muted text-center py-6">Trống</div>}
              {board[col.key].map((t) => (
                <Ticket key={t.order_id} t={t} busy={busy} run={run} />
              ))}
            </div>
          </section>
        ))}

        <aside className="card p-3 h-fit lg:col-span-3 xl:col-span-1">
          <div className="font-bold mb-2 text-sm">Cần làm theo món</div>
          {board.by_dish.length === 0 && <div className="text-sm text-muted">Không còn món nào.</div>}
          <div className="divide-y divide-border-soft">
            {board.by_dish.map((d) => (
              <div key={d.item_name} className="py-2 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold">{d.item_name}</span>
                  <span className="font-bold text-primary">×{d.total}</span>
                </div>
                <div className="text-xs text-muted">
                  {d.queued > 0 && <>chờ {d.queued}</>}{d.queued > 0 && d.cooking > 0 && ' · '}
                  {d.cooking > 0 && <>đang nấu {d.cooking}</>} · bàn {d.tables.join(', ')}
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}

function Ticket({ t, busy, run }) {
  const bulkKey = `bulk:${t.order_id}`;
  return (
    <div className={'card p-3 border-2 ' + (t.is_late ? 'border-red-400' : 'border-transparent')}>
      <div className="flex items-center gap-2 mb-2">
        <span className="text-lg font-bold">Bàn {t.table_code}</span>
        <span className="text-xs text-muted">{t.order_code}</span>
        <span className={'ml-auto text-xs font-semibold px-2 py-0.5 rounded-full ' +
          (t.is_late ? 'bg-red-100 text-red-700' : 'bg-surface-low text-muted')}>
          {t.wait_minutes} phút
        </span>
      </div>
      <ul className="space-y-1.5">
        {t.items.map((i) => {
          const k = `${t.order_id}:${i.id}`;
          return (
            <li key={i.id} className="flex items-start gap-2">
              <span className="font-bold w-7 shrink-0 text-right">{i.quantity}×</span>
              <div className="flex-1 min-w-0">
                <div className={'font-semibold ' + (i.is_late ? 'text-red-700' : '')}>{i.item_name}</div>
                {i.notes && <div className="text-xs text-amber-700 italic">“{i.notes}”</div>}
              </div>
              <div className="flex gap-1 shrink-0">
                {i.status === 'confirmed' && (
                  <button disabled={busy[k]} onClick={() => run(k, () => Api.kitchenStart(t.order_id, i.id))}
                    className="px-2 py-1 rounded-lg bg-orange-500 text-white text-xs font-semibold">Nấu</button>
                )}
                {(i.status === 'confirmed' || i.status === 'cooking') && (
                  <button disabled={busy[k]} onClick={() => run(k, () => Api.kitchenDone(t.order_id, i.id))}
                    className="px-2 py-1 rounded-lg bg-teal-600 text-white text-xs font-semibold">Xong</button>
                )}
                {i.status === 'cooking' && (
                  <button disabled={busy[k]} onClick={() => run(k, () => Api.kitchenUndo(t.order_id, i.id))}
                    title="Trả về chờ nấu" className="px-1.5 py-1 rounded-lg border border-border text-xs"><Undo2 className="w-3.5 h-3.5" /></button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {t.column !== 'done' && t.items.length > 1 && (
        <div className="flex gap-2 mt-3">
          {t.column === 'queued' && (
            <button disabled={busy[bulkKey]} onClick={() => run(bulkKey, () => Api.kitchenBulk(t.order_id, 'start'), `Bắt đầu nấu bàn ${t.table_code}`)}
              className="flex-1 py-1.5 rounded-lg bg-orange-100 text-orange-800 text-xs font-bold">Nấu cả phiếu</button>
          )}
          <button disabled={busy[bulkKey]} onClick={() => run(bulkKey, () => Api.kitchenBulk(t.order_id, 'done'), `Đã ra món bàn ${t.table_code}`)}
            className="flex-1 py-1.5 rounded-lg bg-teal-100 text-teal-800 text-xs font-bold">Ra cả phiếu</button>
        </div>
      )}
    </div>
  );
}
