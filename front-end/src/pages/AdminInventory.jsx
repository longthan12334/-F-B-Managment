// =============================================================================
//  AdminInventory — Kho nguyên liệu (admin; bếp được xem + nhập hàng + báo huỷ)
//  Tabs:
//    • Tồn kho   : danh sách nguyên liệu, mức cảnh báo, nhập / huỷ / kiểm kê
//    • Định mức  : mỗi món dùng bao nhiêu nguyên liệu (trừ kho khi xuất hoá đơn)
//    • Còn bán   : mỗi món còn làm được mấy phần
//    • Sổ kho    : lịch sử nhập / xuất / kiểm kê
// =============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Package, Plus, ArrowDownToLine, Trash2, ClipboardCheck, Edit2, Save, AlertTriangle, RefreshCw } from 'lucide-react';
import { Api, fmt } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/Confirm';
import { useSocket } from '../hooks/useSocket';
import Modal from '../components/Modal';

const LEVEL = {
  ok:  { label: 'Đủ',      cls: 'bg-emerald-100 text-emerald-800' },
  low: { label: 'Sắp hết', cls: 'bg-amber-100 text-amber-800' },
  out: { label: 'Hết',     cls: 'bg-red-100 text-red-700' },
};
const KIND = { stock_in: 'Nhập', consume: 'Xuất bán', adjust: 'Kiểm kê', waste: 'Huỷ hỏng' };
const num = (n) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 }).format(Number(n) || 0);

export default function AdminInventory() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [tab, setTab] = useState('stock');
  const tabs = [['stock', 'Tồn kho'], ['recipes', 'Định mức'], ['avail', 'Còn bán'], ['moves', 'Sổ kho']];
  return (
    <div className="p-4 lg:p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center gap-2">
        <Package className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold">Kho nguyên liệu</h1>
      </div>
      <div className="flex gap-1 bg-white rounded-xl p-1 border border-border-soft w-fit">
        {tabs.map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)}
            className={'px-4 py-1.5 rounded-lg text-sm font-semibold ' + (tab === k ? 'bg-primary text-white' : 'text-muted')}>{l}</button>
        ))}
      </div>
      {tab === 'stock' && <StockTab isAdmin={isAdmin} />}
      {tab === 'recipes' && <RecipesTab isAdmin={isAdmin} />}
      {tab === 'avail' && <AvailabilityTab />}
      {tab === 'moves' && <MovementsTab />}
    </div>
  );
}

