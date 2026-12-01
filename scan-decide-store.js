/* scan-decide-store.js: kho luu ben cho lop quyet dinh (bo nho nham lan, cau hinh, thiet lap an toan). IndexedDB cua app (idbGet/idbSet), roi ve localStorage. */
(function (root) {
  'use strict';
  const KEYS = { mem: 'scanDecideMemoryV1', cfg: 'scanDecideCfgV1', set: 'scanDecideSettingsV1' };
  const DEFAULT_SETTINGS = { quickApply: false, autoApplyOn: false, autoApplyMin: 95 };   // «Tu ap dung khi do tin cay >= X» mac dinh TAT

  function browserBackend() {
    const hasIdb = typeof idbGet === 'function' && typeof idbSet === 'function';
    const ls = () => { try { return root.localStorage || null; } catch (e) { return null; } };
    return {
      async get(k) {
        if (hasIdb) { try { const v = await idbGet(k); if (v != null) return v; } catch (e) { /* roi ve localStorage */ } }
        try { const s = ls() && ls().getItem(k); return s ? JSON.parse(s) : null; } catch (e) { return null; }
      },
      async set(k, v) {
        if (hasIdb) { try { await idbSet(k, v); return true; } catch (e) { /* roi ve localStorage */ } }
        try { if (ls()) { ls().setItem(k, JSON.stringify(v)); return true; } } catch (e) { /* day bo nho */ }
        return false;
      }
    };
  }

  function makeStore(be) {
    const cache = {}, aiDown = {};
    const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
    async function load(name, def) {
      if (!(name in cache)) { let v = null; try { v = await be.get(KEYS[name]); } catch (e) { v = null; } cache[name] = v == null ? null : v; }
      return cache[name] == null ? clone(def) : clone(cache[name]);
    }
    async function save(name, val) {
      cache[name] = clone(val);
      try { return !!(await be.set(KEYS[name], clone(val))); } catch (e) { return false; }
    }
    // chuyen 1 lan tu khoa localStorage cu sang kho moi (khong xoa khoa cu); chi chay khi kho moi con trong
    async function migrate(name, ls, legacyKeys) {
      if (!ls) return false;
      if ((await load(name, null)) != null) return false;
      for (const k of legacyKeys || []) {
        let raw = null; try { raw = ls.getItem(k); } catch (e) { raw = null; }
        if (!raw) continue;
        try { await save(name, JSON.parse(raw)); return true; } catch (e) { /* khoa cu hong: thu khoa ke tiep */ }
      }
      return false;
    }
    const freshMem = () => (root.ScanDecide && root.ScanDecide.newMemory ? root.ScanDecide.newMemory() : { v: 1, n: {}, by: {}, ver: 0 });
    return {
      load, save, migrate,
      async loadMemory() { const m = await load('mem', null); return m && m.n ? m : freshMem(); },
      saveMemory(m) { return save('mem', m); },
      clearMemory() { return save('mem', freshMem()); },
      async loadCfg() { return load('cfg', {}); },
      saveCfg(c) { return save('cfg', c); },
      async loadSettings() { return Object.assign({}, DEFAULT_SETTINGS, await load('set', {})); },
      async saveSettings(s) { return save('set', Object.assign({}, DEFAULT_SETTINGS, await load('set', {}), s || {})); },
      markAiDown(id) { aiDown[id] = Date.now(); },
      clearAiDown(id) { delete aiDown[id]; },
      aiDownIds() { return Object.keys(aiDown); }
    };
  }

  const api = Object.assign({ makeStore, KEYS, DEFAULT_SETTINGS }, makeStore(browserBackend()));
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ScanDecideStore = api;
})(typeof self !== 'undefined' ? self : this);
