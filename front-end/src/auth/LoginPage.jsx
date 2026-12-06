// =============================================================================
//  LoginPage — "Phiếu vào ca": đăng nhập + redirect theo role
// -----------------------------------------------------------------------------
//  Giao diện theo bản tham chiếu docs/design/login-preview.html: thanh ray inox
//  treo phiếu order, form là phiếu in trên giấy ngà. CSS riêng ở ./login.css
//  (mọi selector nằm dưới .rm-login). Font tự host bằng @fontsource và chỉ trang
//  này dùng — các trang khác vẫn dùng Inter.
// =============================================================================
import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { useToast } from '../components/Toast';
import { ArrowRight, Eye, EyeOff, AlertCircle } from 'lucide-react';
import '@fontsource/fraunces/600.css';
import '@fontsource/fraunces/600-italic.css';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/500.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import './login.css';

// Phiếu order treo trên thanh ray — chỉ để trang trí (aria-hidden), nội dung tĩnh.
// t3 ("BÀN 12") chỉ hiện từ 1300px; peek ("MANG VỀ") ló ở mép phải, ẩn dưới 640px.
const TICKETS = [
  { cls: 't1', head: 'BÀN 04 · 21:58', rows: [[2, 'Phở bò tái'], [1, 'Quẩy'], [1, 'Gỏi cuốn tôm'], [2, 'Trà đá']], note: 'ghi chú: ít hành' },
  { cls: 't2', head: 'BÀN 07 · 22:05', rows: [[1, 'Cơm tấm sườn bì'], [1, 'Canh chua cá'], [2, 'Chè ba màu'], [3, 'Nước sấu']], note: 'ghi chú: không cay' },
  { cls: 't3', head: 'BÀN 12 · 22:11', rows: [[3, 'Cà phê sữa đá'], [1, 'Bánh flan']], note: ' ', stamp: 'ĐÃ THANH TOÁN' },
  { cls: 'peek', head: 'MANG VỀ · 22:14', rows: [[2, 'Bún chả'], [1, 'Nem rán']] },
];

const SERVER_TEXT = {
  checking: 'Đang kiểm tra máy chủ…',
  ok: 'Máy chủ sẵn sàng',
  down: 'Không kết nối được máy chủ',
};

