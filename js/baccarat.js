// バカラ（プント・バンコ）— ルール / ホスト進行 / 3D表示 / 絞り
import * as THREE from 'three';
import { now, dbUpdate, dbSet, dbTx, dbRemove } from './net.js';
import { PeelCard, CARD_W, CARD_H, bacValue } from './cards.js';
import { TABLE_Y, makeChipStack } from './scene.js';
import { CpuPlanner, cpuBetAmount, rand } from './cpu.js';
import { sfxChip, sfxFlip, sfxWin, sfxLose, sfxHeart, sfxTick } from './audio.js';

const BET_MS = 20000, DEAL_MS = 1500, SQUEEZE_MS = 30000, AUTO_MS = 1100, STEP_PAUSE = 1300, RESULT_MS = 6500;
const REVEAL_AT = 0.62;
const SIDE_NAME = { p: 'PLAYER', b: 'BANKER', t: 'TIE' };

// ---------- ルール ----------
export function newShoe(decks = 8) {
  const a = [];
  for (let d = 0; d < decks; d++) for (let c = 0; c < 52; c++) a.push(c);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
export const handTotal = (cards) => cards.reduce((s, c) => s + bacValue(c), 0) % 10;
export function dealHand(draw) {
  const p = [draw()], b = [draw()];
  p.push(draw()); b.push(draw());
  const pt = handTotal(p), bt = handTotal(b);
  if (pt >= 8 || bt >= 8) return { p, b, natural: true };
  let p3 = null;
  if (pt <= 5) { p3 = draw(); p.push(p3); }
  let bDraw;
  if (p3 === null) bDraw = bt <= 5;
  else {
    const t = bacValue(p3);
    if (bt <= 2) bDraw = true;
    else if (bt === 3) bDraw = t !== 8;
    else if (bt === 4) bDraw = t >= 2 && t <= 7;
    else if (bt === 5) bDraw = t >= 4 && t <= 7;
    else if (bt === 6) bDraw = t === 6 || t === 7;
    else bDraw = false;
  }
  if (bDraw) b.push(draw());
  return { p, b, natural: false };
}
const betTotal = (b) => (b?.p || 0) + (b?.b || 0) + (b?.t || 0);

// 卓上のカード位置（テーブルローカル）
function slotPos(T, slot) {
  const side = slot[0] === 'p' ? -1 : 1, i = +slot[1];
  const z = T.cz + 0.21;
  if (i === 2) return { x: side * 0.41, z: z + 0.27, rot: Math.PI / 2 };   // 3枚目は手前に横向き
  return { x: side * (i === 0 ? 0.52 : 0.3), z, rot: 0 };
}

export class Baccarat {
  constructor(app) {
    this.app = app;
    this.s3 = app.scene3d;
    this.T = this.s3.bac;
    this.st = {};
    this.cards = {};          // slot -> PeelCard
    this.stacks = new THREE.Group(); this.T.grp.add(this.stacks);
    this.stackSig = '';
    this.chipVal = 100;
    this.drag = null;
    this.lastPeelSend = 0;
    this.lock = { sig: '', at: 0 };
    this.heartT = 0;
    this.roundSeen = -1;
    this.resultShown = -1;
    this.ray = new THREE.Raycaster();
    this.s3.updaters.add((dt) => this.update(dt));
    this.bindUI();
    this.bindPointer();
  }
  get base() { return `rooms/${this.app.code}/bac`; }

  // ================= ホスト =================
  hostTick() {
    const st = this.st, t = now();
    const sig = `${st.round}|${st.phase}|${st.step}|${st.deadline}|${st.doneAt}|${JSON.stringify(st.rev || {})}`;
    if (this.lock.sig === sig && performance.now() - this.lock.at < 3000) return;
    const write = (v) => { this.lock = { sig, at: performance.now() }; return dbUpdate(this.base, v); };
    const seated = this.app.seatedAt('bac');
    if (!st.phase) return write({ phase: 'betting', round: 1, deadline: seated.length ? t + BET_MS : 0 });
    switch (st.phase) {
      case 'betting': {
        if (!seated.length || !this.app.humansAt('bac')) { if (st.deadline) write({ deadline: 0 }); return; }
        if (!st.deadline) return write({ deadline: t + BET_MS });
        const bets = st.bets || {};
        const anyBet = Object.values(bets).some((b) => betTotal(b) > 0);
        const ready = st.ready || {};
        const allReady = anyBet && seated.every((u) => ready[u]);
        if (t >= st.deadline || allReady) {
          if (anyBet) return this.hostDeal(write);
          return write({ deadline: t + BET_MS });
        }
        return;
      }
      case 'deal':
        if (t >= st.until) return write(this.stepTimes(st, 0));
        return;
      case 'squeeze': {
        const s = st.steps[st.step], rev = st.rev || {};
        const all = s.slots.every((k) => rev[k]);
        if (all) {
          if (!st.doneAt) return write({ doneAt: t });
          if (t >= st.doneAt + (s.auto ? 700 : STEP_PAUSE)) {
            if (st.step + 1 < st.steps.length) return write(this.stepTimes(st, st.step + 1));
            return this.hostResult(write);
          }
        } else if (t >= st.deadline) {
          const upd = {}; s.slots.forEach((k) => { upd['rev/' + k] = true; });
          return write(upd);
        }
        return;
      }
      case 'result':
        if (t >= st.until) {
          return write({
            phase: 'betting', round: (st.round || 0) + 1, deadline: seated.length ? t + BET_MS : 0,
            bets: null, ready: null, hand: null, squeezer: null, steps: null, step: 0, rev: null, peel: null, result: null, doneAt: 0,
          });
        }
    }
  }
  stepTimes(st, i) {
    const s = st.steps[i];
    const sq = st.squeezer?.[s.side];
    const live = !s.auto && sq && this.app.players[sq]?.online;
    return { phase: 'squeeze', step: i, doneAt: 0, deadline: now() + (live ? SQUEEZE_MS : AUTO_MS) };
  }
  hostDeal(write) {
    const st = this.st;
    let shoe = st.shoe ? st.shoe.split(',').map(Number) : null, idx = st.shoeIdx || 0, fresh = false;
    if (!shoe || shoe.length - idx < 16) { shoe = newShoe(); idx = 1; fresh = true; } // 1枚バーン
    const h = dealHand(() => shoe[idx++]);
    const bets = st.bets || {};
    const pick = (side) => {
      let best = null, amt = 0;
      for (const [u, b] of Object.entries(bets)) {
        if (!this.app.players[u]?.online || this.app.players[u]?.table !== 'bac') continue;
        if ((b[side] || 0) > amt) { amt = b[side]; best = u; }
      }
      return best;
    };
    // 1枚目はディーラーがオープン → 2枚目以降を1枚ずつ配って絞る
    const steps = [{ side: 'p', slots: ['p0'], auto: true }, { side: 'b', slots: ['b0'], auto: true }, { side: 'p', slots: ['p1'] }, { side: 'b', slots: ['b1'] }];
    if (h.p.length === 3) steps.push({ side: 'p', slots: ['p2'] });
    if (h.b.length === 3) steps.push({ side: 'b', slots: ['b2'] });
    const upd = {
      phase: 'deal', until: now() + DEAL_MS, hand: { p: h.p, b: h.b }, squeezer: { p: pick('p'), b: pick('b') },
      steps, step: 0, rev: null, peel: null, doneAt: 0, shoeIdx: idx, ready: null,
    };
    if (fresh) upd.shoe = shoe.join(',');
    return write(upd);
  }
  hostResult(write) {
    const st = this.st;
    const pt = handTotal(st.hand.p), bt = handTotal(st.hand.b);
    const w = pt > bt ? 'p' : bt > pt ? 'b' : 't';
    const nets = {};
    for (const [u, b] of Object.entries(st.bets || {})) {
      let ret = 0;
      if (w === 'p') ret += (b.p || 0) * 2;
      if (w === 'b') ret += (b.b || 0) + Math.floor((b.b || 0) * 0.95);
      if (w === 't') ret += (b.t || 0) * 9 + (b.p || 0) + (b.b || 0);
      nets[u] = ret - betTotal(b);
      if (ret > 0) this.app.addChips(u, ret);
    }
    const hist = (st.history || []).concat([w]).slice(-66);
    return write({ phase: 'result', until: now() + RESULT_MS, result: { w, pt, bt, nets }, history: hist });
  }

  // ================= 状態受信 =================
  onState(st) {
    const prev = this.st;
    this.st = st || {};
    st = this.st;
    if (st.round !== this.roundSeen) { this.clearCards(); this.roundSeen = st.round; }
    if (!st.hand) this.clearCards();
    this.syncCards(prev);
    this.syncStacks();
    this.renderPanel();
    if (st.phase === 'result' && st.result && this.resultShown !== st.round) {
      this.resultShown = st.round;
      const r = st.result, my = r.nets?.[this.app.uid];
      const txt = r.w === 't' ? `TIE  ${r.pt} - ${r.bt}` : `${SIDE_NAME[r.w]} WIN  ${r.pt} - ${r.bt}`;
      if (this.app.myTable === 'bac') {
        this.app.banner(txt + (my !== undefined ? `<small>${my >= 0 ? '+' : ''}${my.toLocaleString()}</small>` : ''), r.w, 3500);
        if (my > 0) sfxWin(my > 5000); else if (my < 0) sfxLose();
      }
    }
    this.app.renderTableInfo(); this.app.syncAvatars();
  }
  // ---- 他プレイヤー表示用 ----
  betTotal(u) { return betTotal(this.st.bets?.[u]); }
  betSummary(u) {
    const b = this.st.bets?.[u]; if (!b) return '';
    const f = (k, l) => (b[k] ? `<b class="${k}">${l} ${b[k].toLocaleString()}</b>` : '');
    const sq = this.st.squeezer && Object.entries(this.st.squeezer).filter(([, v]) => v === u).map(([k]) => (k === 'p' ? 'P' : 'B')).join('');
    return f('p', 'P') + f('b', 'B') + f('t', 'T') + (sq ? ` <span class="sqm">絞り${sq}</span>` : '');
  }
  isBusy(u) { return this.st.phase !== 'betting' && this.betTotal(u) > 0; }

  // ---- CPU（ホストが操作） ----
  cpuTick() {
    const st = this.st;
    this.cpu = this.cpu || new CpuPlanner();
    this.cpu.reset(st.round);
    if (st.phase === 'betting' && st.deadline) {
      for (const u of this.app.cpusAt('bac')) {
        if (st.ready?.[u] || !this.cpu.due(u, 1.2, Math.min(9, (st.deadline - now()) / 1000 - 1))) continue;
        this.cpu.finish(u); this.cpuBet(u);
      }
    }
    if (st.phase === 'squeeze' && st.steps) {
      const s = st.steps[st.step], sq = st.squeezer?.[s.side], slot = s.slots[0];
      if (s.auto || !sq || !this.app.isCpu(sq) || st.rev?.[slot]) return;
      const key = `${st.round}-${st.step}`;
      if (!this.cpuSq || this.cpuSq.key !== key) this.cpuSq = { key, a: -0.25, r: 0, dir: [[1, 0], [0, 1], [0.58, 0.81], [-0.58, 0.81]][Math.floor(Math.random() * 4)] };
      const c = this.cpuSq;
      if (c.a > 0.15 && c.r === 0 && Math.random() < 0.08) { c.r = 1; c.a = 0; }  // ときどき90度回す
      c.a += rand(0.02, 0.07);
      if (c.a <= 0) return;
      if (c.a >= REVEAL_AT) { dbSet(`${this.base}/rev/${slot}`, true); return; }
      dbSet(`${this.base}/peel/${slot}`, { x: c.dir[0], z: c.dir[1], a: +c.a.toFixed(3), r: c.r });
    }
  }
  async cpuBet(u) {
    const chips = this.app.players[u]?.chips || 0;
    const amt = Math.random() < 0.1 ? 0 : cpuBetAmount(chips);
    if (amt) {
      const r = Math.random(), side = r < 0.46 ? 'p' : r < 0.92 ? 'b' : 't';
      const v = side === 't' ? Math.max(10, Math.round(amt / 5 / 10) * 10) : amt;
      if (await this.app.spendFor(u, v)) await dbTx(`${this.base}/bets/${u}/${side}`, (x) => (x || 0) + v);
    }
    dbSet(`${this.base}/ready/${u}`, true);
  }
  clearCards() {
    for (const c of Object.values(this.cards)) { this.T.grp.remove(c.mesh); }
    this.cards = {}; this.drag = null;
  }
  slotStep(slot) {
    const steps = this.st.steps || [];
    return steps.findIndex((s) => s.slots.includes(slot));
  }
  syncCards(prev) {
    const st = this.st;
    if (!st.hand || !['deal', 'squeeze', 'result'].includes(st.phase)) return;
    const rev = st.rev || {};
    const slots = [];
    st.hand.p.forEach((_, i) => slots.push('p' + i));
    st.hand.b.forEach((_, i) => slots.push('b' + i));
    const fresh = prev.phase !== 'deal' && st.phase === 'deal';
    let order = 0;
    for (const slot of ['p0', 'b0', 'p1', 'b1', 'p2', 'b2']) {
      if (!slots.includes(slot)) continue;
      const si = this.slotStep(slot);
      const visible = si <= 1 || (st.phase === 'squeeze' && st.step >= si) || st.phase === 'result';
      if (!visible) continue;
      const cardId = st.hand[slot[0]][+slot[1]];
      let c = this.cards[slot];
      if (!c) {
        c = new PeelCard(cardId); c.slot = slot;
        const sp = slotPos(this.T, slot);
        c.setBaseRot(sp.rot);
        const to = new THREE.Vector3(sp.x, TABLE_Y + 0.036, sp.z);
        c.baseY = to.y;
        const animate = fresh || (st.phase === 'squeeze' && st.step === si && !rev[slot]);
        if (animate) {
          const from = this.T.shoePos.clone();
          c.anim = { from, to, t: -(fresh ? order * 0.42 : 0.1), dur: 0.45 };
          c.mesh.position.copy(from); c.mesh.visible = false;
          order++;
        } else c.mesh.position.copy(to);
        this.T.grp.add(c.mesh);
        this.cards[slot] = c;
        if (rev[slot] && !animate) c.setFaceUpImmediate(true);
      }
      c.setCard(cardId, !rev[slot]);
      if (rev[slot] && !c.faceUp && !c.flipping) {
        if (prev.rev?.[slot] || !prev.phase) c.setFaceUpImmediate(true);
        else { c.flip(); sfxFlip(); }
      }
      const pe = st.peel?.[slot];
      if (pe && !rev[slot] && !(this.drag && this.drag.slot === slot)) { c.setRot(pe.r || 0); c.setPeel(pe.x, pe.z, pe.a); }
    }
  }
  syncStacks() {
    const bets = this.st.bets || {};
    const sig = JSON.stringify(bets) + '|' + this.app.seatedAt('bac').join(',');
    if (sig === this.stackSig) return;
    this.stackSig = sig;
    this.stacks.clear();
    const radii = { p: 1.405, b: 1.185, t: 0.985 };
    for (const [u, b] of Object.entries(bets)) {
      const seat = this.app.seatIndex('bac', u);
      if (seat < 0) continue;
      const ang = this.T.seats[seat].ang;
      for (const side of ['p', 'b', 't']) {
        if (!b[side]) continue;
        const st = makeChipStack(b[side]);
        st.position.set(Math.cos(ang) * radii[side], TABLE_Y + 0.032, this.T.cz + Math.sin(ang) * radii[side]);
        this.stacks.add(st);
      }
    }
  }

  // ================= 毎フレーム =================
  update(dt) {
    for (const c of Object.values(this.cards)) {
      if (c.anim) {
        c.anim.t += dt;
        const k = Math.min(1, Math.max(0, c.anim.t / c.anim.dur));
        if (c.anim.t >= 0 && !c.mesh.visible) { c.mesh.visible = true; sfxFlip(); }
        c.mesh.position.lerpVectors(c.anim.from, c.anim.to, 1 - Math.pow(1 - k, 3));
        c.mesh.position.y += Math.sin(k * Math.PI) * 0.03;
        if (k >= 1) { c.mesh.position.copy(c.anim.to); c.anim = null; }
      }
      c.update(dt);
    }
    // 絞り中のドキドキ音
    if (this.st.phase === 'squeeze' && this.app.myTable === 'bac') {
      const peeling = Object.values(this.cards).some((c) => !c.faceUp && c.amount > 0.12);
      this.heartT -= dt;
      if (peeling && this.heartT <= 0) { sfxHeart(); this.heartT = 0.85; }
    }
    // タイマー表示
    if (this.app.myTable === 'bac') {
      const el = document.getElementById('bacTimer');
      const st = this.st;
      if (st.phase === 'betting' && st.deadline) {
        const s = Math.max(0, Math.ceil((st.deadline - now()) / 1000));
        if (el.textContent !== String(s)) { el.textContent = s; if (s <= 5 && s > 0) sfxTick(); }
      } else if (st.phase === 'squeeze') {
        const s = Math.max(0, Math.ceil((st.deadline - now()) / 1000));
        el.textContent = s > 1 ? s : '';
      } else el.textContent = '';
      this.renderScore();
    }
  }

  // カメラ：絞り中は全員がカードのアップを見る
  cameraWanted() {
    const st = this.st;
    if (st.phase !== 'squeeze' || !st.steps) return null;
    const s = st.steps[st.step];
    if (s.auto) {
      const look = this.T.grp.localToWorld(new THREE.Vector3(0, TABLE_Y, this.T.cz + 0.3));
      const pos = this.T.grp.localToWorld(new THREE.Vector3(0, TABLE_Y + 1.0, this.T.cz + 1.05));
      return { key: `bac-open-${st.round}`, pos, look, dur: 0.9 };
    }
    const pts = s.slots.map((k) => slotPos(this.T, k));
    const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length, cz = pts[0].z;
    const look = this.T.grp.localToWorld(new THREE.Vector3(cx, TABLE_Y, cz + 0.12));
    const pos = this.T.grp.localToWorld(new THREE.Vector3(cx, TABLE_Y + 0.5, cz + 0.4));
    return { key: `bac-sq-${st.round}-${st.step}`, pos, look, dur: 0.9 };
  }

  // ================= 絞り操作 =================
  canSqueeze(slot) {
    const st = this.st;
    if (st.phase !== 'squeeze' || !st.steps) return false;
    const s = st.steps[st.step];
    return !s.auto && s.slots.includes(slot) && st.squeezer?.[s.side] === this.app.uid && !(st.rev || {})[slot];
  }
  bindPointer() {
    const cv = this.s3.canvas;
    const toNdc = (e) => new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    cv.addEventListener('contextmenu', (e) => { if (this.app.myTable === 'bac' && this.myActiveCard()) { e.preventDefault(); this.rotateMine(); } });
    window.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'r' && this.app.myTable === 'bac' && document.activeElement?.tagName !== 'INPUT') this.rotateMine(); });
    cv.addEventListener('pointerdown', (e) => {
      if (this.app.myTable !== 'bac' || e.button === 2) return;
      this.ray.setFromCamera(toNdc(e), this.s3.camera);
      const meshes = Object.values(this.cards).filter((c) => this.canSqueeze(c.slot)).map((c) => c.mesh);
      const hit = this.ray.intersectObjects(meshes, false)[0];
      if (!hit) return;
      const c = hit.object.userData.card;
      const lp = c.mesh.worldToLocal(hit.point.clone());
      const dir = PeelCard.dirFromGrab(lp.x, lp.z);
      c.dir.copy(dir); c.amount = 0; c.target = 0; c._pending = null;
      this.drag = { c, slot: c.slot, s0: lp.x * dir.x + lp.z * dir.y, id: e.pointerId };
      cv.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const c = this.drag.c;
      if (!this.canSqueeze(c.slot)) { this.drag = null; return; }
      this.ray.setFromCamera(toNdc(e), this.s3.camera);
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -c.mesh.getWorldPosition(new THREE.Vector3()).y);
      const p = new THREE.Vector3();
      if (!this.ray.ray.intersectPlane(plane, p)) return;
      const lp = c.mesh.worldToLocal(p);
      const s = lp.x * c.dir.x + lp.z * c.dir.y;
      const d = Math.max(0, this.drag.s0 - s);
      const a = Math.min(1, d / (4 * c.extent()));
      c.target = a; c.amount = a;
      const t = performance.now();
      if (t - this.lastPeelSend > 70) {
        this.lastPeelSend = t;
        dbSet(`${this.base}/peel/${c.slot}`, { x: +c.dir.x.toFixed(3), z: +c.dir.y.toFixed(3), a: +a.toFixed(3), r: c.quarter });
      }
      if (a >= REVEAL_AT) {
        dbSet(`${this.base}/rev/${c.slot}`, true);
        this.drag = null;
      }
    });
    const end = () => {
      if (!this.drag) return;
      const c = this.drag.c;
      dbSet(`${this.base}/peel/${c.slot}`, { x: +c.dir.x.toFixed(3), z: +c.dir.y.toFixed(3), a: +c.target.toFixed(3), r: c.quarter });
      this.drag = null;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }
  myActiveCard() {
    const st = this.st;
    if (st.phase !== 'squeeze' || !st.steps) return null;
    const s = st.steps[st.step];
    const slot = s.slots.find((k) => this.canSqueeze(k));
    return slot ? this.cards[slot] : null;
  }
  rotateMine() {
    const c = this.myActiveCard();
    if (!c) return;
    this.drag = null;
    c.setRot(c.quarter + 1);
    dbSet(`${this.base}/peel/${c.slot}`, { x: +c.dir.x.toFixed(3), z: +c.dir.y.toFixed(3), a: 0, r: c.quarter });
  }
  openAll() {
    const st = this.st;
    if (st.phase !== 'squeeze') return;
    const s = st.steps[st.step];
    if (s.auto || st.squeezer?.[s.side] !== this.app.uid) return;
    const upd = {}; s.slots.forEach((k) => { upd['rev/' + k] = true; });
    dbUpdate(this.base, upd);
  }

  // ================= ベット =================
  async bet(side) {
    const st = this.st;
    if (st.phase !== 'betting' || (st.deadline && st.deadline - now() < 600)) return;
    if (this.app.seatIndex('bac', this.app.uid) < 0) return this.app.toast('満席のため観戦中です');
    const amt = this.chipVal;
    if (!(await this.app.spendChips(amt))) return this.app.toast('チップが足りません');
    await dbTx(`${this.base}/bets/${this.app.uid}/${side}`, (v) => (v || 0) + amt);
    dbRemove(`${this.base}/ready/${this.app.uid}`);
    sfxChip();
  }
  async clearBets() {
    const st = this.st;
    if (st.phase !== 'betting') return;
    const b = st.bets?.[this.app.uid];
    const tot = betTotal(b);
    if (!tot) return;
    await dbRemove(`${this.base}/bets/${this.app.uid}`);
    await this.app.addChips(this.app.uid, tot);
  }
  async rebet() {
    if (!this.lastBet) return;
    for (const side of ['p', 'b', 't']) {
      const v = this.lastBet[side] || 0;
      if (!v) continue;
      if (!(await this.app.spendChips(v))) return this.app.toast('チップが足りません');
      await dbTx(`${this.base}/bets/${this.app.uid}/${side}`, (x) => (x || 0) + v);
    }
    sfxChip();
  }

  // ================= UI =================
  bindUI() {
    document.querySelectorAll('#bacChips button').forEach((b) => {
      b.onclick = () => {
        this.chipVal = +b.dataset.v;
        document.querySelectorAll('#bacChips button').forEach((x) => x.classList.toggle('sel', x === b));
      };
    });
    document.getElementById('betP').onclick = () => this.bet('p');
    document.getElementById('betB').onclick = () => this.bet('b');
    document.getElementById('betT').onclick = () => this.bet('t');
    document.getElementById('bacClear').onclick = () => this.clearBets();
    document.getElementById('bacRebet').onclick = () => this.rebet();
    document.getElementById('bacReady').onclick = () => dbSet(`${this.base}/ready/${this.app.uid}`, true);
    document.getElementById('bacOpen').onclick = () => this.openAll();
    document.getElementById('bacRotate').onclick = () => this.rotateMine();
  }
  renderPanel() {
    const st = this.st, me = this.app.uid;
    const myBet = st.bets?.[me] || {};
    if (betTotal(myBet) > 0) this.lastBet = { ...myBet };
    const fmt = (v) => (v ? v.toLocaleString() : '—');
    document.querySelector('#betP .amt').textContent = fmt(myBet.p);
    document.querySelector('#betB .amt').textContent = fmt(myBet.b);
    document.querySelector('#betT .amt').textContent = fmt(myBet.t);
    const betting = st.phase === 'betting';
    document.getElementById('bacBetBox').classList.toggle('hidden', !betting);
    document.getElementById('bacRoad').classList.toggle('hidden', st.phase === 'squeeze');
    document.getElementById('bacReady').classList.toggle('on', !!st.ready?.[me]);
    // ステータス
    let msg = '';
    const name = (u) => this.app.players[u]?.name || '—';
    if (betting) msg = st.deadline ? 'ベット受付中' : 'プレイヤーの着席を待っています';
    else if (st.phase === 'deal') msg = 'カードを配っています…';
    else if (st.phase === 'squeeze' && st.steps) {
      const s = st.steps[st.step], sq = st.squeezer?.[s.side];
      const nth = `（${+s.slots[0][1] + 1}枚目）`;
      msg = sq && !s.auto ? `${name(sq)} が ${SIDE_NAME[s.side]}${nth} を絞っています` : `ディーラーが ${SIDE_NAME[s.side]}${nth} をオープン`;
    } else if (st.phase === 'result') msg = '結果発表';
    document.getElementById('bacStatus').textContent = msg;
    // 絞り操作
    const s = st.phase === 'squeeze' && st.steps ? st.steps[st.step] : null;
    const mine = s && !s.auto && st.squeezer?.[s.side] === me && s.slots.some((k) => !(st.rev || {})[k]);
    document.getElementById('sqCtrl').classList.toggle('hidden', !mine);
    // 出目履歴（ビーズロード）
    const road = document.getElementById('bacRoad');
    const h = st.history || [];
    road.innerHTML = h.slice(-36).map((w) => `<i class="${w}">${w === 'p' ? 'P' : w === 'b' ? 'B' : 'T'}</i>`).join('');
  }
  renderScore() {
    const st = this.st, el = document.getElementById('bacScore');
    if (!st.hand || !['squeeze', 'result'].includes(st.phase)) { el.classList.add('hidden'); return; }
    const shown = (side) => {
      const arr = st.hand[side].map((c, i) => ({ c, k: side + i })).filter((o) => this.cards[o.k]?.faceUp);
      return arr.length ? handTotal(arr.map((o) => o.c)) : '-';
    };
    el.classList.remove('hidden');
    const html = `<span class="p">PLAYER <b>${shown('p')}</b></span><span class="b">BANKER <b>${shown('b')}</b></span>`;
    if (el.innerHTML !== html) el.innerHTML = html;
  }
}
