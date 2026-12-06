// =============================================================================
//  MODULE kitchen · DOMAIN — Phiếu bếp
// -----------------------------------------------------------------------------
//  Bếp không làm việc theo "đơn hàng" mà theo PHIẾU: mỗi bàn một phiếu, trên
//  phiếu là các món cần làm. Tầng này gom dòng món (lấy từ ordering) thành
//  phiếu, tính thời gian chờ và sắp xếp ưu tiên. Thuần tuý — không chạm CSDL.
// =============================================================================

const COLUMN = Object.freeze({
  QUEUED: 'queued',     // đã nhận, chưa nấu
  COOKING: 'cooking',   // đang nấu
  DONE: 'done',         // vừa ra món (giữ vài phút để hoàn tác)
});

const STATUS_TO_COLUMN = Object.freeze({
  confirmed: COLUMN.QUEUED,
  cooking: COLUMN.COOKING,
  served: COLUMN.DONE,
});

/** Số phút đã trôi qua từ `since` tới `now` (làm tròn xuống, không âm). */
function minutesSince(since, now = new Date()) {
  if (!since) return 0;
  const ms = new Date(now).getTime() - new Date(since).getTime();
  return Math.max(0, Math.floor(ms / 60000));
}

/** Món được tính là "đã vào bếp" từ lúc được duyệt (món khách QR) hoặc lúc nhập. */
const receivedAt = (item) => item.reviewed_at || item.created_at;

/**
 * Gom các dòng món thành phiếu bếp theo từng cột.
 * @param {Array} items      Dòng món từ ordering.listKitchenItems()
 * @param {object} opts
 * @param {number} opts.lateAfterMinutes  Chờ quá ngần này phút thì báo trễ
 * @param {Date}   [opts.now]
 */
function buildBoard(items = [], { lateAfterMinutes = 15, now = new Date() } = {}) {
  const columns = { [COLUMN.QUEUED]: new Map(), [COLUMN.COOKING]: new Map(), [COLUMN.DONE]: new Map() };

  for (const item of items) {
    const column = STATUS_TO_COLUMN[item.status];
    if (!column) continue;

    const bucket = columns[column];
    if (!bucket.has(item.order_id)) {
      bucket.set(item.order_id, {
        order_id: item.order_id,
        order_code: item.order_code,
        table_id: item.table_id,
        table_code: item.table_code,
        waiter_name: item.waiter_name,
        items: [],
        oldest_at: null,
      });
    }
    const ticket = bucket.get(item.order_id);
    const since = column === COLUMN.COOKING ? item.cooking_at || receivedAt(item) : receivedAt(item);
    const wait = minutesSince(receivedAt(item), now);

    ticket.items.push({
      id: item.id,
      item_name: item.item_name,
      quantity: item.quantity,
      notes: item.notes,
      source: item.source,
      status: item.status,
      received_at: receivedAt(item),
      cooking_at: item.cooking_at,
      served_at: item.served_at,
      wait_minutes: wait,
      is_late: column !== COLUMN.DONE && wait >= lateAfterMinutes,
    });
    if (!ticket.oldest_at || new Date(since) < new Date(ticket.oldest_at)) ticket.oldest_at = since;
  }

  const finish = (map, column) => [...map.values()]
    .map((t) => {
      const wait = minutesSince(t.oldest_at, now);
      return {
        ...t,
        column,
        wait_minutes: wait,
        is_late: column !== COLUMN.DONE && t.items.some((i) => i.is_late),
        total_quantity: t.items.reduce((s, i) => s + Number(i.quantity || 0), 0),
      };
    })
    // Phiếu trễ lên đầu, sau đó phiếu chờ lâu nhất. Cột "vừa xong": mới nhất lên đầu.
    .sort((a, b) => (column === COLUMN.DONE
      ? new Date(b.oldest_at) - new Date(a.oldest_at)
      : (Number(b.is_late) - Number(a.is_late)) || (new Date(a.oldest_at) - new Date(b.oldest_at))));

  const queued = finish(columns[COLUMN.QUEUED], COLUMN.QUEUED);
  const cooking = finish(columns[COLUMN.COOKING], COLUMN.COOKING);
  const done = finish(columns[COLUMN.DONE], COLUMN.DONE);

  return {
    queued,
    cooking,
    done,
    stats: {
      queued_items: queued.reduce((s, t) => s + t.items.length, 0),
      cooking_items: cooking.reduce((s, t) => s + t.items.length, 0),
      late_items: [...queued, ...cooking].reduce((s, t) => s + t.items.filter((i) => i.is_late).length, 0),
      late_after_minutes: lateAfterMinutes,
    },
  };
}

/**
 * Tổng hợp theo MÓN (không theo bàn): bếp nhìn "cần làm 7 phở bò" để nấu gộp.
 */
function aggregateByDish(items = []) {
  const map = new Map();
  for (const i of items) {
    if (i.status !== 'confirmed' && i.status !== 'cooking') continue;
    const key = i.menu_item_id || `custom:${i.item_name}`;
    const row = map.get(key) || { item_name: i.item_name, queued: 0, cooking: 0, tables: new Set() };
    if (i.status === 'confirmed') row.queued += Number(i.quantity || 0);
    else row.cooking += Number(i.quantity || 0);
    row.tables.add(i.table_code);
    map.set(key, row);
  }
  return [...map.values()]
    .map((r) => ({ ...r, tables: [...r.tables].sort(), total: r.queued + r.cooking }))
    .sort((a, b) => b.total - a.total || a.item_name.localeCompare(b.item_name, 'vi'));
}

module.exports = { COLUMN, minutesSince, buildBoard, aggregateByDish };
