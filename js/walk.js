// カジノ内の自由歩行（一人称）— WASD/矢印 + ドラッグで視点、スマホは左側ジョイスティック
import * as THREE from 'three';
import { dbUpdate } from './net.js';

const SPEED = 3.0, EYE = 1.58, ROOM_R = 9.2, BODY_R = 0.35;

export class Walker {
  constructor(app) {
    this.app = app;
    this.s3 = app.scene3d;
    this.pos = new THREE.Vector3(0, 0, 6.5);
    this.yaw = 0; this.pitch = -0.12;
    this.keys = new Set();
    this.look = null; this.joy = null;
    this.active = false;
    this.lastSend = 0; this.sent = '';
    this.near = null;
    this.moving = false;
    this.bind();
  }

  setActive(on, standAt = null) {
    if (standAt) { this.pos.set(standAt[0], 0, standAt[1]); this.yaw = standAt[2] ?? this.yaw; }
    if (on === this.active && !standAt) return;
    this.active = on;
    if (on) this.s3.setFollow(() => this.cameraPose());
    document.getElementById('walkHelp').classList.toggle('hidden', !on);
    if (!on) { this.setNear(null); this.keys.clear(); }
    this.sendPos(true);
  }
  cameraPose() {
    const f = new THREE.Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
    const bob = this.moving ? Math.sin(performance.now() / 120) * 0.025 : 0;
    const p = new THREE.Vector3(this.pos.x, EYE + bob, this.pos.z);
    return { pos: p, look: p.clone().add(f), snap: true };
  }

  bind() {
    const typing = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
    window.addEventListener('keydown', (e) => {
      if (!this.active || typing()) return;
      const k = e.key.toLowerCase();
      this.keys.add(k);
      if (k === 'e' && this.near) this.app.sit(this.near, 'play');
      if (k === 'f' && this.near) this.app.sit(this.near, 'watch');
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
    const cv = this.s3.canvas;
    cv.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      const joyZone = e.pointerType !== 'mouse' && e.clientX < window.innerWidth * 0.4;
      if (joyZone) {
        this.joy = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 };
        const j = document.getElementById('joy');
        j.style.left = e.clientX + 'px'; j.style.top = e.clientY + 'px'; j.classList.remove('hidden');
      } else this.look = { id: e.pointerId, x: e.clientX, y: e.clientY };
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this.active) return;
      if (this.joy && e.pointerId === this.joy.id) {
        this.joy.dx = Math.max(-1, Math.min(1, (e.clientX - this.joy.x0) / 50));
        this.joy.dy = Math.max(-1, Math.min(1, (e.clientY - this.joy.y0) / 50));
        document.getElementById('joyKnob').style.transform = `translate(${this.joy.dx * 30}px, ${this.joy.dy * 30}px)`;
      } else if (this.look && e.pointerId === this.look.id) {
        const s = e.pointerType === 'mouse' ? 0.005 : 0.007;
        this.yaw -= (e.clientX - this.look.x) * s;
        this.pitch = Math.max(-1.1, Math.min(0.7, this.pitch - (e.clientY - this.look.y) * s));
        this.look.x = e.clientX; this.look.y = e.clientY;
      }
    });
    const end = (e) => {
      if (this.joy && e.pointerId === this.joy.id) {
        this.joy = null; document.getElementById('joy').classList.add('hidden');
        document.getElementById('joyKnob').style.transform = '';
      }
      if (this.look && e.pointerId === this.look.id) this.look = null;
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    document.getElementById('nearPlay').onclick = () => this.near && this.app.sit(this.near, 'play');
    document.getElementById('nearWatch').onclick = () => this.near && this.app.sit(this.near, 'watch');
  }

  update(dt) {
    if (!this.active) return;
    let fx = 0, fz = 0;
    const k = this.keys;
    if (k.has('w') || k.has('arrowup')) fz += 1;
    if (k.has('s') || k.has('arrowdown')) fz -= 1;
    if (k.has('a')) fx -= 1;
    if (k.has('d')) fx += 1;
    if (k.has('arrowleft')) this.yaw += dt * 2.2;
    if (k.has('arrowright')) this.yaw -= dt * 2.2;
    if (this.joy) { fx += this.joy.dx; fz -= this.joy.dy; }
    const len = Math.hypot(fx, fz);
    this.moving = len > 0.1;
    if (this.moving) {
      const sp = (k.has('shift') ? 1.7 : 1) * SPEED * Math.min(1, len) / len;
      const sx = -Math.sin(this.yaw), sz = -Math.cos(this.yaw);   // 前方
      const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);    // 右
      this.pos.x += (sx * fz + rx * fx) * sp * dt;
      this.pos.z += (sz * fz + rz * fx) * sp * dt;
      this.collide();
    }
    this.checkNear();
    this.sendPos();
  }
  collide() {
    const p = this.pos;
    const r = Math.hypot(p.x, p.z);
    if (r > ROOM_R) { p.x *= ROOM_R / r; p.z *= ROOM_R / r; }
    for (const o of this.s3.obstacles) {
      if (o.box) {
        const [x0, z0, x1, z1] = o.box;
        const cx = Math.max(x0, Math.min(x1, p.x)), cz = Math.max(z0, Math.min(z1, p.z));
        const dx = p.x - cx, dz = p.z - cz, d = Math.hypot(dx, dz);
        if (d < BODY_R) {
          if (d > 1e-4) { p.x = cx + dx / d * BODY_R; p.z = cz + dz / d * BODY_R; }
          else { // 箱の内側：一番近い辺へ押し出す
            const opts = [[p.x - x0, x0 - BODY_R, null], [x1 - p.x, x1 + BODY_R, null], [p.z - z0, null, z0 - BODY_R], [z1 - p.z, null, z1 + BODY_R]].sort((a, b) => a[0] - b[0]);
            if (opts[0][1] !== null) p.x = opts[0][1]; else p.z = opts[0][2];
          }
        }
      } else {
        const dx = p.x - o.x, dz = p.z - o.z, d = Math.hypot(dx, dz), m = o.r + BODY_R;
        if (d < m) { p.x = o.x + dx / (d || 1) * m; p.z = o.z + dz / (d || 1) * m; }
      }
    }
  }
  checkNear() {
    let best = null, bd = 1e9;
    for (const [t, s] of Object.entries(this.s3.spots)) {
      const d = Math.hypot(this.pos.x - s.x, this.pos.z - s.z);
      if (d < s.r && d < bd) { bd = d; best = t; }
    }
    this.setNear(best);
    if (best) {
      const cap = this.app.capacity(best), n = this.app.seatedAt(best).length;
      const info = `${n}/${cap}席`;
      const el = document.getElementById('nearInfo');
      if (el.textContent !== info) el.textContent = info;
      document.getElementById('nearPlay').disabled = n >= cap;
    }
  }
  setNear(t) {
    if (t === this.near) return;
    this.near = t;
    const el = document.getElementById('nearPrompt');
    el.classList.toggle('hidden', !t);
    if (t) document.getElementById('nearName').textContent = this.s3.spots[t].name;
  }
  sendPos(force = false) {
    const nowMs = performance.now();
    if (!force && nowMs - this.lastSend < 150) return;
    const v = { x: +this.pos.x.toFixed(2), z: +this.pos.z.toFixed(2), r: +((this.yaw + Math.PI) % (Math.PI * 2)).toFixed(2) };
    const sig = JSON.stringify(v);
    if (sig === this.sent) return;
    this.sent = sig; this.lastSend = nowMs;
    dbUpdate(`rooms/${this.app.code}/players/${this.app.uid}`, { pos: v });
  }
}
