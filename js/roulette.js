// ルーレット（ヨーロピアン / シングルゼロ）— ルール / ホスト進行 / 3Dホイール / ベットボード
import * as THREE from 'three';
import { now, dbUpdate, dbSet, dbTx, dbRemove } from './net.js';
import { TABLE_Y, colorFromId } from './scene.js';
import { sfxChip, sfxWin, sfxLose, sfxTick, sfxDice } from './audio.js';
import { CpuPlanner, cpuBetAmount, pick } from './cpu.js';

const BET_MS = 25000, SPIN_T = 8.0, SPIN_LEAD = 400, AFTER_SPIN = 5200, RESULT_MS = 6000;
// 演出タイムライン（スピン開始からの秒）
const T_ZOOM = SPIN_T * 0.55, T_NUMBER = SPIN_T + 0.5, T_LAYOUT = SPIN_T + 2.0;
export const WHEEL = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
export const numColor = (n) => (n === 0 ? 'g' : RED.has(n) ? 'r' : 'k');
const COLOR_CSS = { g: '#1f8a40', r: '#c41e2a', k: '#151515' };

// ---------- ベットエリア定義（ボード座標：1マス=1単位、幅14×高さ5） ----------
function buildZones() {
  const Z = [];
  const add = (key, x, y, nums, kind, w = 0.5, h = 0.5, label = '') => Z.push({ key, x, y, nums, kind, w, h, label });
  add('n0', 0.5, 1.5, [0], 'cell', 1, 3, '0');
  for (let n = 1; n <= 36; n++) {
    const c = Math.floor((n - 1) / 3), r = 2 - ((n - 1) % 3);
    add('n' + n, 1.5 + c, r + 0.5, [n], 'cell', 1, 1, String(n));
    if (c < 11) add(`s${n}_${n + 3}`, 2 + c, r + 0.5, [n, n + 3], 'edge');
    if (r < 2) add(`s${n - 1}_${n}`, 1.5 + c, r + 1, [n - 1, n], 'edge');
    if (c < 11 && r < 2) add('c' + (n - 1), 2 + c, r + 1, [n - 1, n, n + 2, n + 3], 'edge');
    if (r === 2) {
      add('st' + n, 1.5 + c, 3, [n, n + 1, n + 2], 'edge');
      if (c < 11) add('l' + n, 2 + c, 3, [n, n + 1, n + 2, n + 3, n + 4, n + 5], 'edge');
    }
    if (c === 0) add('s0_' + n, 1, r + 0.5, [0, n], 'edge');
  }
  const range = (f) => Array.from({ length: 36 }, (_, i) => i + 1).filter(f);
  [3, 2, 1].forEach((col, r) => add('col' + col, 13.5, r + 0.5, range((n) => n % 3 === col % 3), 'cell', 1, 1, '2to1'));
  [1, 2, 3].forEach((d) => add('d' + d, 1 + (d - 1) * 4 + 2, 3.5, range((n) => n > (d - 1) * 12 && n <= d * 12), 'cell', 4, 1, ['1st 12', '2nd 12', '3rd 12'][d - 1]));
  const outs = [['low', (n) => n <= 18, '1-18'], ['even', (n) => n % 2 === 0, 'EVEN'], ['red', (n) => RED.has(n), '◆'], ['black', (n) => !RED.has(n), '◆'], ['odd', (n) => n % 2 === 1, 'ODD'], ['high', (n) => n >= 19, '19-36']];
  outs.forEach(([k, f, lb], i) => add(k, 2 + i * 2, 4.5, range(f), 'cell', 2, 1, lb));
  return Z;
}
export const ZONES = buildZones();
const ZMAP = Object.fromEntries(ZONES.map((z) => [z.key, z]));
const payoutOf = (key) => 36 / ZMAP[key].nums.length - 1;

// 3D卓上のレイアウト位置
const U = 0.09, LX0 = -0.42, LZ0 = -0.3;
const layoutToLocal = (x, y) => new THREE.Vector3(LX0 + x * U, TABLE_Y + 0.022, LZ0 + y * U);