export default function LoginPage() {
  const { user, login, booting } = useAuth();
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [caps, setCaps] = useState(false);
  const [fails, setFails] = useState(0); // số lần thất bại → đổi lớp rung để phiếu rung lại
  const now = useClock(30000);
  const server = useServerStatus();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  // Đã login thì đẩy về trang chính
  useEffect(() => {
    if (user && !booting) {
      const from = location.state?.from || defaultPath(user.role);
      navigate(from, { replace: true });
    }
  }, [user, booting]); // eslint-disable-line

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const me = await login(u.trim(), p);
      toast.ok('Đăng nhập thành công', me?.full_name || me?.username);
      navigate(defaultPath(me.role), { replace: true });
    } catch (e) {
      setErr(e.message || 'Đăng nhập thất bại');
      setFails((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  const checkCaps = (e) => setCaps(Boolean(e.getModifierState?.('CapsLock')));
  const shake = fails === 0 ? '' : fails % 2 ? ' shake-a' : ' shake-b';

  return (
    <main className="rm-login">
      <div className="rail" aria-hidden="true" />

      {TICKETS.map((t) => (
        <div key={t.cls} className={`hang ${t.cls}`} aria-hidden="true">
          <span className="clip" />
          <div className="tk">
            <p className="tk-head">{t.head}</p>
            {t.rows.map(([qty, name]) => (
              <div key={name} className="tk-row"><b>{qty}</b><span>{name}</span></div>
            ))}
            {t.note && <p className="tk-note">{t.note}</p>}
            {t.stamp && <span className="stamp">{t.stamp}</span>}
          </div>
        </div>
      ))}

      {/* Phiếu vào ca: form đăng nhập */}
      <div className="login">
        <span className="clip" aria-hidden="true" />
        <form className={`lt${shake}`} onSubmit={submit} aria-label="Đăng nhập">
          <header className="lt-head">
            <h1 className="brand-h">
              <img className="brand" src="/restomanager-logo.svg" alt="RestoManager" width="499" height="100" />
            </h1>
            <p className="kicker">PHIẾU VÀO CA</p>
            <p className="meta" aria-hidden="true">
              <span>{formatDate(now)}</span>
              <span>{formatTime(now)}</span>
              <span>{shiftOf(now.getHours())}</span>
            </p>
          </header>

          <hr className="cut" />

          <div className="fld">
            <label htmlFor="rm-username">Tên đăng nhập</label>
            <input id="rm-username" name="username" className="inp"
              autoComplete="username" autoFocus
              value={u} onChange={(e) => setU(e.target.value)} />
          </div>

          <div className="fld pw">
            <label htmlFor="rm-password">Mật khẩu</label>
            <input id="rm-password" name="password" className="inp"
              type={showPw ? 'text' : 'password'} autoComplete="current-password"
              value={p} onChange={(e) => setP(e.target.value)}
              onKeyDown={checkCaps} onKeyUp={checkCaps} onBlur={() => setCaps(false)}
              aria-describedby={caps ? 'rm-caps' : undefined} />
            <button type="button" className="eye"
              aria-label={showPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
              aria-pressed={showPw} aria-controls="rm-password"
              onClick={() => setShowPw((v) => !v)}>
              {showPw ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
            </button>
          </div>

          {caps && <p id="rm-caps" className="caps">⇪ Đang bật Caps Lock</p>}

          {err && (
            <div className="err" role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{err}</span>
            </div>
          )}

          <button type="submit" className="go" disabled={busy}>
            {busy
              ? <><span className="spin" aria-hidden="true" /><span>Đang đăng nhập…</span></>
              : <><span>Đăng nhập</span><ArrowRight size={18} strokeWidth={2.2} aria-hidden="true" /></>}
          </button>

          <hr className="cut" />

          <p className="lt-foot">Chưa có tài khoản? <b>Liên hệ quản lý</b> để được cấp.</p>
          <p className="thanks">CHÚC CA LÀM VIỆC SUÔN SẺ</p>
        </form>
      </div>

      <section className="pitch">
        <p className="eyebrow"><span className="eyebrow-line" aria-hidden="true" />Hệ thống quản lý nhà hàng</p>
        <h2 className="pitch-title">Từ gọi món đến hoá đơn,<br /><em>liền một nhịp.</em></h2>
        <p className="lede">Phục vụ, thu ngân và quản lý cùng nhìn một dòng đơn — cập nhật tức thì trên mọi máy trong quán.</p>
      </section>

      <footer className="foot">
        <span className={`status is-${server}`} role="status">
          <span className="dot" aria-hidden="true" />{SERVER_TEXT[server]}
        </span>
        <span>© {now.getFullYear()} RestoManager</span>
      </footer>
    </main>
  );
}

/** Giờ máy, cập nhật mỗi `ms` mili-giây; dọn interval khi rời trang. */
function useClock(ms) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** Hỏi /api/health/ready một lần khi mở trang, tối đa 4 giây: 'checking' | 'ok' | 'down'. */
function useServerStatus() {
  const [state, setState] = useState('checking');
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    let active = true;
    fetch('/api/health/ready', { signal: ctrl.signal, cache: 'no-store' })
      .then((r) => { if (active) setState(r.status === 200 ? 'ok' : 'down'); })
      .catch(() => { if (active) setState('down'); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); ctrl.abort(); };
  }, []);
  return state;
}

const pad2 = (n) => String(n).padStart(2, '0');
const formatDate = (d) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
const formatTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** 5–11h ca sáng, 11–17h ca chiều, 17–23h ca tối, còn lại ca đêm. */
function shiftOf(h) {
  if (h >= 5 && h < 11) return 'CA SÁNG';
  if (h >= 11 && h < 17) return 'CA CHIỀU';
  if (h >= 17 && h < 23) return 'CA TỐI';
  return 'CA ĐÊM';
}

function defaultPath(role) {
  if (role === 'admin')   return '/admin/dashboard';
  if (role === 'cashier') return '/cashier/tables';
  if (role === 'waiter')  return '/waiter/tables';
  return '/login';
}