// ─── Tồn kho ────────────────────────────────────────────────────────────────
function StockTab({ isAdmin }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);     // nguyên liệu đang sửa / tạo mới
  const [op, setOp] = useState(null);         // { kind: 'in'|'waste'|'take', ing }

  const load = useCallback(async () => {
    try {
      const [list, s] = await Promise.all([Api.invIngredients({ q: q || undefined }), Api.invSummary()]);
      setRows(list); setSummary(s);
    } catch (e) { toast.err('Không tải được kho', e.message); }
  }, [q, toast]);
  useEffect(() => { load(); }, [load]);
  useSocket({ 'inventory:changed': () => load() });

  const remove = async (ing) => {
    if (!(await confirm({ title: `Ngừng theo dõi "${ing.name}"?`, message: 'Định mức các món dùng nguyên liệu này cũng bị xoá.', danger: true, okText: 'Xoá' }))) return;
    try { await Api.invRemove(ing.id); toast.ok('Đã xoá'); load(); } catch (e) { toast.err('Không xoá được', e.message); }
  };

  return (
    <>
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="Nguyên liệu" value={summary.ingredients} />
          <Stat label="Sắp hết" value={summary.low_stock} cls="text-amber-700" />
          <Stat label="Hết hàng" value={summary.out_of_stock} cls="text-red-700" />
          <Stat label="Giá trị tồn" value={fmt(summary.stock_value)} />
        </div>
      )}
      <div className="flex gap-2">
        <input className="field flex-1" placeholder="Tìm nguyên liệu…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-ghost" onClick={load}><RefreshCw className="w-4 h-4" /></button>
        {isAdmin && <button className="btn-primary" onClick={() => setEdit({ name: '', unit: 'kg', min_quantity: 0, cost_per_unit: 0, initial_quantity: 0 })}>
          <Plus className="w-4 h-4" /> Thêm</button>}
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-surface-low text-xs text-muted">
            <tr><th className="text-left p-3">Nguyên liệu</th><th className="text-right p-3">Tồn</th><th className="text-right p-3">Mức tối thiểu</th>
              <th className="text-right p-3">Giá vốn</th><th className="p-3">Tình trạng</th><th className="p-3" /></tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-muted">Chưa có nguyên liệu.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-border-soft">
                <td className="p-3 font-semibold">{r.name}{r.note && <div className="text-xs text-muted font-normal">{r.note}</div>}</td>
                <td className={'p-3 text-right font-bold ' + (r.quantity < 0 ? 'text-red-700' : '')}>{num(r.quantity)} {r.unit}</td>
                <td className="p-3 text-right text-muted">{num(r.min_quantity)} {r.unit}</td>
                <td className="p-3 text-right">{fmt(r.cost_per_unit)}/{r.unit}</td>
                <td className="p-3 text-center"><span className={'text-xs px-2 py-1 rounded-full font-semibold ' + LEVEL[r.level]?.cls}>{LEVEL[r.level]?.label}</span></td>
                <td className="p-3">
                  <div className="flex gap-1 justify-end">
                    <IconBtn title="Nhập hàng" onClick={() => setOp({ kind: 'in', ing: r })}><ArrowDownToLine className="w-4 h-4" /></IconBtn>
                    <IconBtn title="Báo huỷ hỏng" onClick={() => setOp({ kind: 'waste', ing: r })}><AlertTriangle className="w-4 h-4" /></IconBtn>
                    {isAdmin && <>
                      <IconBtn title="Kiểm kê" onClick={() => setOp({ kind: 'take', ing: r })}><ClipboardCheck className="w-4 h-4" /></IconBtn>
                      <IconBtn title="Sửa" onClick={() => setEdit(r)}><Edit2 className="w-4 h-4" /></IconBtn>
                      <IconBtn title="Xoá" onClick={() => remove(r)}><Trash2 className="w-4 h-4 text-red-600" /></IconBtn>
                    </>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && <IngredientModal ing={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); load(); }} />}
      {op && <StockOpModal op={op} onClose={() => setOp(null)} onDone={() => { setOp(null); load(); }} />}
    </>
  );
}

function IngredientModal({ ing, onClose, onDone }) {
  const toast = useToast();
  const isNew = !ing.id;
  const [f, setF] = useState({ ...ing });
  const save = async () => {
    const body = { name: f.name, unit: f.unit, min_quantity: Number(f.min_quantity) || 0, cost_per_unit: Number(f.cost_per_unit) || 0, note: f.note || undefined };
    try {
      if (isNew) await Api.invCreate({ ...body, initial_quantity: Number(f.initial_quantity) || 0 });
      else await Api.invUpdate(ing.id, body);
      toast.ok('Đã lưu'); onDone();
    } catch (e) { toast.err('Không lưu được', [e.message, ...(e.details || [])].join(' · ')); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Thêm nguyên liệu' : `Sửa ${ing.name}`}
      footer={<><button className="btn-ghost" onClick={onClose}>Huỷ</button><button className="btn-primary" onClick={save}><Save className="w-4 h-4" /> Lưu</button></>}>
      <div className="space-y-3">
        <L label="Tên"><input className="field" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></L>
        <div className="grid grid-cols-2 gap-3">
          <L label="Đơn vị"><input className="field" list="units" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></L>
          <L label="Cảnh báo khi còn ≤"><input type="number" step="any" className="field" value={f.min_quantity} onChange={(e) => setF({ ...f, min_quantity: e.target.value })} /></L>
          <L label="Giá vốn / đơn vị"><input type="number" className="field" value={f.cost_per_unit} onChange={(e) => setF({ ...f, cost_per_unit: e.target.value })} /></L>
          {isNew && <L label="Tồn ban đầu"><input type="number" step="any" className="field" value={f.initial_quantity} onChange={(e) => setF({ ...f, initial_quantity: e.target.value })} /></L>}
        </div>
        <L label="Ghi chú"><input className="field" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} /></L>
        <datalist id="units">{['kg', 'g', 'l', 'ml', 'quả', 'gói', 'hộp', 'chai', 'lon', 'bó'].map((u) => <option key={u} value={u} />)}</datalist>
      </div>
    </Modal>
  );
}

