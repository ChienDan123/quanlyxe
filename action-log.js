/* action-log.js — Nhật ký hành động + hoàn tác chọn lọc. Hàm thuần: không DOM, không mạng. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ActionLog = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_CONFIG = { maxRecords: 5000, maxDays: 90, toastSeconds: 8, bulkConfirmMin: 5, aiBackUndo: false };
  var SRC = { USER: 'NGUOI_DUNG', AI: 'AI_KIEM', RULE: 'QUY_TAC_TU_DONG', SYNC: 'DONG_BO', BULK: 'HANG_LOAT' };
  var SRC_LABEL = { NGUOI_DUNG: 'Người dùng', AI_KIEM: 'AI kiểm', QUY_TAC_TU_DONG: 'Quy tắc tự động', DONG_BO: 'Đồng bộ', HANG_LOAT: 'Hàng loạt', UOC_LUONG: 'Ước lượng' };
  var TYPE_LABEL = {
    GAN_PHIEU: 'Gán phiếu vào xe', GHI_PHIEU_LA: 'Ghi phiếu lạ (AL–AP)', DA_KIEM_ANH: 'Tích Đã kiểm với ảnh',
    CHON_CA_XE: 'Chọn Cả xe', DOI_TRANG_THAI: 'Đổi trạng thái phiếu', SUA_TRUONG: 'Sửa trường',
    CHINH_KHUNG: 'Chỉnh khung ảnh', KY_CAM_KET: 'Ký cam kết', XOA_PHIEU_THUA: 'Xoá phiếu thừa',
    DONG_BO: 'Đồng bộ', HOAN_TAC: 'Hoàn tác', LAM_LAI: 'Làm lại', SUA_LAI: 'Sửa lại'
  };

  function mergeConfig(c) {
    var o = {}, k;
    for (k in DEFAULT_CONFIG) o[k] = DEFAULT_CONFIG[k];
    if (c) for (k in c) if (c[k] !== undefined) o[k] = c[k];
    return o;
  }
  function s(x) { return x == null ? '' : String(x); }
  function lc(x) { return s(x).toLowerCase(); }
  function normPlate(x) { return s(x).toUpperCase().replace(/[^0-9A-Z]/g, ''); }
  function nz(v) { return v === undefined ? null : v; }
  function clone(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }
  function same(a, b) { return JSON.stringify(nz(a)) === JSON.stringify(nz(b)); }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtTime(ts) { var d = new Date(ts); return p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()); }
  function nowOf(ctx) { return ctx && ctx.now != null ? ctx.now : Date.now(); }
  function isUserSrc(r) { return r.source === SRC.USER || r.source === SRC.BULK; }
  function isMeta(r) { return r.type === 'HOAN_TAC' || r.type === 'LAM_LAI'; }
  function isFlow(r, includeAI) { return !isMeta(r) && !r.estimated && (isUserSrc(r) || !!includeAI); }   // bản ghi «ước lượng» không có giá trị TRƯỚC: không bao giờ nằm trong luồng Quay lại
  function isPending(r) { return !!(r.sync && r.sync.state === 'PENDING'); }

  function setVal(state, p, v) { if (v === null || v === undefined) delete state[p]; else state[p] = clone(v); }
  function applyOps(state, ops) { ops.forEach(function (o) { setVal(state, o.path, o.to); }); }
  function applyChanges(state, changes, dir) {
    changes.forEach(function (c) { setVal(state, c.path, dir === 'before' ? c.before : c.after); });
  }

  function createStore(config) { return { config: mergeConfig(config), records: [], seq: 0 }; }
  function find(store, id) {
    for (var i = 0; i < store.records.length; i++) if (store.records[i].id === id) return store.records[i];
    return null;
  }

  function append(store, rec, ctx) {
    var now = nowOf(ctx), ts = rec.ts != null ? rec.ts : now;
    var r = {
      id: rec.id || ('a' + ts.toString(36) + '-' + (++store.seq)), ts: ts,
      source: rec.source || SRC.USER, actor: s(rec.actor), type: rec.type || 'SUA_TRUONG',
      ticketId: s(rec.ticketId), fileName: s(rec.fileName), ticketPlate: s(rec.ticketPlate),
      fromCar: s(rec.fromCar), toCar: s(rec.toCar),
      changes: (rec.changes || []).map(function (c) { return { path: c.path, before: clone(c.before), after: clone(c.after) }; }),
      sync: rec.sync ? clone(rec.sync) : { state: 'LOCAL', cells: [] },
      score: rec.score == null ? null : rec.score, reason: s(rec.reason),
      batchId: rec.batchId || null, plateMismatch: !!rec.plateMismatch,
      linkedTo: rec.linkedTo || null, undoOf: rec.undoOf || null, redoOf: rec.redoOf || null,
      undone: false, reverted: false, sheetWrites: clone(rec.sheetWrites) || [], estimated: !!rec.estimated,
      extra: rec.extra ? clone(rec.extra) : null
    };
    if (!r.sync.cells) r.sync.cells = [];
    store.records.push(r);
    return r;
  }

  // Ghi 1 thao tác: chụp TRƯỚC ngay lúc ghi, áp SAU vào state, thêm bản ghi. Không có gì đổi -> null.
  function commit(store, state, spec, ctx) {
    var vals = spec.values || {}, changes = [], p, rec = {}, k;
    for (p in vals) {
      if (!Object.prototype.hasOwnProperty.call(vals, p)) continue;
      var before = nz(state[p]);
      if (same(before, vals[p])) continue;
      changes.push({ path: p, before: clone(before), after: clone(vals[p]) });
    }
    if (!changes.length) return null;
    applyChanges(state, changes, 'after');
    for (k in spec) if (k !== 'values') rec[k] = spec[k];
    rec.changes = changes;
    return append(store, rec, ctx);
  }

  function lastToucher(store, rec, path) {
    var i = store.records.indexOf(rec), j, r, c;
    for (j = store.records.length - 1; j > i; j--) {
      r = store.records[j];
      if (r.undone || isMeta(r)) continue;
      for (c = 0; c < r.changes.length; c++) if (r.changes[c].path === path) return r;
    }
    return null;
  }

  // Xem trước hoàn tác 1 bản ghi. Trường đã bị thao tác sau sửa -> xung đột, không tự ghi đè.
  function planUndo(store, state, id, resolutions) {
    var rec = find(store, id), fail = function (e) { return { ok: false, error: e, needResolve: [], conflicts: [], ops: [], records: [] }; };
    if (!rec) return fail('KHONG_THAY');
    if (rec.undone) return fail('DA_HOAN_TAC');
    if (isMeta(rec)) return fail('LA_HOAN_TAC');
    if (rec.estimated) return fail('UOC_LUONG');   // không có giá trị TRƯỚC: không đoán để hoàn tác
    var ops = [], conflicts = [];
    rec.changes.forEach(function (c) {
      var cur = nz(state[c.path]);
      if (same(cur, c.after)) { ops.push({ path: c.path, from: cur, to: c.before }); return; }
      var by = lastToucher(store, rec, c.path), res = resolutions && resolutions[c.path];
      conflicts.push({ path: c.path, current: cur, expected: c.after, old: c.before, by: by ? by.id : null,
        byLabel: by ? 'đã bị đổi bởi ' + describe(by) : 'đã bị đổi', resolution: res || null });
      if (res === 'OLD') ops.push({ path: c.path, from: cur, to: c.before });
    });
    var unresolved = conflicts.filter(function (x) { return !x.resolution; });
    var cells = (rec.sync && rec.sync.cells) || [];
    var written = !!(rec.sync && rec.sync.state === 'WRITTEN');
    var sheetWrites = written ? cells.map(function (c) { return { row: c.row, col: c.col, expect: c.after, value: c.before, status: 'CHO' }; }) : [];
    var queueCancel = isPending(rec) ? [rec.id] : [];
    var cars = [];
    [rec.fromCar, rec.toCar].forEach(function (x) { if (x && cars.indexOf(x) < 0) cars.push(x); });
    return { ok: unresolved.length === 0, needResolve: unresolved, conflicts: conflicts, ops: ops, sheetWrites: sheetWrites,
      queueCancel: queueCancel, impact: { fields: ops.length, cars: cars, writesSheet: sheetWrites.length > 0, cancelsQueue: queueCancel.length > 0 },
      record: rec, records: [] };
  }

  function finishUndo(store, state, plan, opts) {
    var rec = plan.record;
    applyOps(state, plan.ops);
    rec.undone = true;
    if (plan.queueCancel.length) rec.sync.state = 'CANCELLED';
    var ur = append(store, {
      source: opts.source || SRC.USER, actor: opts.actor, type: 'HOAN_TAC', ticketId: rec.ticketId, fileName: rec.fileName,
      ticketPlate: rec.ticketPlate, fromCar: rec.toCar, toCar: rec.fromCar, undoOf: rec.id, batchId: opts.undoBatchId || null,
      changes: plan.ops.map(function (o) { return { path: o.path, before: o.from, after: o.to }; }),
      sheetWrites: plan.sheetWrites,
      sync: plan.sheetWrites.length
        ? { state: 'PENDING', cells: plan.sheetWrites.map(function (w) { return { row: w.row, col: w.col, before: w.expect, after: w.value }; }) }
        : { state: 'LOCAL', cells: [] }
    }, opts);
    return { ok: true, records: [ur], record: ur, sheetWrites: plan.sheetWrites, queueCancel: plan.queueCancel, needResolve: [] };
  }

  function undoRecord(store, state, id, opts) {
    opts = opts || {};
    var plan = planUndo(store, state, id, opts.resolutions);
    if (!plan.ok) return plan;
    return finishUndo(store, state, plan, opts);
  }

  // Hoàn tác nhiều bản ghi (đã sắp theo thứ tự cần đảo). Có xung đột chưa giải quyết -> không đổi gì.
  function undoMany(store, state, ids, opts) {
    opts = opts || {};
    var sim = Object.assign({}, state), plans = [], need = [], i, p;
    for (i = 0; i < ids.length; i++) {
      p = planUndo(store, sim, ids[i], opts.resolutions);
      if (p.error) return { ok: false, error: p.error, needResolve: [], records: [] };
      if (!p.ok) need = need.concat(p.needResolve); else applyOps(sim, p.ops);
      plans.push(p);
    }
    if (need.length) return { ok: false, needResolve: need, records: [], plans: plans };
    var o = Object.assign({}, opts, { undoBatchId: ids.length > 1 ? 'u_' + ids[0] : null });
    var out = { ok: true, records: [], sheetWrites: [], queueCancel: [], needResolve: [] };
    plans.forEach(function (pl) {
      var r = finishUndo(store, state, pl, o);
      out.records.push(r.record);
      out.sheetWrites = out.sheetWrites.concat(r.sheetWrites);
      out.queueCancel = out.queueCancel.concat(r.queueCancel);
    });
    out.record = out.records[0];
    return out;
  }

  function batchIds(store, batchId) {
    return store.records.filter(function (r) { return r.batchId === batchId && !r.undone && !isMeta(r); })
      .map(function (r) { return r.id; }).reverse();
  }
  function findStepTarget(store, includeAI) {
    for (var i = store.records.length - 1; i >= 0; i--) {
      var r = store.records[i];
      if (!r.undone && isFlow(r, includeAI)) return r;
    }
    return null;
  }
  function incAI(store, opts) { return opts && opts.includeAI != null ? !!opts.includeAI : !!store.config.aiBackUndo; }

  // Nút "Quay lại bước trước": mặc định chỉ đi qua thao tác NGƯỜI DÙNG (và lô do người dùng bấm).
  function undoStep(store, state, opts) {
    opts = opts || {};
    var t = findStepTarget(store, incAI(store, opts));
    if (!t) return { ok: false, error: 'KHONG_CO_BUOC', records: [], needResolve: [] };
    if (t.batchId) return undoMany(store, state, batchIds(store, t.batchId), opts);
    return undoRecord(store, state, t.id, opts);
  }

  function nextRedo(store) {
    var rs = store.records, i, r;
    for (i = rs.length - 1; i >= 0; i--) {
      r = rs[i];
      if (r.type === 'HOAN_TAC' && !r.reverted) {
        if (!r.batchId) return [r];
        return rs.filter(function (x) { return x.type === 'HOAN_TAC' && !x.reverted && x.batchId === r.batchId; }).reverse();
      }
      if (!isMeta(r) && !r.undone && isUserSrc(r)) return null; // thao tác mới của người dùng làm mất "Tới bước sau"
    }
    return null;
  }

  function redoStep(store, state, opts) {
    opts = opts || {};
    var g = nextRedo(store);
    if (!g) return { ok: false, error: 'KHONG_CO_BUOC', records: [], needResolve: [] };
    var sim = Object.assign({}, state), conflicts = [];
    g.forEach(function (ur) {
      ur.changes.forEach(function (c) {
        if (!same(sim[c.path], c.after)) conflicts.push({ path: c.path, current: nz(sim[c.path]), expected: c.after, old: c.before });
      });
      applyChanges(sim, ur.changes, 'before');
    });
    if (conflicts.length) return { ok: false, error: 'XUNG_DOT', needResolve: conflicts, records: [] };
    var out = { ok: true, records: [], sheetWrites: [], needResolve: [] };
    g.forEach(function (ur) {
      applyChanges(state, ur.changes, 'before');
      var orig = find(store, ur.undoOf);
      if (orig) { orig.undone = false; if (orig.sync && orig.sync.state === 'CANCELLED') orig.sync.state = 'PENDING'; }
      ur.reverted = true;
      var sw = (ur.sheetWrites || []).map(function (w) { return { row: w.row, col: w.col, expect: w.value, value: w.expect, status: 'CHO' }; });
      var lr = append(store, {
        source: opts.source || SRC.USER, actor: opts.actor, type: 'LAM_LAI', ticketId: ur.ticketId, fileName: ur.fileName,
        ticketPlate: ur.ticketPlate, fromCar: ur.toCar, toCar: ur.fromCar, redoOf: ur.id, sheetWrites: sw,
        changes: ur.changes.map(function (c) { return { path: c.path, before: c.after, after: c.before }; }),
        sync: sw.length ? { state: 'PENDING', cells: sw.map(function (w) { return { row: w.row, col: w.col, before: w.expect, after: w.value }; }) } : { state: 'LOCAL', cells: [] }
      }, opts);
      out.records.push(lr);
      out.sheetWrites = out.sheetWrites.concat(sw);
    });
    out.record = out.records[0];
    return out;
  }

  // "Quay lại trạng thái trước mục này": danh sách (mới -> cũ) các thao tác sẽ bị đảo.
  function planRestoreTo(store, id) {
    var i = store.records.indexOf(find(store, id)), out = [], j, r;
    if (i < 0) return out;
    for (j = store.records.length - 1; j >= i; j--) {
      r = store.records[j];
      if (!r.undone && !isMeta(r)) out.push(r);
    }
    return out;
  }
  function restoreTo(store, state, id, opts) {
    var ids = planRestoreTo(store, id).map(function (r) { return r.id; });
    if (!ids.length) return { ok: false, error: 'KHONG_CO_BUOC', records: [], needResolve: [] };
    return undoMany(store, state, ids, opts);
  }

  // "Sửa lại thành…": ghi thao tác mới liên kết tới mục gốc.
  function amend(store, state, id, values, ctx) {
    var o = find(store, id);
    if (!o) return null;
    return commit(store, state, { source: (ctx && ctx.source) || SRC.USER, actor: ctx && ctx.actor, type: 'SUA_LAI', ticketId: o.ticketId,
      fileName: o.fileName, ticketPlate: o.ticketPlate, fromCar: o.toCar, toCar: (ctx && ctx.toCar) || o.toCar, linkedTo: o.id, values: values }, ctx);
  }

  function setSync(store, id, sync) {
    var r = find(store, id);
    if (!r) return false;
    r.sync = clone(sync);
    if (!r.sync.cells) r.sync.cells = [];
    return true;
  }
  function pendingQueue(store) { return store.records.filter(function (r) { return isPending(r) && !r.undone; }); }
  function cancelPending(store, id) {
    var r = find(store, id);
    if (!r || !isPending(r)) return false;
    r.sync.state = 'CANCELLED';
    return true;
  }
  // Trước khi ghi Sheet: giá trị thật hiện tại phải bằng giá trị app đã ghi.
  function verifySheetWrite(w, actual) { return s(w.expect) === s(actual) ? 'OK' : 'XUNG_DOT'; }

  // AI trả muộn: không đè quyết định người dùng, không áp lên phiếu đã đổi phiên bản.
  function guardAiResult(ticket, baseVersion, ai) {
    if (!ticket) return { apply: false, flag: null, reason: 'KHONG_CO_PHIEU' };
    if (ticket.userLocked) return { apply: false, flag: ai && ai.agree === false ? 'AI: nghi vấn' : null, reason: 'KHOA_NGUOI_DUNG' };
    if (ticket.version !== baseVersion) return { apply: false, flag: null, reason: 'PHIEN_BAN_DA_DOI' };
    return { apply: true, flag: null, reason: 'OK' };
  }

  function describe(r) {
    return [TYPE_LABEL[r.type] || r.type, r.ticketId, r.ticketPlate, fmtTime(r.ts)].filter(Boolean).join(' · ');
  }
  function undoLabel(store, opts) {
    var t = findStepTarget(store, incAI(store, opts));
    if (!t) return 'Quay lại: không có bước nào';
    if (t.batchId) return 'Hoàn tác: Hàng loạt ' + batchIds(store, t.batchId).length + ' phiếu · ' + fmtTime(t.ts);
    return 'Hoàn tác: ' + describe(t);
  }
  function redoLabel(store) {
    var g = nextRedo(store);
    if (!g) return 'Tới bước sau: không có bước nào';
    var o = find(store, g[0].undoOf) || g[0];
    return g.length > 1 ? 'Làm lại: Hàng loạt ' + g.length + ' phiếu · ' + fmtTime(o.ts) : 'Làm lại: ' + describe(o);
  }

  function prune(store, now) {
    now = now == null ? Date.now() : now;
    var cfg = store.config, cutoff = now - cfg.maxDays * 86400000, before = store.records.length;
    store.records = store.records.filter(function (r) { return isPending(r) || r.ts >= cutoff; });
    var excess = store.records.length - cfg.maxRecords;
    if (excess > 0) {
      store.records = store.records.filter(function (r) {
        if (excess > 0 && !isPending(r)) { excess--; return false; }
        return true;
      });
    }
    return before - store.records.length;
  }
  function exportJSON(store) { return JSON.stringify({ version: 1, exportedAt: Date.now(), records: store.records }); }
  function importJSON(store, text) {
    var data = JSON.parse(text), list = Array.isArray(data) ? data : data && data.records;
    if (!Array.isArray(list)) throw new Error('File nhật ký không hợp lệ');
    var have = {}, added = 0, skipped = 0;
    store.records.forEach(function (r) { have[r.id] = 1; });
    list.forEach(function (r) {
      if (!r || !r.id || have[r.id]) { skipped++; return; }
      have[r.id] = 1; store.records.push(r); added++;
    });
    store.records.sort(function (a, b) { return a.ts - b.ts; });
    return { added: added, skipped: skipped };
  }

  function rangeStart(c, now) {
    switch (c.range) {
      case '30m': return now - 30 * 60000;
      case '1h': return now - 3600000;
      case 'today': var d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime();
      case 'custom': return c.from != null ? c.from : -Infinity;
      default: return -Infinity;
    }
  }
  function filterRecords(records, c, now) {
    c = c || {}; now = now == null ? Date.now() : now;
    var from = rangeStart(c, now), to = (c.range === 'custom' && c.to != null) ? c.to : Infinity;
    var plate = normPlate(c.plate), tq = lc(c.ticketQuery), q = lc(c.text);
    return records.slice().reverse().filter(function (r) {
      if (r.ts < from || r.ts > to) return false;
      if (c.hideAI && r.source === SRC.AI) return false;
      if (c.types && c.types.length && c.types.indexOf(r.type) < 0) return false;
      if (plate && normPlate(r.fromCar).indexOf(plate) < 0 && normPlate(r.toCar).indexOf(plate) < 0) return false;
      if (tq && lc(r.ticketId + ' ' + r.fileName).indexOf(tq) < 0) return false;
      if (c.syncState && (r.sync ? r.sync.state : 'LOCAL') !== c.syncState) return false;
      if (c.onlyMine && !(isUserSrc(r) && (!c.me || r.actor === c.me))) return false;
      if (c.onlyWritten && !(r.sync && r.sync.state === 'WRITTEN')) return false;
      if (c.onlyBulk && !r.batchId) return false;
      if (c.plateMismatch && !r.plateMismatch) return false;
      if (q && lc([TYPE_LABEL[r.type] || r.type, r.ticketId, r.fileName, r.ticketPlate, r.fromCar, r.toCar, r.actor, r.reason].join(' ')).indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return b.ts - a.ts; });
  }
  function facetCounts(records, c, now) {
    c = c || {};
    var base = filterRecords(records, { range: c.range, from: c.from, to: c.to }, now);
    var out = { total: base.length, ai: 0, mine: 0, written: 0, bulk: 0, mismatch: 0, bySync: {}, byType: {} };
    base.forEach(function (r) {
      var st = r.sync ? r.sync.state : 'LOCAL';
      if (r.source === SRC.AI) out.ai++;
      if (isUserSrc(r) && (!c.me || r.actor === c.me)) out.mine++;
      if (st === 'WRITTEN') out.written++;
      if (r.batchId) out.bulk++;
      if (r.plateMismatch) out.mismatch++;
      out.bySync[st] = (out.bySync[st] || 0) + 1;
      out.byType[r.type] = (out.byType[r.type] || 0) + 1;
    });
    return out;
  }
  // Gộp lô thành 1 dòng gập được (đầu vào đã sắp mới -> cũ).
  function groupRows(list) {
    var rows = [], seen = {};
    list.forEach(function (r) {
      if (!r.batchId) { rows.push({ kind: 'one', rec: r, ts: r.ts }); return; }
      if (seen[r.batchId]) { seen[r.batchId].items.push(r); return; }
      var b = { kind: 'batch', batchId: r.batchId, items: [r], ts: r.ts };
      seen[r.batchId] = b; rows.push(b);
    });
    return rows;
  }
  // Ảo hoá danh sách: chỉ dựng các dòng đang nhìn thấy.
  function windowRows(total, scrollTop, rowH, viewH, overscan) {
    var start = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
    var end = Math.min(total, Math.ceil((scrollTop + viewH) / rowH) + overscan);
    return { start: start, end: end, padTop: start * rowH, padBottom: (total - end) * rowH };
  }

  return {
    DEFAULT_CONFIG: DEFAULT_CONFIG, SRC: SRC, SRC_LABEL: SRC_LABEL, TYPE_LABEL: TYPE_LABEL, mergeConfig: mergeConfig,
    createStore: createStore, append: append, commit: commit, find: find, planUndo: planUndo, undoRecord: undoRecord,
    undoMany: undoMany, undoStep: undoStep, redoStep: redoStep, nextRedo: nextRedo, planRestoreTo: planRestoreTo,
    restoreTo: restoreTo, amend: amend, setSync: setSync, pendingQueue: pendingQueue, cancelPending: cancelPending,
    verifySheetWrite: verifySheetWrite, guardAiResult: guardAiResult, describe: describe, undoLabel: undoLabel,
    redoLabel: redoLabel, prune: prune, exportJSON: exportJSON, importJSON: importJSON, filterRecords: filterRecords,
    facetCounts: facetCounts, groupRows: groupRows, windowRows: windowRows, applyChanges: applyChanges
  };
});
