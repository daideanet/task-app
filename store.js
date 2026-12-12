'use strict';

// クラウド版の読み書き。保存先は Supabase。端末にも控えを持ち、電波がなくても使える

const SESSION_KEY = 'task-app.session';
const CACHE_PREFIX = 'task-app.cloud.';
const DEVICE_KEY = 'task-app.tasks'; // 同期する前の版が、端末内に保存していたキー

// キーの順番が違っても同じ内容なら同じ文字列にする（データベースは順番を変える）
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const byId = (list) => new Map(list.filter((t) => typeof t?.id === 'string').map((t) => [t.id, t]));
const sameList = (a, b) => stable([...byId(a)].sort()) === stable([...byId(b)].sort());

// タスクごとに比べる。前回の同期（base）から手元で変えたものは手元を、それ以外は相手を採用する
function merge(base, local, remote) {
  const [b, l, r] = [byId(base), byId(local), byId(remote)];
  const ids = new Set([...l.keys(), ...r.keys()]);
  return [...ids]
    .map((id) => (stable(l.get(id)) === stable(b.get(id)) ? r.get(id) : l.get(id)))
    .filter(Boolean);
}

class AuthError extends Error {
  constructor(message = 'login required') {
    super(message);
    this.auth = true;
  }
}

function createStore({ fetch, storage, config, now = Date.now } = {}) {
  const settings = config ?? window.TASK_CONFIG;
  const request = fetch ?? window.fetch.bind(window);
  const box = () => storage ?? window.localStorage;
  const base = settings.url.replace(/\/+$/, '');
  let version = 'none';
  let syncing = null;

  const readJson = (key) => {
    try {
      return JSON.parse(box().getItem(key));
    } catch {
      return null;
    }
  };
  const writeJson = (key, value) => box().setItem(key, JSON.stringify(value));
  const session = () => readJson(SESSION_KEY);

  // ---- ログイン ----

  async function authRequest(type, body) {
    const response = await request(`${base}/auth/v1/token?grant_type=${type}`, {
      method: 'POST',
      headers: { apikey: settings.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500 && response.status !== 429) throw new AuthError();
      throw new Error('auth failed');
    }
    const data = await response.json();
    const next = {
      access: data.access_token,
      refresh: data.refresh_token,
      expires: now() + data.expires_in * 1000,
      user: data.user.id,
    };
    writeJson(SESSION_KEY, next);
    return next;
  }

  async function signIn(email, password) {
    await authRequest('password', { email, password });
  }

  function signOut() {
    box().removeItem(SESSION_KEY); // 控えは残すので、未同期の変更は次のログインで送られる
    version = 'none';
  }

  async function token() {
    const current = session();
    if (!current) throw new AuthError();
    if (current.expires - now() > 60000) return current.access;
    try {
      return (await authRequest('refresh_token', { refresh_token: current.refresh })).access;
    } catch (error) {
      if (error.auth) signOut();
      throw error;
    }
  }

  // ---- 端末内の控え ----

  const cacheKey = () => CACHE_PREFIX + session().user;

  function cache() {
    const saved = readJson(cacheKey());
    if (saved) return saved;
    const old = readJson(DEVICE_KEY);
    const first = { base: [], local: Array.isArray(old) ? old : [] };
    writeJson(cacheKey(), first);
    if (old !== null) {
      // 引き継ぎは一度だけ。元のデータは別の名前で残す
      writeJson(`${DEVICE_KEY}.migrated`, old);
      box().removeItem(DEVICE_KEY);
    }
    return first;
  }

  // ---- 同期 ----

  async function rest(path, options = {}) {
    const access = await token();
    return request(`${base}/rest/v1/task_lists${path}`, {
      cache: 'no-store',
      ...options,
      headers: {
        apikey: settings.key,
        Authorization: `Bearer ${access}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
    });
  }

  async function pull() {
    const response = await rest('?select=tasks,version');
    if (response.status === 401) throw new AuthError();
    if (!response.ok) throw new Error('load failed');
    return (await response.json())[0] ?? null;
  }

  // 成功したら true。別の端末が先に保存していたら false
  async function push(tasks, row) {
    const response = row
      ? await rest(`?version=eq.${row.version}`, {
        method: 'PATCH',
        body: JSON.stringify({ tasks, version: row.version + 1 }),
      })
      : await rest('', { method: 'POST', body: JSON.stringify({ tasks }) });
    if (response.status === 401) throw new AuthError();
    if (response.status === 409) return false;
    if (!response.ok) throw new Error('save failed');
    return (await response.json()).length === 1;
  }

  async function exchange() {
    const key = cacheKey();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const row = await pull();
      const before = cache();
      const merged = merge(before.base, before.local, row?.tasks ?? []);
      const changed = !row || !sameList(merged, row.tasks);
      if (changed && !(await push(merged, row))) continue;
      // 送っている間に手元で変えた分は、結果の上に重ねてもう一度送る
      const local = merge(before.local, cache().local, merged);
      writeJson(key, { base: merged, local });
      if (sameList(local, merged)) return;
    }
    throw new Error('busy');
  }

  function sync() {
    syncing ??= exchange().finally(() => { syncing = null; });
    return syncing;
  }

  // ---- app.js が使う形 ----

  async function read() {
    if (!session()) throw new AuthError();
    let offline = false;
    cache();
    try {
      await sync();
    } catch (error) {
      if (error.auth) throw error;
      offline = true;
    }
    const raw = JSON.stringify(cache().local);
    return { raw, version: stable(cache().local), offline };
  }

  // 結果は 'saved' / 'merged'（他の端末の変更が加わった） / 'error'（端末には保存済み） / 'auth'
  async function save(tasks) {
    if (!session()) return 'auth';
    try {
      writeJson(cacheKey(), { base: cache().base, local: tasks });
      await sync();
    } catch (error) {
      return error.auth ? 'auth' : 'error';
    }
    return sameList(cache().local, tasks) ? 'saved' : 'merged';
  }

  return {
    read,
    save,
    adopt(next) { version = next; },
    flush: () => sync().then(() => 'saved', (error) => (error.auth ? 'auth' : 'error')),
    get version() { return version; },
    get unsaved() { return false; }, // 端末に先に書くので、閉じても失われない
    auth: {
      signedIn: () => Boolean(session()),
      signIn,
      signOut,
    },
    messages: {
      load: 'タスクを読み込めません。開き直してください。',
      save: 'オフラインです。この端末に保存しました。通信できるようになると同期します。',
    },
  };
}

if (typeof module !== 'undefined') module.exports = { createStore, merge, SESSION_KEY, CACHE_PREFIX, DEVICE_KEY };