function StockOpModal({ op, onClose, onDone }) {
  const toast = useToast();
  const { kind, ing } = op;
  const [qty, setQty] = useState(kind === 'take' ? String(ing.quantity) : '');
  const [cost, setCost] = useState(String(ing.cost_per_unit || ''));
  const [note, setNote] = useState('');
  const title = { in: 'Nhập hàng', waste: 'Báo huỷ hỏng', take: 'Kiểm kê' }[kind];
  const save = async () => {
    const n = Number(qty);
    if (!(n >= 0) || (kind !== 'take' && n <= 0)) { toast.info('Nhập số lượng hợp lệ'); return; }
    try {
      if (kind === 'in') await Api.invStockIn(ing.id, { quantity: n, unit_cost: cost === '' ? undefined : Number(cost), note: note || undefined });
      if (kind === 'waste') await Api.invWaste(ing.id, { quantity: n, note: note || undefined });
      if (kind === 'take') await Api.invStocktake(ing.id, { actual_quantity: n, note: note || undefined });
      toast.ok(title, ing.name); onDone();
    } catch (e) { toast.err('Không ghi được', e.message); }
  };
  return (
    <Modal open onClose={onClose} title={`${title}: ${ing.name}`}
      footer={<><button className="btn-ghost" onClick={onClose}>Huỷ</button><button className="btn-primary" onClick={save}>Ghi sổ</button></>}>
      <div className="space-y-3">
        <div className="text-sm text-muted">Tồn hiện tại: <b className="text-on-surface">{num(ing.quantity)} {ing.unit}</b></div>
        <L label={kind === 'take' ? `Số đếm thực tế (${ing.unit})` : `Số lượng (${ing.unit})`}>
          <input type="number" step="any" autoFocus className="field" value={qty} onChange={(e) => setQty(e.target.value)} /></L>
        {kind === 'in' && <L label={`Đơn giá nhập / ${ing.unit}`}><input type="number" className="field" value={cost} onChange={(e) => setCost(e.target.value)} /></L>}
        <L label="Ghi chú"><input className="field" value={note} onChange={(e) => setNote(e.target.value)}
          placeholder={kind === 'in' ? 'Nhà cung cấp, số phiếu…' : kind === 'waste' ? 'Lý do huỷ' : ''} /></L>
      </div>
    </Modal>
  );
}

