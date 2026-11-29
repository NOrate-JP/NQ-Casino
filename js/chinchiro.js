// チンチロリン — ルール / ホスト進行 / 3D物理サイコロ再生
import * as THREE from 'three';
import { now, dbUpdate, dbSet, dbTx, dbRemove } from './net.js';
import { simulateThrow, decodeFrames, FPS, BOWL } from './dice-physics.js';
import { TABLE_Y, makeChipStack } from './scene.js';
import { CpuPlanner, cpuBetAmount } from './cpu.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { sfxDice, sfxChip, sfxWin, sfxLose, sfxTick } from './audio.js';

const BET_MS = 20000, TURN_MS = 25000, HOUSE_DELAY = 1600, AFTER_ROLL = 1500, RESULT_MS = 7000;
const K = 0.043; // 物理単位 → ワールド(m)

// ---------- 役判定 ----------
export function evalHand(faces, out) {
  if (out) return { k: 'shonben', label: 'ションベン', rank: -5, mult: -1, final: true };
  const s = [...faces].sort((a, b) => a - b), j = s.join('');
  if (s[0] === s[2]) return s[0] === 1
    ? { k: 'pinzoro', label: 'ピンゾロ', rank: 100, mult: 5, final: true }
    : { k: 'zoro', label: `${s[0]}のゾロ目`, rank: 50 + s[0], mult: 3, final: true };
  if (j === '456') return { k: 'shigoro', label: 'シゴロ', rank: 40, mult: 2, final: true };
  if (j === '123') return { k: 'hifumi', label: 'ヒフミ', rank: -10, mult: -2, final: true };
  if (s[0] === s[1]) return { k: 'point', point: s[2], label: `${s[2]}の目`, rank: s[2], mult: 1, final: true };
  if (s[1] === s[2]) return { k: 'point', point: s[0], label: `${s[0]}の目`, rank: s[0], mult: 1, final: true };
  return { k: 'none', label: '目なし', rank: -5, mult: -1, final: false };
}
// 子1人あたりの精算倍率（子から見た +勝ち/−負け）
// 全員が振り終わってから、役の強い方が勝ち。倍率は勝った側の役（ヒフミで負けた側は最低2倍払い）
function settleMult(P, C, parentWinsTie = false) {
  if (!P || !C) return 0;
  if (C.rank === P.rank && !parentWinsTie) return 0;      // ワカレ（親がハウスの時）
  if (C.rank > P.rank) return Math.max(C.mult > 0 ? C.mult : 1, P.k === 'hifumi' ? 2 : 1);
  return -Math.max(P.mult > 0 ? P.mult : 1, C.k === 'hifumi' ? 2 : 1);
}

function dieTextures() {
  const mats = [];
  const pips = {
    1: [[0.5, 0.5]], 2: [[0.27, 0.27], [0.73, 0.73]], 3: [[0.25, 0.25], [0.5, 0.5], [0.75, 0.75]],
    4: [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]],
    5: [[0.25, 0.25], [0.75, 0.25], [0.5, 0.5], [0.25, 0.75], [0.75, 0.75]],
    6: [[0.27, 0.22], [0.73, 0.22], [0.27, 0.5], [0.73, 0.5], [0.27, 0.78], [0.73, 0.78]],
  };
  for (const v of [1, 6, 2, 5, 3, 4]) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    g.fillStyle = '#f4f0e6'; g.fillRect(0, 0, 64, 64);
    g.fillStyle = v === 1 ? '#c8102e' : '#151515';
    for (const [x, y] of pips[v]) { g.beginPath(); g.arc(x * 64, y * 64, v === 1 ? 13 : 6.5, 0, 7); g.fill(); }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.NearestFilter;
    mats.push(new THREE.MeshLambertMaterial({ map: t }));
  }
  return mats;
}

export class Chinchiro {
  constructor(app) {
    this.app = app;
    this.s3 = app.scene3d;
    this.T = this.s3.chin;
    this.st = {};
    this.lock = { sig: '', at: 0 };
    this.betAdd = 100;
    this.replay = null; this.replayKey = '';
    this.resultShown = -1;
    this.gauge = 0; this.gaugeDir = 1;
    this.buildBowl();
    this.stacks = new THREE.Group(); this.T.grp.add(this.stacks); this.stackSig = '';
    this.s3.updaters.add((dt) => this.update(dt));
    this.bindUI();
  }
  get base() { return `rooms/${this.app.code}/chin`; }

