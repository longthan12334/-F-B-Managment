// =============================================================================
//  Pager — chuyển trang cho danh sách phân trang ở server (T12-H8)
//  meta = { total, page, limit, pages } lấy từ API (Api.*Page).
// =============================================================================
import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export default function Pager({ meta, onPage, disabled }) {
  if (!meta) return null;
  const { total = 0, page = 1, limit = 0, pages = 1 } = meta;
  const from = total === 0 ? 0 : (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-border-soft text-sm">
      <span className="text-muted">
        {total === 0 ? 'Không có dòng nào' : `${from}–${to} / ${total.toLocaleString('vi-VN')} dòng`}
      </span>
      <div className="flex items-center gap-2">
        <button className="btn-ghost text-sm py-1.5" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="w-4 h-4" /> Trước
        </button>
        <span className="text-muted whitespace-nowrap">Trang {page}/{pages}</span>
        <button className="btn-ghost text-sm py-1.5" disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}>
          Sau <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
