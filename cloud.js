// Lock In cloud store: keeps every record in one Supabase table ("docs"),
// one row per record (col = collection, id, data = JSON), visible only to the
// signed-in owner (row level security). It offers the same small API the app
// used when it lived inside Claude: collection(c).onSnapshot/add and
// doc("c/id").set/update/delete/onSnapshot.
(function () {
  const URL = 'https://frzxztctzboiqaimwppj.supabase.co';
  const KEY = 'sb_publishable_TcTVYax3E4yXD5bUqB3plw_tjZ1iRNG'; // public by design
  if (!window.supabase || !window.supabase.createClient) return;
  const sb = window.supabase.createClient(URL, KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  const store = {};      // col -> Map(id -> data)
  const colSubs = {};    // col -> [fn]
  const docSubs = {};    // "col/id" -> [fn]
  let uid = null, live = false, chan = null;
  const clone = (o) => JSON.parse(JSON.stringify(o));

  const cacheKey = () => 'lockin-cache-' + uid;
  function saveCache() {
    try {
      const o = {};
      for (const c in store) o[c] = Object.fromEntries(store[c]);
      localStorage.setItem(cacheKey(), JSON.stringify(o));
    } catch (e) {}
  }
  function loadCache() {
    try {
      const o = JSON.parse(localStorage.getItem(cacheKey()) || 'null');
      if (!o) return false;
      for (const c in o) store[c] = new Map(Object.entries(o[c]));
      return true;
    } catch (e) { return false; }
  }

  const pending = new Set();
  let timer = 0;
  function emit(c) { pending.add(c); if (!timer) timer = setTimeout(flush, 0); }
  function flush() {
    timer = 0;
    const cs = [...pending];
    pending.clear();
    for (const c of cs) {
      const m = store[c] || new Map();
      const snap = {
        docs: [...m].map(([id, d]) => ({ id, data: () => clone(d) })),
        metadata: { fromCache: !live },
      };
      (colSubs[c] || []).forEach((f) => { try { f(snap); } catch (e) { console.error(e); } });
      for (const p in docSubs) {
        if (p.slice(0, p.indexOf('/')) !== c) continue;
        const id = p.slice(c.length + 1);
        const d = m.get(id);
        docSubs[p].forEach((f) => {
          try { f({ exists: d !== undefined, id, data: () => clone(d || {}) }); } catch (e) { console.error(e); }
        });
      }
    }
    if (uid) saveCache();
  }
  function emitAll() {
    new Set([
      ...Object.keys(colSubs), ...Object.keys(store),
      ...Object.keys(docSubs).map((p) => p.slice(0, p.indexOf('/'))),
    ]).forEach(emit);
  }

  function err(e) {
    const msg = (e && e.message) || 'eroare';
    const x = new Error(msg);
    x.code = (e && (e.status === 401 || e.code === 'PGRST301')) ? 'unauthenticated'
      : (!navigator.onLine || /fetch|network|load failed/i.test(msg)) ? 'unavailable'
      : (e && e.code) || 'error';
    return x;
  }

  let fetching = null;
  function fetchAll() {
    if (fetching) return fetching;
    fetching = (async () => {
      const fresh = {};
      const N = 1000;
      for (let from = 0; ; from += N) {
        const { data, error } = await sb.from('docs').select('col,id,data')
          .order('col').order('id').range(from, from + N - 1);
        if (error) throw err(error);
        for (const r of data) (fresh[r.col] = fresh[r.col] || new Map()).set(r.id, r.data);
        if (data.length < N) break;
      }
      for (const c in store) if (!fresh[c]) store[c] = new Map();
      Object.assign(store, fresh);
      live = true;
      emitAll();
    })().finally(() => { fetching = null; });
    return fetching;
  }

  function listen() {
    if (chan) sb.removeChannel(chan);
    chan = sb.channel('docs-' + uid)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, (p) => {
        const row = p.eventType === 'DELETE' ? p.old : p.new;
        if (!row || row.user_id !== uid || !row.col) return;
        const m = (store[row.col] = store[row.col] || new Map());
        if (p.eventType === 'DELETE') m.delete(row.id); else m.set(row.id, row.data);
        emit(row.col);
      })
      .subscribe((st) => { if (st === 'SUBSCRIBED' && live) fetchAll().catch(() => {}); });
  }

  async function put(c, id, d) {
    const m = (store[c] = store[c] || new Map());
    const prev = m.get(id);
    m.set(id, clone(d));
    emit(c);
    const { error } = await sb.from('docs')
      .upsert({ user_id: uid, col: c, id, data: d }, { onConflict: 'user_id,col,id' });
    if (error) {
      if (prev === undefined) m.delete(id); else m.set(id, prev);
      emit(c);
      throw err(error);
    }
  }
  async function update(c, id, patch) {
    const cur = store[c] && store[c].get(id);
    if (cur === undefined) { const x = new Error('not found'); x.code = 'not-found'; throw x; }
    return put(c, id, { ...cur, ...patch });
  }
  async function del(c, id) {
    const m = store[c];
    const prev = m && m.get(id);
    if (m) m.delete(id);
    emit(c);
    const { error } = await sb.from('docs').delete().eq('col', c).eq('id', id);
    if (error) {
      if (m && prev !== undefined) m.set(id, prev);
      emit(c);
      throw err(error);
    }
  }
  const newId = () => [...crypto.getRandomValues(new Uint8Array(12))]
    .map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);

  const db = {
    collection: (c) => ({
      onSnapshot(next) {
        (colSubs[c] = colSubs[c] || []).push(next);
        if (store[c] || live) emit(c);
        return () => { colSubs[c] = colSubs[c].filter((f) => f !== next); };
      },
      async add(d) { const id = newId(); await put(c, id, d); return { id }; },
    }),
    doc: (p) => {
      const i = p.indexOf('/');
      const c = p.slice(0, i), id = p.slice(i + 1);
      return {
        set: (d) => put(c, id, d),
        update: (d) => update(c, id, d),
        delete: () => del(c, id),
        onSnapshot(next) {
          (docSubs[p] = docSubs[p] || []).push(next);
          if (store[c] || live) emit(c);
          return () => { docSubs[p] = docSubs[p].filter((f) => f !== next); };
        },
      };
    },
  };

  async function start(session) {
    uid = session.user.id;
    live = false;
    for (const k in store) delete store[k];
    if (loadCache()) emitAll();
    listen();
    await fetchAll();
  }

  // Every record as {col, id, data}: for a backup file.
  function dump() {
    const out = [];
    for (const c in store) for (const [id, data] of store[c]) out.push({ col: c, id, data: clone(data) });
    return out;
  }
  // Writes records from a backup file, 200 at a time; the same ids replace what is there.
  async function importDocs(list, onProgress) {
    const rows = list.filter((r) => r && typeof r.col === 'string' && typeof r.id === 'string' && r.data && typeof r.data === 'object')
      .map((r) => ({ user_id: uid, col: r.col, id: r.id, data: r.data }));
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await sb.from('docs').upsert(rows.slice(i, i + 200), { onConflict: 'user_id,col,id' });
      if (error) throw err(error);
      if (onProgress) onProgress(Math.min(rows.length, i + 200), rows.length);
    }
    await fetchAll();
    return rows.length;
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && uid) fetchAll().catch(() => {}); });
  addEventListener('online', () => { if (uid) fetchAll().catch(() => {}); });

  // Leaving the account also wipes this device's copy of the data.
  async function signOut() {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith('lockin-cache-')) localStorage.removeItem(k);
    } catch (e) {}
    if (chan) { sb.removeChannel(chan); chan = null; }
    await sb.auth.signOut();
  }

  window.LockCloud = { sb, db, start, refresh: () => fetchAll(), dump, importDocs, signOut, isLive: () => live };
})();
