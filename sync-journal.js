/* sync-journal.js — Nối hàng đợi đồng bộ Sheet ↔ hoàn tác ↔ nhật ký. Lõi thuần (không DOM, không mạng); attach() là phần nối trình duyệt. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.SyncJournal = api; api.attach(root); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var DEFAULT_CONFIG = { ledgerMax: 500, matchWindowMs: 600000, tickMs: 2000 };
  var LEDGER_KEY = 'qlx_sync_ledger';

  function str(v) { return v === undefined || v === null ? '' : String(v); }
  function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function mergeConfig(c) { return Object.assign({}, DEFAULT_CONFIG, c || {}); }
  function stateOf(rec) { return (rec.sync && rec.sync.state) || 'LOCAL'; }
  function isOpen(rec) { var st = stateOf(rec); return st === 'LOCAL' || st === 'PENDING'; }

  // job.stack[cột] = các giá trị chưa gửi theo thứ tự ghi (để biết hoàn tác xong còn gì phải gửi)
  function initJob(job) {
    job.stack = {};
    Object.keys(job.updates || {}).forEach(function (h) { job.stack[h] = [job.updates[h]]; });
    return job;
  }
  function revertPairs(fromState, toState) {
    var from = fromState || {};
    return Object.keys(toState || {}).filter(function (k) { return str(from[k]) !== str(toState[k]); })
      .map(function (k) { return { from: from[k], to: toState[k] }; });
  }
  function isRevert(pairs, from, to) {
    return str(from) !== str(to) && (pairs || []).some(function (p) { return str(p.from) === str(from) && str(p.to) === str(to); });
  }
  // Gộp thay đổi mới vào tác vụ CHƯA GỬI. pairs != null nghĩa là đang hoàn tác / làm lại:
  // giá trị đang chờ đúng là giá trị bị đảo -> huỷ khỏi hàng đợi thay vì gửi thêm.
  // Tác vụ cũ không có stack: không dám huỷ, ghi giá trị đích (an toàn).
  function mergeJob(job, updates, pairs) {
    var cancelled = [];
    job.updates = job.updates || {};
    Object.keys(updates || {}).forEach(function (h) {
      var to = updates[h];
      if (!has(job.updates, h)) {
        job.updates[h] = to;
        job.stack = job.stack || {};
        job.stack[h] = [to];
        return;
      }
      var from = job.updates[h], st = has(job.stack, h) ? job.stack[h] : null;
      if (st && isRevert(pairs, from, to)) {
        cancelled.push({ col: h, before: to, after: from });
        st.pop();
        if (!st.length) { delete job.updates[h]; delete job.stack[h]; return; }
      }
      job.updates[h] = to;
      if (st && str(st[st.length - 1]) !== str(to)) st.push(to);
    });
    return { cancelled: cancelled };
  }

  // Trường hàng Sheet trong 1 bản ghi nhật ký (đường dẫn «row<rowId>.<khóa>»)
  function rowChanges(rec) {
    if (!rec || !rec.extra || !rec.extra.sheet) return [];
    return (rec.changes || []).reduce(function (out, c) {
      var m = /^row(.*)\.([^.]+)$/.exec(str(c.path));
      if (m) out.push({ rowId: m[1], key: m[2], before: c.before, after: c.after });
      return out;
    }, []);
  }
  // Khớp theo dòng + giá trị SAU. Nhiều trường cùng giá trị -> không đoán giá trị TRƯỚC.
  function matchCells(changes, job) {
    return Object.keys((job && job.updates) || {}).reduce(function (out, h) {
      var v = job.updates[h];
      var hits = changes.filter(function (c) { return str(c.rowId) === str(job.rowId) && str(c.after) === str(v); });
      if (hits.length) out.push({ row: job.rowId, col: h, before: hits.length === 1 ? hits[0].before : null, after: v });
      return out;
    }, []);
  }

  function addToLedger(ledger, job, at, config) {
    ledger.push({ rowId: job.rowId, updates: Object.assign({}, job.updates), at: at, used: {} });
    var max = mergeConfig(config).ledgerMax;
    if (ledger.length > max) ledger.splice(0, ledger.length - max);
    return ledger;
  }
  // Đặt trạng thái đồng bộ: còn trong hàng đợi -> PENDING; đã gửi xong -> WRITTEN kèm dòng, cột.
  // Duyệt MỚI -> CŨ khi dò hàng đợi: 1 ô đang chờ chỉ thuộc bản ghi mới nhất tạo ra giá trị đó.
  function reconcile(records, queue, ledger, config) {
    var cfg = mergeConfig(config), changed = 0, claimed = {}, waiting = [];
    var list = records || [];
    for (var i = list.length - 1; i >= 0; i--) {
      var rec = list[i], rc = rowChanges(rec), pend = [];
      if (!rc.length || !isOpen(rec)) continue;
      (queue || []).forEach(function (j) {
        if (j.createdAt && rec.ts < j.createdAt - cfg.matchWindowMs) return;   // bản ghi cũ hơn hẳn tác vụ: không liên quan
        matchCells(rc, j).forEach(function (cell) {
          var k = str(j.id) + '|' + cell.row + '|' + cell.col;
          if (claimed[k]) return;
          claimed[k] = true;
          pend.push(cell);
        });
      });
      if (!pend.length) { waiting.unshift({ rec: rec, rc: rc }); continue; }
      if (stateOf(rec) !== 'PENDING') { rec.sync = { state: 'PENDING', cells: pend }; changed++; }
    }
    waiting.forEach(function (w) {   // CŨ -> MỚI: lần ghi sớm nhất thuộc thao tác sớm nhất
      var rec = w.rec, done = [];
      (ledger || []).forEach(function (e) {
        if (e.at < rec.ts - cfg.matchWindowMs) return;
        matchCells(w.rc, e).forEach(function (cell) {
          if (e.used[cell.col] && e.used[cell.col] !== rec.id) return;   // 1 lần ghi chỉ thuộc 1 bản ghi
          e.used[cell.col] = rec.id;
          done.push(cell);
        });
      });
      if (done.length) { rec.sync = { state: 'WRITTEN', cells: done }; changed++; }
      else if (stateOf(rec) === 'PENDING') { rec.sync = { state: 'LOCAL', cells: [] }; changed++; }   // bị giá trị mới thay trước khi gửi
    });
    return changed;
  }
  // Ô vừa bị huỷ khỏi hàng đợi -> bản ghi MỚI NHẤT tạo ra đúng thay đổi đó chuyển CANCELLED
  function markCancelled(records, rowId, cells) {
    var hit = [];
    (cells || []).forEach(function (cell) {
      for (var i = (records || []).length - 1; i >= 0; i--) {
        var rec = records[i], mine = hit.indexOf(rec) >= 0;
        if (!mine && !isOpen(rec)) continue;
        var found = rowChanges(rec).some(function (c) {
          return str(c.rowId) === str(rowId) && str(c.after) === str(cell.after) && str(c.before) === str(cell.before);
        });
        if (!found) continue;
        if (!mine) { rec.sync = { state: 'CANCELLED', cells: [] }; hit.push(rec); }
        rec.sync.cells.push({ row: rowId, col: cell.col, before: cell.before, after: cell.after });
        break;
      }
    });
    return hit.length;
  }
  // Người dùng bấm «Bỏ» 1 tác vụ trong danh sách đồng bộ treo
  function markDropped(records, job) {
    var n = 0, claimed = {};
    for (var i = (records || []).length - 1; i >= 0; i--) {
      var rec = records[i];
      if (!isOpen(rec)) continue;
      var cells = matchCells(rowChanges(rec), job).filter(function (c) { return !claimed[c.col]; });
      if (!cells.length) continue;
      cells.forEach(function (c) { claimed[c.col] = true; });
      rec.sync = { state: 'CANCELLED', cells: cells };
      n++;
    }
    return n;
  }

  function attach(win) {
    if (!win || !win.addEventListener) return;
    var ledger = [], lastSeen = '', dirty = true;
    try { ledger = JSON.parse(win.localStorage.getItem(LEDGER_KEY) || '[]') || []; } catch (e) { ledger = []; }
    function saveLedger() { try { win.localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger)); } catch (e) { /* đầy bộ nhớ: bỏ qua */ } }
    function history() { return win.ScanReview && win.ScanReview.history; }
    function apply(fn) {
      var H = history(), st = H && H.log();
      if (!st || !fn(st.records)) return;
      H.save();
      if (win.ScanHistoryUI) win.ScanHistoryUI.refresh();
    }
    win.addEventListener('qlx:sync', function (ev) {
      var d = (ev && ev.detail) || {};
      if (d.kind === 'written' && d.job) { addToLedger(ledger, d.job, Date.now()); saveLedger(); }
      else if (d.kind === 'cancelled') apply(function (r) { return markCancelled(r, d.rowId, d.cells); });
      else if (d.kind === 'dropped' && d.job) apply(function (r) { return markDropped(r, d.job); });
      dirty = true;
    });
    win.setInterval(function () {
      var H = history(), st = H && H.log();
      if (!st) return;
      var last = st.records[st.records.length - 1], seen = st.records.length + '|' + (last ? last.id : '');
      if (!dirty && seen === lastSeen) return;
      dirty = false;
      lastSeen = seen;
      var queue = win.SyncQueueAPI ? win.SyncQueueAPI.list() : [];
      apply(function (r) { var n = reconcile(r, queue, ledger); if (n) saveLedger(); return n; });
    }, DEFAULT_CONFIG.tickMs);
  }

  return { DEFAULT_CONFIG: DEFAULT_CONFIG, mergeConfig: mergeConfig, initJob: initJob, revertPairs: revertPairs, mergeJob: mergeJob,
    rowChanges: rowChanges, matchCells: matchCells, addToLedger: addToLedger, reconcile: reconcile, markCancelled: markCancelled,
    markDropped: markDropped, attach: attach };
});
