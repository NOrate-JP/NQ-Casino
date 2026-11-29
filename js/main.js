// NQ CASINO — アプリ本体（部屋 / 歩行ロビー / 着席・観戦 / CPU / カメラ）
import * as THREE from 'three';
import { initNet, now, dbGet, dbSet, dbUpdate, dbTx, dbRemove, listen, presence } from './net.js';
import * as net from './net.js';
import { Scene3D, BAC_SEATS, CHIN_SEATS, ROU_SEATS, TABLE_Y, colorFromId } from './scene.js';
import { Baccarat } from './baccarat.js';
import { Chinchiro } from './chinchiro.js';
import { Roulette } from './roulette.js';
import { Walker } from './walk.js';
import { cpuName } from './cpu.js';
import { initAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const TABLE_LABEL = { lobby: 'フロア', bac: 'バカラ', chin: 'チンチロ', rou: 'ルーレット' };
const CAPACITY = { bac: BAC_SEATS, chin: CHIN_SEATS, rou: ROU_SEATS };
const NAMES = ['ラッキー', 'ハイローラー', 'ギャンブラー', 'ジョーカー', 'エース', 'クイーン'];

class App {
  constructor() {
    this.scene3d = new Scene3D($('view'));
    this.players = {};
    this.meta = null;
    this.settings = {};
    this.code = null;
    this.avatars = new Map();
    this.camKey = '';
    this.prevTable = null;
  }
  get uid() { return net.uid; }
  get me() { return this.players[this.uid]; }
  get myTable() { return this.me?.table || 'lobby'; }
  get isHost() { return this.meta?.host === this.uid; }
  get games() { return { bac: this.bac, chin: this.chin, rou: this.rou }; }
  capacity(t) { return CAPACITY[t] || 0; }
  // 自分が席に着いてプレイ中か（観戦/満席でない）
  isSeated(t = this.myTable) { return t !== 'lobby' && this.seatIndex(t, this.uid) >= 0; }

  async boot() {
    $('nameInput').value = localStorage.getItem('nq_name') || NAMES[Math.floor(Math.random() * NAMES.length)] + Math.floor(Math.random() * 90 + 10);
    try {
      await initNet();
      $('netStatus').textContent = 'ONLINE'; $('netStatus').classList.add('ok');
    } catch (e) {
      console.error(e);
      $('netStatus').textContent = '接続エラー: ' + e.message;
      return;
    }
    $('createBtn').onclick = () => this.createRoom();
    $('joinBtn').onclick = () => this.joinRoom($('codeInput').value.trim());
    const q = new URLSearchParams(location.search).get('room');
    if (q) $('codeInput').value = q;
    $('standBtn').onclick = () => this.standUp();
    $('leaveBtn').onclick = () => this.leave();
    $('copyBtn').onclick = () => {
      navigator.clipboard?.writeText(`${location.origin}${location.pathname}?room=${this.code}`);
      this.toast('招待URLをコピーしました');
    };
    $('cpuBtn').onclick = () => $('cpuModal').classList.toggle('hidden');
    $('cpuClose').onclick = () => $('cpuModal').classList.add('hidden');
    $('cpuAdd').onclick = () => this.addCpus($('cpuTable').value, +$('cpuCount').value);
    $('cpuRemove').onclick = () => this.removeCpus($('cpuTable').value);
    $('cpuRemoveAll').onclick = () => this.removeCpus(null);
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || !this.code) return;
      this.scene3d.lookOffset.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1).multiplyScalar(0.6);
    });
    document.addEventListener('pointerdown', initAudio);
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
    const settings = { initialChips: Math.max(100, +$('initChips').value || 10000), chinParent: $('chinParent').value };
    await dbSet(`rooms/${code}/meta`, { host: this.uid, createdAt: now(), settings });
    await this.enterRoom(code, name);
  }
  async joinRoom(code) {
    if (!/^\d{4}$/.test(code)) return this.toast('4桁のルームコードを入力してください');
    if (!(await dbGet(`rooms/${code}/meta`))) return this.toast('部屋が見つかりません');
    await this.enterRoom(code, this.playerName());
  }
  async enterRoom(code, name) {
    initAudio();
    this.code = code;
    const meta = await dbGet(`rooms/${code}/meta`);
    this.settings = meta.settings || {};
    const spawn = { x: +(Math.random() * 2 - 1).toFixed(2), z: 6.8, r: Math.PI };
    const me = await dbGet(`rooms/${code}/players/${this.uid}`);
    if (me) await dbUpdate(`rooms/${code}/players/${this.uid}`, { name, table: 'lobby', mode: 'play', pos: spawn }); // チップは引き継ぎ
    else await dbSet(`rooms/${code}/players/${this.uid}`, { name, chips: this.settings.initialChips || 10000, joinedAt: now(), table: 'lobby', mode: 'play', pos: spawn });
    presence(`rooms/${code}/players/${this.uid}/online`);
    history.replaceState(null, '', `?room=${code}`);
    this.walker = new Walker(this);
    this.walker.pos.set(spawn.x, 0, spawn.z); this.walker.yaw = 0;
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
    this.scene3d.updaters.add((dt) => this.frame(dt));
  }
  leave() {
    dbUpdate(`rooms/${this.code}/players/${this.uid}`, { online: false, table: 'lobby' }).finally(() => { location.href = location.pathname; });
  }

  // ---------- 着席 / 観戦 / 立つ ----------
  busyAt(t) {
    const g = this.games[t]; if (!g) return false;
    return g.isBusy(this.uid);
  }
  sit(t, mode) {
    if (this.myTable !== 'lobby') return;
    if (mode === 'play' && this.seatedAt(t).length >= CAPACITY[t]) { this.toast('満席です。観戦で入ります'); mode = 'watch'; }
    this.walker.setActive(false);
    dbUpdate(`rooms/${this.code}/players/${this.uid}`, { table: t, mode });
  }
  standUp() {
    const t = this.myTable;
    if (t === 'lobby') return;
    if (this.busyAt(t)) return this.toast('勝負中は席を立てません');
    const sp = this.scene3d.spots[t];
    const yaw = Math.atan2(-(sp.x - sp.stand[0]), -(sp.z - sp.stand[1]));
    dbUpdate(`rooms/${this.code}/players/${this.uid}`, { table: 'lobby', mode: 'play' });
    this.walker.setActive(true, [sp.stand[0], sp.stand[1], yaw + Math.PI]);
  }

  // ---------- 座席 ----------
  seatedAt(table) {
    return Object.entries(this.players)
      .filter(([, p]) => p.online && p.table === table && p.mode !== 'watch')
      .sort((a, b) => a[1].joinedAt - b[1].joinedAt)
      .slice(0, CAPACITY[table] || 99)
      .map(([u]) => u);
  }
  seatIndex(table, u) { return this.seatedAt(table).indexOf(u); }
  humansAt(table) { return Object.values(this.players).some((p) => p.online && !p.isCpu && p.table === table); }
  isCpu(u) { return !!this.players[u]?.isCpu; }
  cpusAt(table) { return this.seatedAt(table).filter((u) => this.isCpu(u)); }

  // ---------- チップ ----------
  async spendFor(u, amt) {
    const r = await dbTx(`rooms/${this.code}/players/${u}/chips`, (c) => {
      if (c === null) return c;
      if (c < amt) return; // abort
      return c - amt;
    });
    return r.committed && r.snapshot.val() !== null;
  }
  spendChips(amt) { return this.spendFor(this.uid, amt); }
  addChips(u, d) { return dbTx(`rooms/${this.code}/players/${u}/chips`, (c) => (c || 0) + d); }

  // ---------- CPU ----------
  async addCpus(table, n) {
    if (!this.isHost) return;
    const free = CAPACITY[table] - this.seatedAt(table).length;
    n = Math.min(n, free);
    if (n <= 0) return this.toast('空席がありません');
    const used = new Set(Object.values(this.players).map((p) => p.name));
    const upd = {};
    for (let i = 0; i < n; i++) {
      const name = cpuName(used); used.add(name);
      const id = 'cpu_' + Math.random().toString(36).slice(2, 10);
      upd[id] = { name, chips: this.settings.initialChips || 10000, joinedAt: now() + i, table, mode: 'play', isCpu: true, online: true };
    }
    await dbUpdate(`rooms/${this.code}/players`, upd);
    this.toast(`${TABLE_LABEL[table]}に CPU を ${n} 人追加しました`);
  }
  async removeCpus(table) {
    if (!this.isHost) return;
    const upd = {};
    for (const [u, p] of Object.entries(this.players)) {
      if (!p.isCpu || (table && p.table !== table)) continue;
      if (this.games[p.table]?.isBusy(u)) continue; // 勝負中は残す
      upd[u] = null;
    }
    if (!Object.keys(upd).length) return this.toast('削除できるCPUがいません（勝負中は不可）');
    await dbUpdate(`rooms/${this.code}/players`, upd);
  }

  hostTick() {
    // ホスト選出：オンラインの人間で最古参
    const online = Object.entries(this.players).filter(([, p]) => p.online && !p.isCpu).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
    if (online.length && online[0][0] === this.uid && this.meta && this.meta.host !== this.uid) dbUpdate(`rooms/${this.code}/meta`, { host: this.uid });
    if (!this.isHost) return;
    for (const g of [this.bac, this.chin, this.rou]) {
      try { g.hostTick(); g.cpuTick?.(); } catch (e) { console.error(e); }
    }
  }

  // ---------- 表示 ----------
  onPlayers() {
    const t = this.myTable;
    if (t !== this.prevTable) {
      this.prevTable = t;
      if (t === 'lobby' && !this.walker.active) this.walker.setActive(true);
      if (t !== 'lobby' && this.walker.active) this.walker.setActive(false);
    }
    this.syncAvatars();
    this.renderHud();
    for (const g of [this.bac, this.chin, this.rou]) { g.syncStacks(); g.renderPanel(); }
    this.renderTableInfo();
  }
  betOf(u) {
    const p = this.players[u];
    const g = p && this.games[p.table];
    return g ? g.betTotal(u) : 0;
  }
  avatarTarget(u, p) {
    const s3 = this.scene3d, tb = p.table;
    const si = tb === 'lobby' ? -1 : this.seatIndex(tb, u);
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    if (tb === 'bac' && si >= 0) {
      const s = s3.bac.seats[si];
      const pos = s3.bac.grp.localToWorld(V(s.x, 0, s.z)), face = s3.bac.grp.localToWorld(V(0, 0, s3.bac.cz));
      return { pos, ry: Math.atan2(face.x - pos.x, face.z - pos.z), seated: true };
    }
    if (tb === 'rou' && si >= 0) {
      const s = s3.rou.seats[si];
      const pos = s3.rou.grp.localToWorld(V(s.x, 0, s.z));
      const face = s3.rou.grp.localToWorld(s.ang === 0 ? V(0, 0, s.z) : V(s.x, 0, 0));
      return { pos, ry: Math.atan2(face.x - pos.x, face.z - pos.z), seated: true };
    }
    if (tb === 'chin' && si >= 0) {
      const s = s3.chin.seats[si];
      const pos = s3.chin.grp.localToWorld(V(s.x, 0, s.z)), face = s3.chin.grp.position;
      return { pos, ry: Math.atan2(face.x - pos.x, face.z - pos.z), seated: true };
    }
    if (tb !== 'lobby') {
      // 観戦者はテーブルの手前に立つ
      const sp = s3.spots[tb];
      const watchers = Object.entries(this.players).filter(([w, q]) => q.online && q.table === tb && this.seatIndex(tb, w) < 0).map(([w]) => w);
      const k = Math.max(0, watchers.indexOf(u));
      const pos = V(sp.stand[0] + ((k % 5) - 2) * 0.7, 0.15, sp.stand[1] + 0.3 + Math.floor(k / 5) * 0.7);
      return { pos, ry: Math.atan2(sp.x - pos.x, sp.z - pos.z), seated: false };
    }
    const pp = p.pos || { x: 0, z: 6.5, r: Math.PI };
    return { pos: V(pp.x, 0.15, pp.z), ry: pp.r, seated: false };
  }
  syncAvatars() {
    const s3 = this.scene3d;
    const seen = new Set();
    for (const [u, p] of Object.entries(this.players)) {
      if (!p.online) continue;
      let av = this.avatars.get(u);
      if (!av) {
        av = s3.makeAvatar(colorFromId(u), p.name); s3.scene.add(av); this.avatars.set(u, av);
        const t0 = this.avatarTarget(u, p); av.position.copy(t0.pos); av.rotation.y = t0.ry;
      }
      seen.add(u);
      const bet = this.betOf(u);
      const sub = `${(p.chips ?? 0).toLocaleString()}${bet ? `  BET ${bet.toLocaleString()}` : ''}`;
      const key = (p.isCpu ? '🤖' : '') + p.name + '|' + sub;
      if (av.userData.labelKey !== key) { av.userData.labelKey = key; av.userData.label.userData.draw((p.isCpu ? '🤖' : '') + p.name, sub); }
      const tg = this.avatarTarget(u, p);
      av.userData.target = tg;
      av.visible = !(u === this.uid && (p.table === 'lobby' || tg.seated));
    }
    for (const [u, av] of this.avatars) if (!seen.has(u)) { s3.scene.remove(av); this.avatars.delete(u); }
  }
  frame(dt) {
    this.walker.update(dt);
    // アバターを目標位置へ補間（歩行は滑らかに）
    for (const av of this.avatars.values()) {
      const tg = av.userData.target; if (!tg) continue;
      const d = av.position.distanceTo(tg.pos);
      if (d > 6) av.position.copy(tg.pos);
      else av.position.lerp(tg.pos, 1 - Math.exp(-dt * 8));
      let dr = tg.ry - av.rotation.y; dr = Math.atan2(Math.sin(dr), Math.cos(dr));
      av.rotation.y += dr * (1 - Math.exp(-dt * 8));
      const moving = d > 0.03 && !tg.seated;
      av.userData.torso.rotation.z = moving ? Math.sin(performance.now() / 110) * 0.06 : 0;
      av.userData.head.position.y = av.userData.baseY + 1.0 + (moving ? Math.abs(Math.sin(performance.now() / 110)) * 0.03 : 0);
    }
    this.refreshCamera();
  }
  renderHud() {
    const me = this.me;
    if (!me) return;
    const c = me.chips ?? 0;
    $('myChips').textContent = c.toLocaleString();
    $('myChips').classList.toggle('neg', c < 0);
    $('hostMark').classList.toggle('hidden', !this.isHost);
    $('cpuBtn').classList.toggle('hidden', !this.isHost);
    if (!this.isHost) $('cpuModal').classList.add('hidden');
    const t = this.myTable;
    $('standBtn').classList.toggle('hidden', t === 'lobby');
    $('standBtn').textContent = this.isSeated() ? '席を立つ' : '観戦をやめる';
    $('whereLabel').textContent = t === 'lobby' ? 'カジノフロア' : `${TABLE_LABEL[t]}${this.isSeated() ? '' : '（観戦）'}`;
    document.body.classList.toggle('watching', t !== 'lobby' && !this.isSeated());
    $('bacPanel').classList.toggle('hidden', t !== 'bac');
    $('chinPanel').classList.toggle('hidden', t !== 'chin');
    $('rouPanel').classList.toggle('hidden', t !== 'rou');
    const humans = Object.entries(this.players).filter(([, p]) => !p.isCpu).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
    const cpuCount = {};
    for (const p of Object.values(this.players)) if (p.isCpu) cpuCount[p.table] = (cpuCount[p.table] || 0) + 1;
    $('playerList').innerHTML = humans.map(([u, p]) => `<div class="pl ${p.online ? '' : 'off'} ${u === this.uid ? 'me' : ''}">
        <span class="nm">${u === this.meta?.host ? '👑' : ''}${esc(p.name)}</span>
        <span class="tb">${TABLE_LABEL[p.table] || ''}${p.mode === 'watch' ? '観' : ''}</span>
        <span class="ch ${p.chips < 0 ? 'neg' : ''}">${(p.chips ?? 0).toLocaleString()}</span></div>`).join('')
      + (Object.keys(cpuCount).length ? `<div class="pl cpu">🤖 ${Object.entries(cpuCount).map(([t, n]) => `${TABLE_LABEL[t]}×${n}`).join(' ')}</div>` : '');
  }
  // 同じテーブルの各プレイヤーの賭け状況
  renderTableInfo() {
    const t = this.myTable, el = $('tableInfo');
    const g = this.games[t];
    if (!g) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    const rows = this.seatedAt(t).map((u) => {
      const p = this.players[u];
      return `<div class="ti ${u === this.uid ? 'me' : ''}"><span class="sw" style="background:#${colorFromId(u).toString(16).padStart(6, '0')}"></span>
        <span class="nm">${p.isCpu ? '🤖' : ''}${esc(p.name)}</span><span class="bt">${g.betSummary(u) || '<i>—</i>'}</span></div>`;
    });
    el.innerHTML = `<div class="ttl">${TABLE_LABEL[t]}の賭け</div>` + (rows.join('') || '<div class="ti"><i>着席者なし</i></div>');
  }

  refreshCamera() {
    if (!this.code) return;
    const s3 = this.scene3d, t = this.myTable;
    let want = null;
    if (t === 'lobby') want = { key: 'walk', walk: true };
    else if (this.games[t]) want = this.games[t].cameraWanted();
    if (!want) {
      const si = this.seatIndex(t, this.uid);
      const V = (x, y, z) => new THREE.Vector3(x, y, z);
      if (si < 0) {
        const g = s3[t].grp;
        want = { key: 'spec-' + t, pos: g.localToWorld(V(0, 2.3, 3.0)), look: g.localToWorld(V(0, TABLE_Y, 0)) };
      } else if (t === 'bac') {
        const s = s3.bac.seats[si], cz = s3.bac.cz, k = 0.98;
        want = { key: 'bac-seat-' + si, pos: s3.bac.grp.localToWorld(V(s.x * k, 1.36, cz + (s.z - cz) * k)), look: s3.bac.grp.localToWorld(V(s.x * 0.15, TABLE_Y, cz + 0.45)) };
      } else if (t === 'rou') {
        const s = s3.rou.seats[si];
        const p = s.ang === 0 ? V(1.55, 1.4, 0.05) : V(s.x * 0.8, 1.4, 1.0);
        want = { key: 'rou-seat-' + si, pos: s3.rou.grp.localToWorld(p), look: s3.rou.grp.localToWorld(V(s.x * 0.3 + 0.05, TABLE_Y, -0.15)) };
      } else {
        const s = s3.chin.seats[si];
        want = { key: 'chin-seat-' + si, pos: s3.chin.grp.localToWorld(V(s.x * 0.95, 1.45, s.z * 0.95)), look: s3.chin.grp.localToWorld(V(0, TABLE_Y, 0)) };
      }
    }
    if (want.key === this.camKey) return;
    this.camKey = want.key;
    if (want.walk) { if (!this.walker.active) this.walker.setActive(true); else s3.setFollow(() => this.walker.cameraPose()); }
    else if (want.follow) s3.setFollow(want.follow);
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