  buildBowl() {
    const g = new THREE.Group();
    g.scale.setScalar(K);
    g.position.set(0, TABLE_Y + 0.04 + 0.9 * K, 0);
    this.T.grp.add(g);
    const prof = [[0.01, 0], ...BOWL.profile, [BOWL.rimR + 0.4, BOWL.depth + 0.05], [BOWL.rimR + 0.3, BOWL.depth - 0.5], [BOWL.rimR - 0.3, 2.2], [BOWL.bottomR + 1.2, -0.3], [BOWL.bottomR, -0.5], [BOWL.bottomR, -0.9], [0.01, -0.9]];
    const lathe = new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), 40);
    const cv = document.createElement('canvas'); cv.width = 16; cv.height = 128;
    const cg = cv.getContext('2d');
    cg.fillStyle = '#f2efe8'; cg.fillRect(0, 0, 16, 128);
    // LatheのUV(v)は頂点番号順：内側(0〜4)→縁(5)→外側
    const row = (v) => (1 - v / (prof.length - 1)) * 128;
    cg.fillStyle = '#1d4a96'; cg.fillRect(0, row(5), 16, row(3.6) - row(5)); cg.fillRect(0, row(2.4), 16, 2);
    cg.fillRect(0, row(7.6), 16, row(6.4) - row(7.6));
    cg.fillStyle = '#b02020'; cg.fillRect(0, row(7.1), 16, 3);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const bowl = new THREE.Mesh(lathe, new THREE.MeshLambertMaterial({ map: tex, color: 0xb8b2a6, side: THREE.DoubleSide, flatShading: true }));
    bowl.castShadow = true;
    g.add(bowl);
    const mats = dieTextures();
    this.dice = [0, 1, 2].map((i) => {
      const m = new THREE.Mesh(new RoundedBoxGeometry(1, 1, 1, 3, 0.16), mats);
      m.castShadow = true;
      m.position.set((i - 1) * 1.2, 0.5, 0);
      g.add(m);
      return m;
    });
    this.bowlGroup = g;
  }

  seatAngle(who) {
    if (who === 'house') return this.T.houseSeat.ang;
    const i = this.app.seatIndex('chin', who);
    return i >= 0 ? this.T.seats[i].ang : Math.random() * 6.28;
  }

  // ================= ホスト =================
  decideParent(prev) {
    const seated = this.app.seatedAt('chin');
    if (this.app.settings.chinParent !== 'rotate' || seated.length < 2) return 'house';
    const i = seated.indexOf(prev);
    return seated[(i + 1) % seated.length];
  }
  hostTick() {
    const st = this.st, t = now();
    const sig = `${st.round}|${st.phase}|${st.deadline}|${st.turn}|${st.tries}|${st.roll?.key}|${st.parent}`;
    if (this.lock.sig === sig && performance.now() - this.lock.at < 3000) return;
    const write = (v) => { this.lock = { sig, at: performance.now() }; return dbUpdate(this.base, v); };
    const seated = this.app.seatedAt('chin');
    if (!st.phase) return write({ phase: 'betting', round: 1, parent: this.decideParent(null), deadline: seated.length ? t + BET_MS : 0 });
    if (st.phase === 'betting') {
      if (!seated.length || !this.app.humansAt('chin')) { if (st.deadline) write({ deadline: 0 }); return; }
      if (st.parent !== 'house' && (!seated.includes(st.parent) || this.app.settings.chinParent !== 'rotate')) return write({ parent: this.decideParent(st.parent), bets: null, ready: null });
      if (st.parent === 'house' && this.app.settings.chinParent === 'rotate' && seated.length >= 2) return write({ parent: this.decideParent(null), bets: null, ready: null });
      if (!st.deadline) return write({ deadline: t + BET_MS });
      const children = seated.filter((u) => u !== st.parent);
      const bettors = children.filter((u) => (st.bets?.[u] || 0) > 0);
      const allReady = bettors.length && children.every((u) => st.ready?.[u]);
      if (t >= st.deadline || allReady) {
        if (!bettors.length) return write({ deadline: t + BET_MS });
        // 子：賭け額の多い順 → 最後に親
        const seatOrder = (u) => seated.indexOf(u);
        const kids = [...bettors].sort((a, b) => (st.bets[b] - st.bets[a]) || (seatOrder(a) - seatOrder(b)));
        return write({ phase: 'roll', order: [...kids, st.parent], turn: 0, tries: 0, roll: null, hands: null, turnStart: t, turnDeadline: t + TURN_MS, ready: null });
      }
      return;
    }
    if (st.phase === 'roll') {
      const roller = st.order[st.turn], key = `${st.round}-${st.turn}-${st.tries}`;
      const roll = st.roll;
      if (!roll || roll.key !== key) {
        if (roller === 'house' || this.app.isCpu(roller)) { if (t >= st.turnStart + HOUSE_DELAY + (roller === 'house' ? 0 : Math.random() * 600)) { this.lock = { sig, at: performance.now() }; this.throwDice(roller, 0.3 + Math.random() * 0.45); } }
        else if (t >= st.turnDeadline || !this.app.players[roller]?.online || this.app.players[roller]?.table !== 'chin') { this.lock = { sig, at: performance.now() }; this.throwDice(roller, 0.5); }
        return;
      }
      if (t < roll.at + (roll.n / FPS) * 1000 + AFTER_ROLL) return;
      let h = evalHand(roll.faces, roll.out);
      if (!h.final && st.tries < 2) return write({ tries: st.tries + 1, roll: null, turnStart: t, turnDeadline: t + TURN_MS });
      if (!h.final) h = { ...h, label: '目なし（3投）', final: true };
      const hands = { ...(st.hands || {}), [roller]: h };
      if (st.turn + 1 >= st.order.length) return this.hostResult(write, hands);
      return write({ ['hands/' + roller]: h, turn: st.turn + 1, tries: 0, roll: null, turnStart: t, turnDeadline: t + TURN_MS });
    }
    if (st.phase === 'result' && t >= st.until) {
      return write({ phase: 'betting', round: st.round + 1, parent: this.decideParent(st.parent), deadline: seated.length ? t + BET_MS : 0, bets: null, ready: null, order: null, roll: null, hands: null, result: null });
    }
  }
  hostResult(write, hands) {
    const st = this.st, P = hands[st.parent];
    const lines = []; let parentDelta = 0;
    for (const u of st.order.filter((x) => x !== st.parent)) {
      const bet = st.bets?.[u] || 0;
      const m = settleMult(P, hands[u], st.parent !== 'house');   // プレイヤーが親なら同じ強さは親の勝ち
      const d = bet * m;
      lines.push({ u, d, label: hands[u]?.label || '—' });
      parentDelta -= d;
      if (d) this.app.addChips(u, d);
    }
    if (st.parent !== 'house' && parentDelta) this.app.addChips(st.parent, parentDelta);
    return write({ phase: 'result', hands, until: now() + RESULT_MS, result: { lines, parentDelta, plabel: P.label } });
  }
  throwDice(by, power) {
    const st = this.st;
    const key = `${st.round}-${st.turn}-${st.tries}`;
    const res = simulateThrow(power, this.seatAngle(by));
    return dbTx(`${this.base}/roll`, (cur) => {
      if (cur && cur.key === key) return; // 既に振られている
      return { key, by, frames: res.frames, n: res.n, events: res.events, faces: res.faces, out: res.out, at: now() };
    });
  }

  // ================= 状態受信 =================
  onState(st) {
    this.st = st || {};
    st = this.st;
    const roll = st.roll;
    if (roll && roll.key !== this.replayKey) {
      this.replayKey = roll.key;
      const old = now() - roll.at > 8000;
      this.replay = { f: decodeFrames(roll.frames), n: roll.n, ev: roll.events || [], t: old ? 999 : 0, ei: 0, faces: roll.faces, out: roll.out, by: roll.by, done: false, quiet: old };
    }
    this.T.house.visible = st.parent === 'house';
    this.syncStacks();
    this.renderPanel();
    if (st.phase === 'result' && st.result && this.resultShown !== st.round) {
      this.resultShown = st.round;
      const me = this.app.uid;
      let my = st.result.lines.find((l) => l.u === me)?.d;
      if (st.parent === me) my = st.result.parentDelta;
      if (this.app.myTable === 'chin' && my !== undefined) {
        const bet = st.parent === me ? 1 : (st.bets?.[me] || 0), delta = my;
        this.app.banner(`${delta > 0 ? 'WIN' : delta < 0 ? 'LOSE' : 'ワカレ'}<small>${delta >= 0 ? '+' : ''}${delta.toLocaleString()}</small>`, delta > 0 ? 'p' : delta < 0 ? 'b' : 't', 3500);
        if (delta > 0) sfxWin(delta >= bet * 3); else if (delta < 0) sfxLose();
      }
    }
    this.app.renderTableInfo(); this.app.syncAvatars();
  }
  // ---- 他プレイヤー表示用 ----
  betTotal(u) { return this.st.bets?.[u] || 0; }
  betSummary(u) {
    const st = this.st;
    if (st.parent === u) return '<b class="t">親</b>' + (st.hands?.[u] ? ` ${st.hands[u].label}` : '');
    const b = st.bets?.[u];
    if (!b) return '';
    return `<b>${b.toLocaleString()}</b>` + (st.hands?.[u] ? ` ${st.hands[u].label}` : '');
  }
  isBusy(u) { return this.st.phase === 'roll' && ((this.st.order || []).includes(u)); }
  // ---- CPU ----
  cpuTick() {
    const st = this.st;
    if (st.phase !== 'betting' || !st.deadline) return;
    this.cpu = this.cpu || new CpuPlanner();
    this.cpu.reset(st.round);
    for (const u of this.app.cpusAt('chin')) {
      if (u === st.parent || st.ready?.[u] || !this.cpu.due(u, 1.2, Math.min(8, (st.deadline - now()) / 1000 - 1))) continue;
      this.cpu.finish(u);
      const chips = this.app.players[u]?.chips || 0;
      const amt = Math.random() < 0.1 ? 0 : cpuBetAmount(chips);
      (amt ? dbTx(`${this.base}/bets/${u}`, (x) => (x || 0) + amt) : Promise.resolve()).then(() => dbSet(`${this.base}/ready/${u}`, true));
    }
  }
  syncStacks() {
    const bets = this.st.bets || {};
    const sig = JSON.stringify(bets) + this.app.seatedAt('chin').join(',');
    if (sig === this.stackSig) return;
    this.stackSig = sig; this.stacks.clear();
    for (const [u, v] of Object.entries(bets)) {
      const i = this.app.seatIndex('chin', u);
      if (i < 0 || !v) continue;
      const a = this.T.seats[i].ang;
      const s = makeChipStack(v);
      s.position.set(Math.cos(a) * 0.78, TABLE_Y + 0.045, Math.sin(a) * 0.78);
      this.stacks.add(s);
    }
  }

  // ================= 毎フレーム =================
  update(dt) {
    const r = this.replay;
    if (r && !r.done) {
      r.t += dt;
      const fi = Math.min(r.n - 1, r.t * FPS);
      const i0 = Math.floor(fi), i1 = Math.min(r.n - 1, i0 + 1), a = fi - i0;
      const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
      this.dice.forEach((m, d) => {
        const o0 = (i0 * 3 + d) * 7, o1 = (i1 * 3 + d) * 7, f = r.f;
        m.position.set(
          (f[o0] + (f[o1] - f[o0]) * a) / 1000, (f[o0 + 1] + (f[o1 + 1] - f[o0 + 1]) * a) / 1000, (f[o0 + 2] + (f[o1 + 2] - f[o0 + 2]) * a) / 1000);
        qa.set(f[o0 + 3], f[o0 + 4], f[o0 + 5], f[o0 + 6]).normalize();
        qb.set(f[o1 + 3], f[o1 + 4], f[o1 + 5], f[o1 + 6]).normalize();
        m.quaternion.slerpQuaternions(qa, qb, a);
      });
      while (!r.quiet && r.ei < r.ev.length && r.ev[r.ei][0] / 1000 <= r.t) {
        const [, k, v] = r.ev[r.ei++];
        if (this.app.myTable === 'chin') sfxDice(k, v);
      }
      if (fi >= r.n - 1) {
        r.done = true;
        if (!r.quiet && this.app.myTable === 'chin') {
          const h = evalHand(r.faces, r.out);
          const who = r.by === 'house' ? '胴元' : (this.app.players[r.by]?.name || '');
          const cls = h.rank >= 40 ? 'p' : h.rank < 0 ? 'b' : 't';
          this.app.banner(`${h.label}<small>${who}  [ ${r.faces.join(' ')} ]</small>`, cls, 1800);
        }
      }
    }
    // パワーゲージ
    if (this.myTurn()) {
      this.gauge += this.gaugeDir * dt * 1.25;
      if (this.gauge > 1) { this.gauge = 1; this.gaugeDir = -1; }
      if (this.gauge < 0) { this.gauge = 0; this.gaugeDir = 1; }
      document.getElementById('chinGaugeBar').style.left = (this.gauge * 100) + '%';
    }
    if (this.app.myTable === 'chin') {
      const st = this.st, el = document.getElementById('chinTimer');
      let dl = st.phase === 'betting' ? st.deadline : st.phase === 'roll' && st.order?.[st.turn] !== 'house' && !st.roll ? st.turnDeadline : 0;
      const s = dl ? Math.max(0, Math.ceil((dl - now()) / 1000)) : '';
      if (el.textContent !== String(s)) { el.textContent = s; if (st.phase === 'betting' && s && s <= 5) sfxTick(); }
    }
  }
  myTurn() {
    const st = this.st;
    if (st.phase !== 'roll' || !st.order) return false;
    const key = `${st.round}-${st.turn}-${st.tries}`;
    return st.order[st.turn] === this.app.uid && (!st.roll || st.roll.key !== key) && !this.throwing;
  }
  cameraWanted() {
    const st = this.st;
    if (st.phase !== 'roll') return null;
    const mySeat = this.app.seatIndex('chin', this.app.uid);
    const ang = mySeat >= 0 ? this.T.seats[mySeat].ang : Math.PI / 2;
    const look = this.T.grp.localToWorld(new THREE.Vector3(0, TABLE_Y + 0.05, 0));
    const pos = this.T.grp.localToWorld(new THREE.Vector3(Math.cos(ang) * 0.5, TABLE_Y + 0.62, Math.sin(ang) * 0.5));
    return { key: 'chin-roll-' + st.round, pos, look, dur: 0.9 };
  }

  // ================= 操作 =================
  async addBet(v) {
    const st = this.st, me = this.app.uid;
    if (st.phase !== 'betting' || st.parent === me) return;
    if (this.app.seatIndex('chin', me) < 0) return this.app.toast('満席のため観戦中です');
    const chips = this.app.players[me]?.chips || 0;
    const cur = st.bets?.[me] || 0;
    if (cur + v > chips) return this.app.toast('手持ちチップを超えて賭けられません');
    await dbTx(`${this.base}/bets/${me}`, (x) => (x || 0) + v);
    dbRemove(`${this.base}/ready/${me}`);
    sfxChip();
  }
  async doRoll() {
    if (!this.myTurn()) return;
    this.throwing = true;
    document.getElementById('chinRollBox').classList.add('hidden');
    try { await this.throwDice(this.app.uid, this.gauge); } finally { this.throwing = false; }
  }
  bindUI() {
    document.querySelectorAll('#chinChips button').forEach((b) => { b.onclick = () => this.addBet(+b.dataset.v); });
    document.getElementById('chinClear').onclick = () => { if (this.st.phase === 'betting') dbRemove(`${this.base}/bets/${this.app.uid}`); };
    document.getElementById('chinReady').onclick = () => dbSet(`${this.base}/ready/${this.app.uid}`, true);
    document.getElementById('chinRollBtn').onclick = () => this.doRoll();
  }
  renderPanel() {
    const st = this.st, me = this.app.uid;
    const name = (u) => (u === 'house' ? '胴元（ハウス）' : this.app.players[u]?.name || '—');
    document.getElementById('chinParent').textContent = st.parent ? `親：${name(st.parent)}` : '';
    const isParent = st.parent === me;
    const betting = st.phase === 'betting';
    const box = document.getElementById('chinBetBox');
    box.classList.toggle('hidden', isParent || !betting);
    document.getElementById('chinMyBet').textContent = (st.bets?.[me] || 0).toLocaleString();
    document.getElementById('chinReady').classList.toggle('on', !!st.ready?.[me]);
    let msg = '';
    if (betting) msg = !st.deadline ? 'プレイヤーの着席を待っています' : isParent ? 'あなたが親です。子のベットを待っています' : '子はベットしてください';
    else if (st.phase === 'roll' && st.order) {
      const r = st.order[st.turn];
      msg = `${name(r)} の番（${st.tries + 1}投目）${r === st.parent ? '［親］' : ''}`;
    } else if (st.phase === 'result') msg = `結果（親：${st.result?.plabel || ''}）`;
    if (st.parent && st.parent !== 'house' && st.phase !== 'result') msg += '　※同じ強さは親の勝ち';
    document.getElementById('chinStatus').textContent = msg;
    document.getElementById('chinRollBox').classList.toggle('hidden', !this.myTurn());
    // 役一覧 / 結果
    const hands = st.hands || {};
    const list = document.getElementById('chinHands');
    const rows = (st.order || []).map((u) => {
      const h = hands[u];
      const res = st.result?.lines.find((l) => l.u === u);
      const d = u === st.parent ? st.result?.parentDelta : res?.d;
      const bet = u === st.parent ? '親' : (st.bets?.[u] || 0).toLocaleString();
      return `<div class="row ${u === me ? 'me' : ''}"><span>${name(u)}</span><span>${bet}</span><span>${h ? h.label : '…'}</span><span class="${d > 0 ? 'plus' : d < 0 ? 'minus' : ''}">${d === undefined || u === 'house' ? '' : (d >= 0 ? '+' : '') + d.toLocaleString()}</span></div>`;
    });
    list.innerHTML = rows.join('');
  }
}
