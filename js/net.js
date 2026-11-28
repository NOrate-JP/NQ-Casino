// Firebase（匿名ログイン + Realtime Database）ラッパー
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getDatabase, ref, set, get, update, onValue, off, runTransaction, onDisconnect, remove,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

const ROOT = 'nqcasino';
let db = null, auth = null, offset = 0;
export let uid = null;

export async function initNet() {
  // 他ゲーム(Death Games等)の firebase-config.js をそのまま流用できるよう、書式をゆるく受け付ける
  let config = null;
  try {
    const CFG = await import('./firebase-config.js');
    config = CFG.firebaseConfig || CFG.default || CFG.config || null;
  } catch (e) { /* モジュールでない場合は下で読む */ }
  if (!config) {
    try {
      const txt = await (await fetch(new URL('./firebase-config.js', import.meta.url))).text();
      const s = txt.indexOf('{'), e = txt.lastIndexOf('}');
      if (s >= 0 && e > s) config = new Function('return (' + txt.slice(s, e + 1) + ')')();
    } catch (e) { /* noop */ }
  }
  config = config || window.firebaseConfig;
  if (!config) throw new Error('js/firebase-config.js が見つかりません');
  if (!config.databaseURL) throw new Error('firebaseConfig に databaseURL がありません（Realtime Databaseを有効にしてください）');
  const app = initializeApp(config, 'nqcasino');
  auth = getAuth(app);
  db = getDatabase(app);
  onValue(ref(db, '.info/serverTimeOffset'), (s) => { offset = s.val() || 0; });
  await new Promise((resolve, reject) => {
    const un = onAuthStateChanged(auth, (u) => {
      if (u) { uid = u.uid; un(); resolve(); }
    });
    signInAnonymously(auth).catch(reject);
  });
  return uid;
}

export const now = () => Date.now() + offset;
export const R = (path) => ref(db, `${ROOT}/${path}`);
export const dbSet = (p, v) => set(R(p), v);
export const dbUpdate = (p, v) => update(R(p), v);
export const dbGet = async (p) => (await get(R(p))).val();
export const dbRemove = (p) => remove(R(p));
export const dbTx = (p, fn) => runTransaction(R(p), fn);
export function listen(p, cb) {
  const r = R(p);
  const h = onValue(r, (s) => cb(s.val()));
  return () => off(r, 'value', h);
}
export function presence(p) {
  const r = R(p);
  onValue(ref(db, '.info/connected'), (s) => {
    if (s.val()) {
      onDisconnect(r).set(false);
      set(r, true);
    }
  });
}