// ─── Định mức ───────────────────────────────────────────────────────────────
function RecipesTab({ isAdmin }) {
  const toast = useToast();
  const [menu, setMenu] = useState([]);
  const [ings, setIngs] = useState([]);
  const [recipes, setRecipes] = useState({});
  const [sel, setSel] = useState(null);
  const [lines, setLines] = useState([]);

  const load = useCallback(async () => {
    try {
      const [m, i, r] = await Promise.all([Api.invMenuAvailability(), Api.invIngredients(), Api.invRecipes()]);
      m.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
      setMenu(m); setIngs(i); setRecipes(r);
    } catch (e) { toast.err('Không tải được định mức', e.message); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const pick = (m) => {
    setSel(m);
    setLines((recipes[m.menu_item_id] || []).map((l) => ({ ingredient_id: l.ingredient_id, quantity: String(l.quantity) })));
  };
  const unitOf = useMemo(() => Object.fromEntries(ings.map((i) => [i.id, i.unit])), [ings]);

  const save = async () => {
    try {
      await Api.invSetRecipe(sel.menu_item_id, lines.filter((l) => l.ingredient_id).map((l) => ({ ingredient_id: l.ingredient_id, quantity: Number(l.quantity) })));
      toast.ok('Đã lưu định mức', sel.name); load();
    } catch (e) { toast.err('Không lưu được', [e.message, ...(e.details || [])].join(' · ')); }
  };

  return (
    <div className="grid md:grid-cols-[280px_1fr] gap-4">
      <div className="card p-2 max-h-[65vh] overflow-y-auto">
        {menu.map((m) => (
          <button key={m.menu_item_id} onClick={() => pick(m)}
            className={'w-full text-left px-3 py-2 rounded-lg text-sm flex justify-between ' + (sel?.menu_item_id === m.menu_item_id ? 'bg-primary text-white' : 'hover:bg-surface-low')}>
            <span className="truncate">{m.name}</span>
            <span className="text-xs opacity-70">{(recipes[m.menu_item_id] || []).length || '—'}</span>
          </button>
        ))}
      </div>
      <div className="card p-4">
        {!sel ? <div className="text-muted text-sm">Chọn một món để xem / sửa định mức cho 1 phần.</div> : (
          <div className="space-y-3">
            <div className="font-bold">{sel.name} — 1 phần dùng:</div>
            {lines.length === 0 && <div className="text-sm text-muted">Chưa khai báo: món này không trừ kho.</div>}
            {lines.map((l, idx) => (
              <div key={idx} className="flex gap-2 items-center">
                <select className="field flex-1 py-2" disabled={!isAdmin} value={l.ingredient_id}
                  onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, ingredient_id: e.target.value } : x)))}>
                  <option value="">— chọn nguyên liệu —</option>
                  {ings.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
                <input type="number" step="any" className="field w-28 py-2" disabled={!isAdmin} value={l.quantity}
                  onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} />
                <span className="text-xs text-muted w-10">{unitOf[l.ingredient_id] || ''}</span>
                {isAdmin && <IconBtn title="Bỏ" onClick={() => setLines(lines.filter((_, i) => i !== idx))}><Trash2 className="w-4 h-4 text-red-600" /></IconBtn>}
              </div>
            ))}
            {isAdmin && (
              <div className="flex gap-2">
                <button className="btn-ghost text-sm" onClick={() => setLines([...lines, { ingredient_id: '', quantity: '' }])}><Plus className="w-4 h-4" /> Thêm nguyên liệu</button>
                <button className="btn-primary text-sm ml-auto" onClick={save}><Save className="w-4 h-4" /> Lưu định mức</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Còn bán ────────────────────────────────────────────────────────────────
function AvailabilityTab() {
  const toast = useToast();
  const [rows, setRows] = useState([]);
  useEffect(() => { Api.invMenuAvailability().then(setRows).catch((e) => toast.err('Lỗi', e.message)); }, [toast]);
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-surface-low text-xs text-muted">
          <tr><th className="text-left p-3">Món</th><th className="text-right p-3">Còn làm được</th><th className="text-left p-3">Nguyên liệu giới hạn</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.menu_item_id} className="border-t border-border-soft">
              <td className="p-3">{r.name}</td>
              <td className={'p-3 text-right font-bold ' + (!r.tracked ? 'text-muted' : r.portions === 0 ? 'text-red-700' : r.portions < 10 ? 'text-amber-700' : '')}>
                {r.tracked ? `${r.portions} phần` : 'Không theo dõi'}</td>
              <td className="p-3 text-muted">{r.limiting_ingredient || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Sổ kho ─────────────────────────────────────────────────────────────────
function MovementsTab() {
  const toast = useToast();
  const [kind, setKind] = useState('');
  const [rows, setRows] = useState([]);
  useEffect(() => {
    Api.invMovements({ kind: kind || undefined, limit: 300 }).then(setRows).catch((e) => toast.err('Lỗi', e.message));
  }, [kind, toast]);
  return (
    <>
      <select className="field w-48 py-2" value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="">Tất cả</option>
        {Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-surface-low text-xs text-muted">
            <tr><th className="text-left p-3">Lúc</th><th className="text-left p-3">Nguyên liệu</th><th className="p-3">Loại</th>
              <th className="text-right p-3">Số lượng</th><th className="text-right p-3">Tồn sau</th><th className="text-left p-3">Chứng từ / ghi chú</th><th className="text-left p-3">Người ghi</th></tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id} className="border-t border-border-soft">
                <td className="p-3 whitespace-nowrap text-xs">{new Date(m.created_at).toLocaleString('vi-VN')}</td>
                <td className="p-3">{m.ingredient_name}</td>
                <td className="p-3 text-center text-xs">{KIND[m.kind] || m.kind}</td>
                <td className={'p-3 text-right font-semibold ' + (m.quantity < 0 ? 'text-red-700' : 'text-emerald-700')}>{m.quantity > 0 ? '+' : ''}{num(m.quantity)} {m.unit}</td>
                <td className="p-3 text-right">{num(m.balance_after)}</td>
                <td className="p-3 text-xs">{m.ref_code}{m.ref_code && m.note ? ' · ' : ''}{m.note}</td>
                <td className="p-3 text-xs">{m.created_by_name || 'Hệ thống'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Stat({ label, value, cls = '' }) {
  return <div className="card p-3"><div className="text-xs text-muted">{label}</div><div className={'text-xl font-bold ' + cls}>{value}</div></div>;
}
function L({ label, children }) {
  return <label className="block"><span className="text-xs text-muted">{label}</span><div className="mt-1">{children}</div></label>;
}
function IconBtn({ title, onClick, children }) {
  return <button title={title} onClick={onClick} className="p-1.5 rounded-lg hover:bg-surface-low text-on-surface-variant">{children}</button>;
}
