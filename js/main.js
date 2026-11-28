// NQ CASINO — アプリ本体（ロビー / 部屋 / プレイヤー同期 / カメラ）
import * as THREE from 'three';
import { initNet, uid as _uid, now, dbGet, dbSet, dbUpdate, dbTx, listen, presence } from './net.js';
import * as net from './net.js';
import { Scene3D, BAC_SEATS, CHIN_SEATS, ROU_SEATS, TABLE_Y, colorFromId } from './scene.js';
import { Baccarat } from './baccarat.js';
import { Chinchiro } from './chinchiro.js';
import { Roulette } from './roulette.js';
import { initAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const TABLE_LABEL = { lobby: 'ロビー', bac: 'バカラ', chin: 'チンチロ', rou: 'ルーレット' };
const CAPACITY = { bac: BAC_SEATS, chin: CHIN_SEATS, rou: ROU_SEATS };

const CPU_NAMES = ['ラッキー', 'ハイローラー', 'ギャンブラー', 'ジョーカー', 'エース', 'クイーン'];

class App {
  constructor() {
    this.scene3d = new Scene3D($('view'));
    this.players = {};
    this.meta = null;
    this.settings = {};
    this.code = null;
    this.avatars = new Map();
    this.camKey = '';
  }
  get uid() { return net.uid; }
  get myTable() { return this.players[this.uid]?.table || 'lobby'; }
  get isHost() { return this.meta?.host === this.uid; }

  async boot() {
    $('nameInput').value = localStorage.getItem('nq_name') || CPU_NAMES[Math.floor(Math.random() * CPU_NAMES.length)] + Math.floor(Math.random() * 90 + 10);
    try {
      await initNet();
      $('netStatus').textContent = 'ONLINE';
      $('netStatus').classList.add('ok');
    } catch (e) {
      console.error(e);
      $('netStatus').textContent = '接続エラー: ' + e.message;
      return;
    }
    $('createBtn').onclick = () => this.createRoom();
    $('joinBtn').onclick = () => this.joinRoom($('codeInput').value.trim());
    const q = new URLSearchParams(location.search).get('room');
    if (q) $('codeInput').value = q;
    document.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => this.goTable(b.dataset.go); });
    $('leaveBtn').onclick = () => this.leave();
    $('copyBtn').onclick = () => {
      const url = `${location.origin}${location.pathname}?room=${this.code}`;
      navigator.clipboard?.writeText(url); this.toast('招待URLをコピーしました');
    };
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || !this.code) return;
      this.scene3d.lookOffset.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1).multiplyScalar(0.6);
    });
    document.addEventListener('pointerdown', initAudio, { once: false });
  }

  playerName() {
    const n = ($('nameInput').value || '').trim().slice(0, 12) || 'PLAYER';
    localStorage.setItem('nq_name', n);
    return n;
  }

  async createRoom() {
    const name = this.playerName();
    let code;
    for (let i = 0; i < 10; i++) {
      code = String(Math.floor(1000 + Math.random() * 9000));
      if (!(await dbGet(`rooms/${code}/meta`))) break;
    }
    const settings = {
      initialChips: Math.max(100, +$('initChips').value || 10000),
      chinParent: $('chinParent').value,
    };
    await dbSet(`rooms/${code}/meta`, { host: this.uid, createdAt: now(), settings });
    await this.enterRoom(code, name);
  }
  async joinRoom(code) {
    if (!/^\d{4}$/.test(code)) return this.toast('4桁のルームコードを入力してください');
    const meta = await dbGet(`rooms/${code}/meta`);
    if (!meta) return this.toast('部屋が見つかりません');
    await this.enterRoom(code, this.playerName());
  }
  async enterRoom(code, name) {
    initAudio();
    this.code = code;
    const meta = await dbGet(`rooms/${code}/meta`);
    this.settings = meta.settings || {};
    const me = await dbGet(`rooms/${code}/players/${this.uid}`);
    if (me) await dbUpdate(`rooms/${code}/players/${this.uid}`, { name, table: 'lobby' }); // チップは引き継ぎ
    else await dbSet(`rooms/${code}/players/${this.uid}`, { name, chips: this.settings.initialChips || 10000, joinedAt: now(), table: 'lobby' });
    presence(`rooms/${code}/players/${this.uid}/online`);
    history.replaceState(null, '', `?room=${code}`);
    this.bac = new Baccarat(this);
    this.chin = new Chinchiro(this);
    this.rou = new Roulette(this);
    listen(`rooms/${code}/meta`, (m) => { this.meta = m; this.settings = m?.settings || {}; this.renderHud(); });
    listen(`rooms/${code}/players`, (p) => { this.players = p || {}; this.onPlayers(); });
    listen(`rooms/${code}/bac`, (s) => this.bac.onState(s));
    listen(`rooms/${code}/chin`, (s) => this.chin.onState(s));
    listen(`rooms/${code}/rou`, (s) => this.rou.onState(s));
    $('title').classList.add('hidden');
    $('hud').classList.remove('hidden');
    $('roomCode').textContent = code;
    setInterval(() => this.hostTick(), 250);
    this.refreshCamera(true);
  }
  leave() {
    dbUpdate(`rooms/${this.code}/players/${this.uid}`, { online: false, table: 'lobby' }).finally(() => { location.href = location.pathname; });
  }

  hostTick() {
    // ホスト選出：オンラインで最古参のプレイヤー
    const online = Object.entries(this.players).filter(([, p]) => p.online).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
    if (online.length && online[0][0] === this.uid && this.meta && this.meta.host !== this.uid) dbUpdate(`rooms/${this.code}/meta`, { host: this.uid });
    if (!this.isHost) return;
    try { this.bac.hostTick(); } catch (e) { console.error(e); }
    try { this.chin.hostTick(); } catch (e) { console.error(e); }
    try { this.rou.hostTick(); } catch (e) { console.error(e); }
  }

  // ---------- 座席 ----------
  seatedAt(table) {
    return Object.entries(this.players)
      .filter(([, p]) => p.online && p.table === table)
      .sort((a, b) => a[1].joinedAt - b[1].joinedAt)
      .slice(0, CAPACITY[table] || 99)
      .map(([u]) => u);
  }
  seatIndex(table, u) { return this.seatedAt(table).indexOf(u); }

  goTable(t) {
    const cur = this.myTable;
    if (cur === 'rou' && this.rou.st.phase !== 'betting' && this.rou.st.bets?.[this.uid]) return this.toast('勝負中は席を立てません');
    if (cur === 'bac' && this.bac.st.phase !== 'betting' && this.bac.st.bets?.[this.uid]) return this.toast('勝負中は席を立てません');
    if (cur === 'chin' && this.chin.st.phase === 'roll' && (this.chin.st.order || []).includes(this.uid)) return this.toast('勝負中は席を立てません');
    if (t !== 'lobby' && this.seatedAt(t).length >= CAPACITY[t] && cur !== t) this.toast('満席のため観戦になります');
    dbUpdate(`rooms/${this.code}/players/${this.uid}`, { table: t });
  }

  async spendChips(amt) {
    const r = await dbTx(`rooms/${this.code}/players/${this.uid}/chips`, (c) => {
      if (c === null) return c;
      if (c < amt) return; // abort
      return c - amt;
    });
    return r.committed && r.snapshot.val() !== null;
  }
  addChips(u, d) { return dbTx(`rooms/${this.code}/players/${u}/chips`, (c) => (c || 0) + d); }

  // ---------- 表示 ----------
  onPlayers() {
    this.syncAvatars();
    this.renderHud();
    this.bac.syncStacks(); this.chin.syncStacks();
    this.bac.renderPanel(); this.chin.renderPanel(); this.rou.renderPanel();
    this.refreshCamera();
  }
  syncAvatars() {
    const s3 = this.scene3d;
    const seen = new Set();
    const lobby = Object.entries(this.players).filter(([, p]) => p.online && p.table === 'lobby').sort((a, b) => a[1].joinedAt - b[1].joinedAt).map(([u]) => u);
    for (const [u, p] of Object.entries(this.players)) {
      if (!p.online) continue;
      let av = this.avatars.get(u);
      if (!av) { av = s3.makeAvatar(colorFromId(u), p.name); s3.scene.add(av); this.avatars.set(u, av); }
      seen.add(u);
      av.userData.label.userData.draw(p.name, (p.chips ?? 0).toLocaleString());
      let pos, face;
      const tb = p.table;
      const si = tb === 'lobby' ? -1 : this.seatIndex(tb, u);
      if (tb === 'bac' && si >= 0) {
        const s = s3.bac.seats[si];
        pos = s3.bac.grp.localToWorld(new THREE.Vector3(s.x, 0, s.z));
        face = s3.bac.grp.localToWorld(new THREE.Vector3(0, 0, s3.bac.cz));
      } else if (tb === 'rou' && si >= 0) {
        const s = s3.rou.seats[si];
        pos = s3.rou.grp.localToWorld(new THREE.Vector3(s.x, 0, s.z));
        face = s3.rou.grp.localToWorld(s.ang === 0 ? new THREE.Vector3(0, 0, s.z) : new THREE.Vector3(s.x, 0, 0));
      } else if (tb === 'chin' && si >= 0) {
        const s = s3.chin.seats[si];
        pos = s3.chin.grp.localToWorld(new THREE.Vector3(s.x, 0, s.z));
        face = s3.chin.grp.position.clone();
      } else {
        // ロビー or 観戦：中央付近に立つ
        const i = Math.max(0, lobby.indexOf(u)), k = tb === 'lobby' ? i : 7 + Object.keys(this.players).indexOf(u);
        pos = new THREE.Vector3(((k % 5) - 2) * 0.9, 0, 2.6 + Math.floor(k / 5) * 0.9);
        if (tb === 'bac') pos = s3.bac.grp.position.clone().add(new THREE.Vector3(((k % 4) - 1.5) * 0.7, 0, 3.0));
        if (tb === 'chin') pos = s3.chin.grp.position.clone().add(new THREE.Vector3(((k % 4) - 1.5) * 0.7, 0, 3.0));
        if (tb === 'rou') pos = s3.rou.grp.position.clone().add(new THREE.Vector3(((k % 4) - 1.5) * 0.7, 0, 2.2));
        face = new THREE.Vector3(pos.x, 0, 0);
        pos.y = 0.15;
      }
      av.position.copy(pos);
      av.rotation.y = Math.atan2(face.x - pos.x, face.z - pos.z);
      av.visible = !(u === this.uid && tb !== 'lobby' && si >= 0);
    }
    for (const [u, av] of this.avatars) if (!seen.has(u)) { s3.scene.remove(av); this.avatars.delete(u); }
  }
  renderHud() {
    const me = this.players[this.uid];
    if (!me) return;
    const c = me.chips ?? 0;
    $('myChips').textContent = c.toLocaleString();
    $('myChips').classList.toggle('neg', c < 0);
    $('hostMark').classList.toggle('hidden', !this.isHost);
    document.querySelectorAll('[data-go]').forEach((b) => b.classList.toggle('sel', b.dataset.go === this.myTable));
    $('bacPanel').classList.toggle('hidden', this.myTable !== 'bac');
    $('chinPanel').classList.toggle('hidden', this.myTable !== 'chin');
    $('rouPanel').classList.toggle('hidden', this.myTable !== 'rou');
    const rows = Object.entries(this.players)
      .sort((a, b) => a[1].joinedAt - b[1].joinedAt)
      .map(([u, p]) => `<div class="pl ${p.online ? '' : 'off'} ${u === this.uid ? 'me' : ''}">
        <span class="nm">${u === this.meta?.host ? '👑' : ''}${esc(p.name)}</span>
        <span class="tb">${TABLE_LABEL[p.table] || ''}</span>
        <span class="ch ${p.chips < 0 ? 'neg' : ''}">${(p.chips ?? 0).toLocaleString()}</span></div>`).join('');
    $('playerList').innerHTML = rows;
  }

  refreshCamera(force = false) {
    if (!this.code) return;
    const s3 = this.scene3d, t = this.myTable;
    let want = null;
    if (t === 'bac') want = this.bac.cameraWanted();
    if (t === 'chin') want = this.chin.cameraWanted();
    if (t === 'rou') want = this.rou.cameraWanted();
    if (!want) {
      const si = t === 'lobby' ? -1 : this.seatIndex(t, this.uid);
      if (t === 'lobby') want = { key: 'lobby', orbit: true };
      else if (si < 0) {
        const g = t === 'bac' ? s3.bac.grp : t === 'rou' ? s3.rou.grp : s3.chin.grp;
        want = { key: 'spec-' + t, pos: g.localToWorld(new THREE.Vector3(0, 2.4, 3.2)), look: g.localToWorld(new THREE.Vector3(0, TABLE_Y, 0)) };
      } else if (t === 'bac') {
        const s = s3.bac.seats[si], cz = s3.bac.cz, k = 0.98;
        want = { key: 'bac-seat-' + si, pos: s3.bac.grp.localToWorld(new THREE.Vector3(s.x * k, 1.36, cz + (s.z - cz) * k)), look: s3.bac.grp.localToWorld(new THREE.Vector3(s.x * 0.15, TABLE_Y, cz + 0.45)) };
      } else if (t === 'rou') {
        const s = s3.rou.seats[si];
        const p = s.ang === 0 ? new THREE.Vector3(1.55, 1.4, 0.05) : new THREE.Vector3(s.x * 0.8, 1.4, 1.0);
        want = { key: 'rou-seat-' + si, pos: s3.rou.grp.localToWorld(p), look: s3.rou.grp.localToWorld(new THREE.Vector3(s.x * 0.3 + 0.05, TABLE_Y, -0.15)) };
      } else {
        const s = s3.chin.seats[si];
        want = { key: 'chin-seat-' + si, pos: s3.chin.grp.localToWorld(new THREE.Vector3(s.x * 0.95, 1.45, s.z * 0.95)), look: s3.chin.grp.localToWorld(new THREE.Vector3(0, TABLE_Y, 0)) };
      }
    }
    if (!force && want.key === this.camKey) return;
    this.camKey = want.key;
    if (want.orbit) s3.startOrbit();
    else s3.moveCamera(want.pos, want.look, want.dur || 1.3);
  }

  toast(msg) {
    const el = document.createElement('div'); el.className = 'toast'; el.textContent = msg;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }
  banner(html, cls = '', ms = 2500) {
    const el = $('banner');
    el.className = 'banner show ' + cls; el.innerHTML = html;
    clearTimeout(this._bt);
    this._bt = setTimeout(() => { el.className = 'banner'; }, ms);
  }
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const app = new App();
window.nqApp = app;
app.boot();