// ホイール寸法（ホイール基準ローカル、m）
const R = 0.26, HEAD_Y = 0.05, TRACK_R = 0.305, TRACK_Y = 0.078, POCKET_R = 0.72 * R, POCKET_Y = HEAD_Y + 0.008, BALL_R = 0.011;
const SECT = (Math.PI * 2) / 37;
const wheelPhi = (tms) => ((tms / 1000) * 0.55) % (Math.PI * 2);   // 全員共通：サーバ時刻でホイール角が決まる

export class Roulette {
  constructor(app) {
    this.app = app;
    this.s3 = app.scene3d;
    this.T = this.s3.rou;
    this.st = {};
    this.lock = { sig: '', at: 0 };
    this.chipVal = 100;
    this.resultShown = -1;
    this.lastTick = -1;
    this.stackSig = '';
    this.stacks = new THREE.Group(); this.T.grp.add(this.stacks);
    this.drawFelt();
    this.buildWheel();
    this.buildBoard();
    this.s3.updaters.add((dt) => this.update(dt));
    window.addEventListener('resize', () => this.layoutBoard());
  }
  get base() { return `rooms/${this.app.code}/rou`; }

  // ================= 3D =================
  drawFelt() {
    const W = 2048, H = Math.round(2048 * this.T.D / this.T.W), ppm = W / this.T.W;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, '#0c5a36'); grd.addColorStop(1, '#13774a');
    g.fillStyle = grd; g.fillRect(0, 0, W, H);
    const P = (x, y) => [(LX0 + x * U + this.T.W / 2) * ppm, (LZ0 + y * U + this.T.D / 2) * ppm];
    const u = U * ppm;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const z of ZONES) {
      if (z.kind !== 'cell') continue;
      const [cx, cy] = P(z.x, z.y), w = z.w * u, h = z.h * u;
      let fill = null;
      if (z.key.startsWith('n')) fill = COLOR_CSS[numColor(z.nums[0])];
      if (fill) { g.fillStyle = fill; g.fillRect(cx - w / 2 + 6, cy - h / 2 + 6, w - 12, h - 12); }
      g.strokeStyle = '#efe2b0'; g.lineWidth = 4; g.strokeRect(cx - w / 2, cy - h / 2, w, h);
      if (z.key === 'red' || z.key === 'black') {
        g.fillStyle = z.key === 'red' ? '#c41e2a' : '#111';
        g.beginPath(); g.moveTo(cx - w * 0.3, cy); g.lineTo(cx, cy - h * 0.3); g.lineTo(cx + w * 0.3, cy); g.lineTo(cx, cy + h * 0.3); g.closePath(); g.fill();
        g.strokeStyle = '#efe2b0'; g.lineWidth = 2; g.stroke();
      } else {
        g.fillStyle = '#fff7dc';
        g.font = `bold ${z.key.startsWith('n') ? 30 : 26}px Georgia, serif`;
        g.save(); g.translate(cx, cy); if (z.key.startsWith('n') && z.key !== 'n0') g.rotate(-Math.PI / 2);
        g.fillText(z.label, 0, 0); g.restore();
      }
    }
    // ホイールの台座の円
    const [wx, wy] = [(-0.85 + this.T.W / 2) * ppm, (this.T.D / 2) * ppm];
    g.fillStyle = '#0a3e26'; g.beginPath(); g.arc(wx, wy, 0.43 * ppm, 0, 7); g.fill();
    g.fillStyle = '#e8d38a'; g.font = 'italic bold 30px Georgia'; g.fillText('NQ CASINO  —  ROULETTE', P(7, 5.6)[0], P(7, 5.6)[1]);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    this.T.feltMat.map = t; this.T.feltMat.needsUpdate = true;
    // 当たり番号マーカー（ドリー）
    const dolly = new THREE.Group();
    const dm = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 0.05, 8), new THREE.MeshLambertMaterial({ color: 0xf4f0e0, emissive: 0x403020 }));
    dm.position.y = 0.025; dolly.add(dm);
    const top = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffd770 }));
    top.position.y = 0.055; dolly.add(top);
    dolly.visible = false; this.T.grp.add(dolly); this.dolly = dolly;
  }

  buildWheel() {
    const base = this.T.wheelBase;
    const woodM = new THREE.MeshLambertMaterial({ color: 0x5a2c10, flatShading: true });
    // ボウル（固定部）
    const prof = [[R + 0.004, HEAD_Y - 0.012], [TRACK_R - 0.02, TRACK_Y - 0.018], [TRACK_R + BALL_R + 0.002, TRACK_Y - 0.005], [TRACK_R + BALL_R + 0.004, TRACK_Y + 0.02], [0.37, TRACK_Y + 0.03], [0.4, 0.0]];
    const bowl = new THREE.Mesh(new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), 48), new THREE.MeshLambertMaterial({ color: 0x3a1a08, side: THREE.DoubleSide, flatShading: true }));
    bowl.receiveShadow = true; base.add(bowl);
    // 内側の斜面（明るめ）
    const slope = new THREE.Mesh(new THREE.LatheGeometry([new THREE.Vector2(R + 0.004, HEAD_Y - 0.011), new THREE.Vector2(TRACK_R - 0.02, TRACK_Y - 0.017)], 48), new THREE.MeshLambertMaterial({ color: 0x8a5a2a, side: THREE.DoubleSide }));
    base.add(slope);
    // 回転部
    const head = new THREE.Group(); base.add(head); this.head = head;
    const cv = document.createElement('canvas'); cv.width = cv.height = 1024;
    const g = cv.getContext('2d'), C = 512, S = 512 / R;
    g.fillStyle = '#6a3412'; g.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 37; i++) {
      const a = i * SECT, n = WHEEL[i];
      g.fillStyle = COLOR_CSS[numColor(n)];
      g.beginPath(); g.arc(C, C, R * S, a - SECT / 2, a + SECT / 2); g.arc(C, C, 0.62 * R * S, a + SECT / 2, a - SECT / 2, true); g.closePath(); g.fill();
      g.save(); g.translate(C + Math.cos(a) * 0.9 * R * S, C + Math.sin(a) * 0.9 * R * S); g.rotate(a + Math.PI / 2);
      g.fillStyle = '#fff'; g.font = 'bold 34px Georgia'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(n), 0, 0); g.restore();
    }
    g.strokeStyle = '#e8c070'; g.lineWidth = 5;
    [R, 0.82 * R, 0.62 * R].forEach((rr) => { g.beginPath(); g.arc(C, C, rr * S, 0, 7); g.stroke(); });
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 74), new THREE.MeshLambertMaterial({ map: tex }));
    disc.geometry.rotateX(-Math.PI / 2); disc.position.y = HEAD_Y; disc.receiveShadow = true; head.add(disc);
    const side = new THREE.Mesh(new THREE.CylinderGeometry(R, R, HEAD_Y, 37, 1, true), woodM); side.position.y = HEAD_Y / 2; head.add(side);
    const gold = new THREE.MeshLambertMaterial({ color: 0xd8b050, emissive: 0x302000 });
    for (let i = 0; i < 37; i++) {
      const a = i * SECT + SECT / 2;
      const f = new THREE.Mesh(new THREE.BoxGeometry(0.2 * R, 0.012, 0.003), gold);
      f.position.set(Math.cos(a) * 0.72 * R, HEAD_Y + 0.006, Math.sin(a) * 0.72 * R); f.rotation.y = -a; head.add(f);
    }
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.6 * R, 0.035, 16), woodM); cone.position.y = HEAD_Y + 0.017; head.add(cone);
    const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.07, 8), gold); spindle.position.y = HEAD_Y + 0.06; head.add(spindle);
    for (let k = 0; k < 4; k++) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.008, 0.008), gold);
      arm.position.y = HEAD_Y + 0.085; arm.rotation.y = (k * Math.PI) / 4; head.add(arm);
    }
    const ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 10, 8), new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x404040 }));
    ball.castShadow = true; base.add(ball); this.ball = ball;
    // 自分が賭けた番号のポケットを光らせる
    this.pocketGlow = {};
    const gm = new THREE.MeshBasicMaterial({ color: 0xfff2a0, transparent: true, opacity: 0.6, depthWrite: false });
    this.glowMat = gm;
    for (let i = 0; i < 37; i++) {
      const a = i * SECT;
      const geo = new THREE.RingGeometry(0.6 * R, 0.84 * R, 4, 1, -a - SECT / 2, SECT);
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, gm); m.position.y = HEAD_Y + 0.003; m.visible = false; m.renderOrder = 5;
      head.add(m); this.pocketGlow[WHEEL[i]] = m;
    }
    // 当たりエリアの発光（レイアウト上）
    this.winGlow = new THREE.Group(); this.T.grp.add(this.winGlow);
    this.winMat = new THREE.MeshBasicMaterial({ color: 0xfff0a0, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
    ball.position.set(TRACK_R, TRACK_Y, 0);
  }

  // ================= ホスト =================
  hostTick() {
    const st = this.st, t = now();
    const sig = `${st.round}|${st.phase}|${st.deadline}`;
    if (this.lock.sig === sig && performance.now() - this.lock.at < 3000) return;
    const write = (v) => { this.lock = { sig, at: performance.now() }; return dbUpdate(this.base, v); };
    const seated = this.app.seatedAt('rou');
    if (!st.phase) return write({ phase: 'betting', round: 1, deadline: seated.length ? t + BET_MS : 0 });
    if (st.phase === 'betting') {
      if (!seated.length || !this.app.humansAt('rou')) { if (st.deadline) write({ deadline: 0 }); return; }
      if (!st.deadline) return write({ deadline: t + BET_MS });
      const anyBet = Object.values(st.bets || {}).some((b) => Object.values(b).some((v) => v > 0));
      const allReady = anyBet && seated.every((u) => st.ready?.[u]);
      if (t >= st.deadline || allReady) {
        if (!anyBet) return write({ deadline: t + BET_MS });
        const res = Math.floor(Math.random() * 37);
        return write({ phase: 'spin', spin: { res, at: t + SPIN_LEAD, b0: Math.random() * Math.PI * 2 }, ready: null });
      }
      return;
    }
    if (st.phase === 'spin' && t >= st.spin.at + SPIN_T * 1000 + AFTER_SPIN) {
      const res = st.spin.res, nets = {};
      for (const [u, bets] of Object.entries(st.bets || {})) {
        let ret = 0, staked = 0;
        for (const [k, v] of Object.entries(bets)) {
          staked += v;
          if (ZMAP[k]?.nums.includes(res)) ret += v * (payoutOf(k) + 1);
        }
        nets[u] = ret - staked;
        if (ret > 0) this.app.addChips(u, ret);
      }
      const hist = (st.history || []).concat([res]).slice(-40);
      return write({ phase: 'result', until: t + RESULT_MS, result: { res, nets }, history: hist, last: res });
    }
    if (st.phase === 'result' && t >= st.until) {
      return write({ phase: 'betting', round: st.round + 1, deadline: seated.length ? t + BET_MS : 0, bets: null, ready: null, spin: null, result: null });
    }
  }

  // ================= 状態 =================
  onState(st) {
    this.st = st || {};
    st = this.st;
    this.syncStacks();
    this.renderPanel();
    const show = st.phase === 'result' && st.result;
    this.dolly.visible = !!show;
    if (show) {
      const z = ZMAP['n' + st.result.res];
      this.dolly.position.copy(layoutToLocal(z.x, z.y));
      if (this.resultShown !== st.round) {
        this.resultShown = st.round;
        if (this.app.myTable === 'rou') {
          const r = st.result.res, my = st.result.nets?.[this.app.uid];
          if (my !== undefined) {
            this.app.banner(`${my > 0 ? 'WIN' : my < 0 ? 'LOSE' : 'PUSH'}<small>${r}  ${my >= 0 ? '+' : ''}${my.toLocaleString()}</small>`, my > 0 ? 'p' : my < 0 ? 'b' : 't', 3500);
            if (my > 0) sfxWin(my > 3000); else if (my < 0) sfxLose();
          }
        }
      }
    }
    if (st.phase === 'betting') { this.winGlow.clear(); this.winShownFor = null; this.numShownFor = null; }
    this.updatePocketGlow();
    this.app.renderTableInfo(); this.app.syncAvatars();
  }
  // ---- 他プレイヤー表示用 ----
  betTotal(u) { return Object.values(this.st.bets?.[u] || {}).reduce((a, v) => a + v, 0); }
  betSummary(u) {
    const b = this.st.bets?.[u]; if (!b) return '';
    const label = (k) => {
      const z = ZMAP[k];
      if (k.startsWith('n')) return k.slice(1);
      if (z.kind === 'edge') return z.nums.join('-');
      return { low: '1-18', high: '19-36', even: 'EVEN', odd: 'ODD', red: '赤', black: '黒', d1: '1st12', d2: '2nd12', d3: '3rd12', col1: '列1', col2: '列2', col3: '列3' }[k] || k;
    };
    const items = Object.entries(b).sort((x, y) => y[1] - x[1]);
    const shown = items.slice(0, 4).map(([k, v]) => `${label(k)}:${v.toLocaleString()}`).join(' ');
    return `<b>計 ${this.betTotal(u).toLocaleString()}</b> ${shown}${items.length > 4 ? ` 他${items.length - 4}` : ''}`;
  }
  isBusy(u) { return this.st.phase !== 'betting' && this.betTotal(u) > 0; }
  myNums() {
    const set = new Set();
    for (const k of Object.keys(this.st.bets?.[this.app.uid] || {})) ZMAP[k]?.nums.forEach((n) => set.add(n));
    return set;
  }
  updatePocketGlow() {
    const nums = this.myNums();
    for (const [n, m] of Object.entries(this.pocketGlow)) m.visible = nums.has(+n);
  }
  showWinAreas(res) {
    this.winGlow.clear();
    const allBets = {};
    for (const b of Object.values(this.st.bets || {})) for (const [k, v] of Object.entries(b)) allBets[k] = (allBets[k] || 0) + v;
    for (const z of ZONES) {
      if (!z.nums.includes(res)) continue;
      if (z.kind === 'cell') {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(z.w * U * 0.92, z.h * U * 0.92), this.winMat);
        m.rotation.x = -Math.PI / 2; m.position.copy(layoutToLocal(z.x, z.y)); m.position.y += 0.002; m.renderOrder = 4;
        this.winGlow.add(m);
      } else if (allBets[z.key]) {
        const m = new THREE.Mesh(new THREE.CircleGeometry(0.03, 16), this.winMat);
        m.rotation.x = -Math.PI / 2; m.position.copy(layoutToLocal(z.x, z.y)); m.position.y += 0.003; m.renderOrder = 4;
        this.winGlow.add(m);
      }
    }
  }
  // ---- CPU ----
  cpuTick() {
    const st = this.st;
    if (st.phase !== 'betting' || !st.deadline) return;
    this.cpu = this.cpu || new CpuPlanner();
    this.cpu.reset(st.round);
    for (const u of this.app.cpusAt('rou')) {
      if (st.ready?.[u] || !this.cpu.due(u, 1.5, Math.min(10, (st.deadline - now()) / 1000 - 1))) continue;
      this.cpu.finish(u); this.cpuBet(u);
    }
  }
  async cpuBet(u) {
    const chips = this.app.players[u]?.chips || 0;
    const n = Math.random() < 0.1 ? 0 : 1 + Math.floor(Math.random() * 4);
    const keys = ZONES.map((z) => z.key);
    const outside = ['red', 'black', 'odd', 'even', 'low', 'high', 'd1', 'd2', 'd3', 'col1', 'col2', 'col3'];
    const bets = {};
    let total = 0;
    for (let i = 0; i < n; i++) {
      const k = Math.random() < 0.5 ? pick(outside) : pick(keys);
      const v = Math.max(10, Math.round(cpuBetAmount(chips) / (k.startsWith('n') || ZMAP[k].kind === 'edge' ? 4 : 1) / 10) * 10);
      bets[k] = (bets[k] || 0) + v; total += v;
    }
    if (total && await this.app.spendFor(u, total)) {
      await dbTx(`${this.base}/bets/${u}`, (cur) => { const o = { ...(cur || {}) }; for (const [k, v] of Object.entries(bets)) o[k] = (o[k] || 0) + v; return o; });
    }
    dbSet(`${this.base}/ready/${u}`, true);
  }
  syncStacks() {
    const bets = this.st.bets || {};
    const sig = JSON.stringify(bets);
    if (sig === this.stackSig) return;
    this.stackSig = sig; this.stacks.clear();
    const users = Object.keys(bets);
    users.forEach((u, ui) => {
      const mat = new THREE.MeshLambertMaterial({ color: colorFromId(u), flatShading: true });
      const edge = new THREE.MeshLambertMaterial({ color: 0xffffff });
      for (const [k, v] of Object.entries(bets[u])) {
        const z = ZMAP[k]; if (!z || !v) continue;
        const p = layoutToLocal(z.x, z.y);
        const off = (ui - (users.length - 1) / 2) * 0.012;
        const n = Math.max(1, Math.min(12, Math.round(Math.log2(v / 5 + 1) * 1.5)));
        for (let i = 0; i < n; i++) {
          const c = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.006, 10), i % 3 === 2 ? edge : mat);
          c.position.set(p.x + off, p.y + 0.003 + i * 0.0065, p.z + off * 0.5);
          c.castShadow = true; this.stacks.add(c);
        }
      }
    });
  }

  // ================= 毎フレーム =================
  update() {
    const t = now();
    const phi = wheelPhi(t);
    this.head.rotation.y = phi;
    const st = this.st, sp = st.spin;
    const pocketAngle = (n) => WHEEL.indexOf(n) * SECT;
    if (sp && st.phase === 'spin') {
      const tt = (t - sp.at) / 1000;
      if (tt < 0) this.placeBall(sp.b0, TRACK_R, TRACK_Y);
      else if (tt < SPIN_T) {
        const s = tt / SPIN_T;
        const endB = pocketAngle(sp.res) - wheelPhi(sp.at + SPIN_T * 1000);
        let D = endB - sp.b0; D = ((D % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - 2 * Math.PI * 15;
        const f = 1 - Math.pow(1 - s, 2.2);
        let beta = sp.b0 + D * f, r = TRACK_R, y = TRACK_Y;
        const s0 = 0.62;
        if (s > s0) {
          const u = (s - s0) / (1 - s0), e = Math.min(1, u * 2.2);
          const bounce = Math.abs(Math.sin(Math.PI * 5 * u)) * (1 - u);
          r = TRACK_R + (POCKET_R - TRACK_R) * (e * e * (3 - 2 * e)) + 0.03 * bounce * (1 - e * 0.5);
          y = TRACK_Y + (POCKET_Y + BALL_R - TRACK_Y) * e + 0.018 * bounce;
          beta += 0.3 * Math.sin(Math.PI * 7 * u) * (1 - u) * (1 - u);
          const k = Math.floor(5 * u);
          if (k !== this.lastTick) { this.lastTick = k; if (this.app.myTable === 'rou') sfxDice(k === 0 ? 'b' : 'd', 0.6 * (1 - u) + 0.2); }
        } else this.lastTick = -1;
        this.placeBall(beta, r, y);
      } else this.placeBall(pocketAngle(sp.res) - phi, POCKET_R, POCKET_Y + BALL_R);
    } else if (st.last !== undefined && st.last !== null) {
      this.placeBall(pocketAngle(st.last) - phi, POCKET_R, POCKET_Y + BALL_R);
    } else this.placeBall(Math.PI / 2, TRACK_R, TRACK_Y);
    // 演出：ポケットの発光 / 当たり番号表示 / レイアウト発光
    const pulse = 0.5 + 0.25 * Math.sin(performance.now() / 160);
    this.glowMat.opacity = pulse;
    this.winMat.opacity = 0.35 + 0.35 * Math.abs(Math.sin(performance.now() / 220));
    if (sp && (st.phase === 'spin' || st.phase === 'result')) {
      const tt = (t - sp.at) / 1000;
      if (tt >= T_NUMBER && this.numShownFor !== st.round) {
        this.numShownFor = st.round;
        if (this.app.myTable === 'rou' && st.phase === 'spin') {
          const r = sp.res, c = numColor(r);
          this.app.banner(`${r}<small>${{ r: 'RED', k: 'BLACK', g: 'ZERO' }[c]}</small>`, { r: 'b', k: 'k', g: 't' }[c], 1800);
          sfxTick();
        }
      }
      if (tt >= T_LAYOUT && this.winShownFor !== st.round) { this.winShownFor = st.round; this.showWinAreas(sp.res); }
    }
    // タイマー
    if (this.app.myTable === 'rou') {
      const el = document.getElementById('rouTimer');
      const s = st.phase === 'betting' && st.deadline ? Math.max(0, Math.ceil((st.deadline - t) / 1000)) : '';
      if (el.textContent !== String(s)) { el.textContent = s; if (s && s <= 5) sfxTick(); }
    }
  }
  placeBall(beta, r, y) { this.ball.position.set(Math.cos(beta) * r, y, Math.sin(beta) * r); }

  cameraWanted() {
    const st = this.st, sp = st.spin;
    if ((st.phase !== 'spin' && st.phase !== 'result') || !sp) return null;
    const tt = (now() - sp.at) / 1000;
    const wb = this.T.wheelBase;
    if (st.phase === 'result' || tt >= T_LAYOUT) {
      // 賭けテーブル（レイアウト）を映す
      const look = this.T.grp.localToWorld(layoutToLocal(7, 2.4));
      const pos = this.T.grp.localToWorld(layoutToLocal(7, 2.4).add(new THREE.Vector3(0, 0.85, 0.7)));
      return { key: 'rou-layout-' + st.round, pos, look, dur: 1.2 };
    }
    if (tt >= T_ZOOM) {
      // 球が内側に落ちていくところをズームで追う
      return {
        key: 'rou-ball-' + st.round,
        follow: () => {
          const b = this.ball.getWorldPosition(new THREE.Vector3());
          const c = wb.getWorldPosition(new THREE.Vector3());
          const out = b.clone().sub(c).setY(0).normalize();
          const zoom = Math.min(1, ((now() - sp.at) / 1000 - T_ZOOM) / 2);
          const pos = b.clone().add(out.multiplyScalar(0.28 - 0.1 * zoom)).add(new THREE.Vector3(0, 0.34 - 0.12 * zoom, 0));
          return { pos, look: b, speed: 3.5 };
        },
      };
    }
    const look = wb.localToWorld(new THREE.Vector3(0, 0.02, 0.04));
    const pos = wb.localToWorld(new THREE.Vector3(0.05, 0.62, 0.5));
    return { key: 'rou-wheel-' + st.round, pos, look, dur: 1.0 };
  }

  // ================= ベット =================
  async bet(key) {
    const st = this.st;
    if (st.phase !== 'betting' || (st.deadline && st.deadline - now() < 600)) return;
    if (this.app.seatIndex('rou', this.app.uid) < 0) return this.app.toast('満席のため観戦中です');
    const amt = this.chipVal;
    if (!(await this.app.spendChips(amt))) return this.app.toast('チップが足りません');
    await dbTx(`${this.base}/bets/${this.app.uid}/${key}`, (v) => (v || 0) + amt);
    dbRemove(`${this.base}/ready/${this.app.uid}`);
    sfxChip();
  }
  async clearBets() {
    const st = this.st;
    if (st.phase !== 'betting') return;
    const b = st.bets?.[this.app.uid];
    const tot = b ? Object.values(b).reduce((a, v) => a + v, 0) : 0;
    if (!tot) return;
    await dbRemove(`${this.base}/bets/${this.app.uid}`);
    await this.app.addChips(this.app.uid, tot);
  }
  async rebet() {
    if (!this.lastBet || this.st.phase !== 'betting') return;
    const tot = Object.values(this.lastBet).reduce((a, v) => a + v, 0);
    if (!(await this.app.spendChips(tot))) return this.app.toast('チップが足りません');
    await dbTx(`${this.base}/bets/${this.app.uid}`, (cur) => {
      const o = { ...(cur || {}) };
      for (const [k, v] of Object.entries(this.lastBet)) o[k] = (o[k] || 0) + v;
      return o;
    });
    sfxChip();
  }

  // ================= ボードUI =================
  buildBoard() {
    const board = document.getElementById('rouBoard');
    this.board = board;
    this.cellEls = {};
    for (const z of ZONES) {
      const el = document.createElement('div');
      el.className = 'rz ' + z.kind + (z.key.startsWith('n') ? ' num ' + numColor(z.nums[0]) : '') + ' k-' + z.key;
      if (z.kind === 'cell') el.innerHTML = z.key === 'red' || z.key === 'black' ? `<i class="dia ${z.key}"></i>` : `<span>${z.label}</span>`;
      el.dataset.key = z.key;
      el.onclick = () => this.bet(z.key);
      el.onmouseenter = () => this.highlight(z.nums);
      el.onmouseleave = () => this.highlight([]);
      board.appendChild(el);
      z.el = el;
      if (z.key.startsWith('n')) this.cellEls[z.nums[0]] = el;
    }
    this.chipLayer = document.createElement('div'); this.chipLayer.className = 'rchips'; board.appendChild(this.chipLayer);
    this.layoutBoard();
    document.querySelectorAll('#rouChips button').forEach((b) => {
      b.onclick = () => { this.chipVal = +b.dataset.v; document.querySelectorAll('#rouChips button').forEach((x) => x.classList.toggle('sel', x === b)); };
    });
    document.getElementById('rouClear').onclick = () => this.clearBets();
    document.getElementById('rouRebet').onclick = () => this.rebet();
    document.getElementById('rouReady').onclick = () => dbSet(`${this.base}/ready/${this.app.uid}`, true);
  }
  layoutBoard() {
    const u = Math.floor(Math.min(46, (Math.min(720, window.innerWidth * 0.98) - 24) / 14));
    this.u = u;
    this.board.style.width = 14 * u + 'px'; this.board.style.height = 5 * u + 'px';
    this.board.style.setProperty('--u', u + 'px');
    for (const z of ZONES) {
      const w = z.kind === 'edge' ? 0.42 : z.w, h = z.kind === 'edge' ? 0.42 : z.h;
      Object.assign(z.el.style, { left: (z.x - w / 2) * u + 'px', top: (z.y - h / 2) * u + 'px', width: w * u + 'px', height: h * u + 'px' });
    }
    this.renderPanel();
  }
  highlight(nums) {
    for (const [n, el] of Object.entries(this.cellEls)) el.classList.toggle('hl', nums.includes(+n));
  }
  renderPanel() {
    if (!this.board) return;
    const st = this.st, me = this.app.uid;
    const my = st.bets?.[me] || {};
    if (Object.keys(my).length) this.lastBet = { ...my };
    const betting = st.phase === 'betting';
    document.getElementById('rouBetBox').classList.toggle('hidden', !betting);
    document.getElementById('rouReady').classList.toggle('on', !!st.ready?.[me]);
    const total = Object.values(my).reduce((a, v) => a + v, 0);
    document.getElementById('rouMyTotal').textContent = total.toLocaleString();
    let msg = '';
    if (betting) msg = st.deadline ? 'ベット受付中（マスの境目・角でスプリット/コーナー等）' : 'プレイヤーの着席を待っています';
    else if (st.phase === 'spin') msg = 'No more bets — スピン中…';
    else if (st.phase === 'result') msg = `結果：${st.result?.res}`;
    document.getElementById('rouStatus').textContent = msg;
    // チップ表示（自分=金、他のプレイヤー=その人の色で小さく）
    const u = this.u;
    const fmtV = (v) => (v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'K' : v);
    let html = '';
    const others = Object.entries(st.bets || {}).filter(([w]) => w !== me);
    others.forEach(([w, b], i) => {
      const col = '#' + colorFromId(w).toString(16).padStart(6, '0');
      const name = this.app.players[w]?.name || '';
      const ox = ((i % 3) - 1) * 0.22 * u, oy = (0.22 + Math.floor(i / 3) * 0.1) * u;
      for (const [k, v] of Object.entries(b)) {
        const z = ZMAP[k]; if (!z) continue;
        html += `<em style="left:${z.x * u + ox}px;top:${z.y * u - oy}px;background:${col}" title="${name}">${fmtV(v)}</em>`;
      }
    });
    html += Object.entries(my).map(([k, v]) => {
      const z = ZMAP[k]; if (!z) return '';
      return `<b style="left:${z.x * u}px;top:${z.y * u}px">${fmtV(v)}</b>`;
    }).join('');
    this.chipLayer.innerHTML = html;
    // 履歴
    const h = st.history || [];
    document.getElementById('rouHist').innerHTML = h.slice(-20).reverse().map((n) => `<i class="${numColor(n)}">${n}</i>`).join('');
  }
}
