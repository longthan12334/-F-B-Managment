// =============================================================================
//  App.jsx — Router chính
//
//  Routes (theo role):
//
//    /login                    LoginPage
//    /order/:tableCode         PublicOrder      — public, khách quét QR tại bàn (không cần đăng nhập)
//    /reserve                  PublicReserve    — public, khách đặt bàn trước
//    /payment/result           PaymentResult    — public, cổng VNPay/MoMo chuyển khách về
//
//    /admin/inventory|loyalty|payments|reservations|kitchen  — module mới
//    /kitchen, /kitchen/inventory                            — role kitchen (KDS)
//    /cashier/reservations, /waiter/reservations             — đặt bàn trước
//
//    /admin/dashboard          AdminDashboard   ─┐
//    /admin/users              AdminUsers        │
//    /admin/menu               AdminMenu         ├─ bao trong AdminShell (sidebar)
//    /admin/tables             AdminTables       │
//    /admin/invoices           AdminInvoices     │
//    /admin/logs               AdminLogs        ─┘
//
//    /cashier/tables           CashierTables    ─┐
//    /cashier/detail/:code     CashierDetail     │
//    /cashier/orders           CashierOrders     ├─ bao trong AppShell (bottom-nav)
//    /cashier/stats            CashierStats      │
//    /waiter/tables            WaiterTables      │
//    /waiter/menu/:code        WaiterMenu        │
//    /profile                  Profile          ─┘
// =============================================================================
import React from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import LoginPage      from './auth/LoginPage';
import AppShell       from './components/AppShell';
import AdminShell     from './components/AdminShell';

import AdminDashboard from './pages/AdminDashboard';
import AdminUsers     from './pages/AdminUsers';
import AdminMenu      from './pages/AdminMenu';
import AdminTables    from './pages/AdminTables';
import AdminInvoices  from './pages/AdminInvoices';
import AdminLogs      from './pages/AdminLogs';

import CashierTables  from './pages/CashierTables';
import CashierDetail  from './pages/CashierDetail';
import CashierOrders  from './pages/CashierOrders';
import CashierStats   from './pages/CashierStats';
import WaiterTables   from './pages/WaiterTables';
import WaiterMenu     from './pages/WaiterMenu';
import Profile        from './pages/Profile';
import PublicOrder    from './pages/PublicOrder';
import GuestRequests  from './pages/GuestRequests';
import KitchenBoard   from './pages/KitchenBoard';
import StaffReservations from './pages/StaffReservations';
import PublicReserve  from './pages/PublicReserve';
import PaymentResult  from './pages/PaymentResult';
import AdminInventory from './pages/AdminInventory';
import AdminLoyalty   from './pages/AdminLoyalty';
import AdminPayments  from './pages/AdminPayments';

function defaultPath(role) {
  if (role === 'admin')   return '/admin/dashboard';
  if (role === 'cashier') return '/cashier/tables';
  if (role === 'waiter')  return '/waiter/tables';
  if (role === 'kitchen') return '/kitchen';
  return '/login';
}

function ProtectedRoute({ children, roles }) {
  const { user, booting } = useAuth();
  const loc = useLocation();
  if (booting) {
    return (
      <div className="h-screen flex items-center justify-center bg-primary text-white">
        <div className="animate-pulse">Đang tải…</div>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (roles && !roles.includes(user.role)) {
    return <Navigate to={defaultPath(user.role)} replace />;
  }
  return children;
}

function HomeRedirect() {
  const { user, booting } = useAuth();
  if (booting) return null;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={defaultPath(user.role)} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />

      {/* ── Công khai: khách quét mã QR tại bàn — KHÔNG cần đăng nhập ────── */}
      {/* :qrKey là qr_slug của bàn (chuỗi ngẫu nhiên). Vẫn chấp nhận mã bàn  */}
      {/* để các mã QR đã in từ bản cũ không bị vô hiệu.                      */}
      <Route path="/order/:qrKey" element={<PublicOrder />} />
      <Route path="/reserve" element={<PublicReserve />} />
      <Route path="/payment/result" element={<PaymentResult />} />

      {/* ── Admin (sidebar layout) ─────────────────────────────────────── */}
      <Route element={<ProtectedRoute roles={['admin']}><AdminShell /></ProtectedRoute>}>
        <Route path="/admin/dashboard" element={<AdminDashboard />} />
        <Route path="/admin/users"     element={<AdminUsers />} />
        <Route path="/admin/menu"      element={<AdminMenu />} />
        <Route path="/admin/tables"    element={<AdminTables />} />
        <Route path="/admin/invoices"  element={<AdminInvoices />} />
        <Route path="/admin/logs"      element={<AdminLogs />} />
        <Route path="/admin/inventory" element={<AdminInventory />} />
        <Route path="/admin/loyalty"   element={<AdminLoyalty />} />
        <Route path="/admin/payments"  element={<AdminPayments />} />
        <Route path="/admin/reservations" element={<StaffReservations />} />
        <Route path="/admin/kitchen"   element={<KitchenBoard />} />
      </Route>

      {/* ── POS (bottom-nav layout) ────────────────────────────────────── */}
      <Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
        <Route path="/cashier/tables"      element={<ProtectedRoute roles={['cashier','admin']}><CashierTables /></ProtectedRoute>} />
        <Route path="/cashier/detail/:code" element={<ProtectedRoute roles={['cashier','admin']}><CashierDetail /></ProtectedRoute>} />
        <Route path="/cashier/orders"      element={<ProtectedRoute roles={['cashier','admin']}><CashierOrders /></ProtectedRoute>} />
        <Route path="/cashier/stats"       element={<ProtectedRoute roles={['cashier','admin']}><CashierStats /></ProtectedRoute>} />
        <Route path="/cashier/guest-requests" element={<ProtectedRoute roles={['cashier','admin']}><GuestRequests /></ProtectedRoute>} />
        <Route path="/waiter/guest-requests"  element={<ProtectedRoute roles={['waiter','admin']}><GuestRequests /></ProtectedRoute>} />
        <Route path="/waiter/tables"       element={<ProtectedRoute roles={['waiter','admin']}><WaiterTables /></ProtectedRoute>} />
        <Route path="/waiter/menu/:code"   element={<ProtectedRoute roles={['waiter','cashier','admin']}><WaiterMenu /></ProtectedRoute>} />
        <Route path="/cashier/reservations" element={<ProtectedRoute roles={['cashier','admin']}><StaffReservations /></ProtectedRoute>} />
        <Route path="/waiter/reservations"  element={<ProtectedRoute roles={['waiter','admin']}><StaffReservations /></ProtectedRoute>} />
        <Route path="/kitchen"             element={<ProtectedRoute roles={['kitchen','admin']}><KitchenBoard /></ProtectedRoute>} />
        <Route path="/kitchen/inventory"   element={<ProtectedRoute roles={['kitchen','admin']}><AdminInventory /></ProtectedRoute>} />
        <Route path="/profile"             element={<ProtectedRoute><Profile /></ProtectedRoute>} />
      </Route>

      <Route path="/" element={<HomeRedirect />} />
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
  );
}
