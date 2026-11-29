// トランプのテクスチャ生成 + 「絞り」できる3Dカード
import * as THREE from 'three';

export const CARD_W = 0.2, CARD_H = 0.28;
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const cardRank = (c) => c % 13;
export const cardSuit = (c) => Math.floor(c / 13) % 4;
export const bacValue = (c) => { const r = cardRank(c); return r >= 9 ? 0 : r + 1; };
export const cardName = (c) => SUITS[cardSuit(c)] + RANKS[cardRank(c)];

const PIPS = {
  1: [[0.5, 0.5]],
  2: [[0.5, 0.2], [0.5, 0.8]],
  3: [[0.5, 0.2], [0.5, 0.5], [0.5, 0.8]],
  4: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.8], [0.7, 0.8]],
  5: [[0.3, 0.2], [0.7, 0.2], [0.5, 0.5], [0.3, 0.8], [0.7, 0.8]],
  6: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.5], [0.7, 0.5], [0.3, 0.8], [0.7, 0.8]],
  7: [[0.3, 0.2], [0.7, 0.2], [0.5, 0.35], [0.3, 0.5], [0.7, 0.5], [0.3, 0.8], [0.7, 0.8]],
  8: [[0.3, 0.2], [0.7, 0.2], [0.5, 0.35], [0.3, 0.5], [0.7, 0.5], [0.5, 0.65], [0.3, 0.8], [0.7, 0.8]],
  9: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.4], [0.7, 0.4], [0.5, 0.5], [0.3, 0.6], [0.7, 0.6], [0.3, 0.8], [0.7, 0.8]],
  10: [[0.3, 0.2], [0.7, 0.2], [0.5, 0.3], [0.3, 0.4], [0.7, 0.4], [0.3, 0.6], [0.7, 0.6], [0.5, 0.7], [0.3, 0.8], [0.7, 0.8]],
};

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function mkCanvas() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 358; return c;
}
function toTex(cv) {
  const t = new THREE.CanvasTexture(cv);
  t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

const faceCache = new Map();
// masked=true: 絞り中はカード隅のインデックス（♠3など）を指で隠す想定で描かない
export function faceTexture(card, masked = false) {
  const key = card + (masked ? 'm' : '');
  if (faceCache.has(key)) return faceCache.get(key);
  const cv = mkCanvas(), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  const s = cardSuit(card), r = cardRank(card), red = s === 1 || s === 2;
  const col = red ? '#c8102e' : '#141414';
  g.fillStyle = '#fbf8ef'; roundRect(g, 2, 2, W - 4, H - 4, 18); g.fill();
  g.strokeStyle = '#bbb'; g.lineWidth = 2; g.stroke();
  g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle';
  const corner = (rot) => {
    g.save(); if (rot) { g.translate(W, H); g.rotate(Math.PI); }
    g.font = 'bold 46px Georgia, serif'; g.fillText(RANKS[r], 30, 34);
    g.font = '36px serif'; g.fillText(SUITS[s], 30, 74);
    g.restore();
  };
  if (!masked) { corner(false); corner(true); }
  if (r <= 9) {
    const n = r + 1;
    const big = n === 1;
    g.font = big ? '150px serif' : '58px serif';
    for (const [px, py] of PIPS[n]) {
      g.save(); g.translate(px * W, 0.06 * H + py * H * 0.88);
      if (py > 0.55 && !big) g.rotate(Math.PI);
      g.fillText(SUITS[s], 0, 0); g.restore();
    }
  } else {
    g.strokeStyle = col; g.lineWidth = 4; g.strokeRect(58, 64, W - 116, H - 128);
    g.fillStyle = red ? '#fde3e3' : '#e6e9f5'; g.fillRect(60, 66, W - 120, H - 132);
    g.fillStyle = col; g.font = 'bold 120px Georgia, serif'; g.fillText(RANKS[r], W / 2, H / 2 - 10);
    g.font = '50px serif'; g.fillText(SUITS[s], W / 2, H / 2 + 80);
  }
  const t = toTex(cv); faceCache.set(key, t); return t;
}

let backTex = null;
export function backTexture() {
  if (backTex) return backTex;
  const cv = mkCanvas(), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.fillStyle = '#fbf8ef'; roundRect(g, 2, 2, W - 4, H - 4, 18); g.fill();
  g.fillStyle = '#7a0f1c'; roundRect(g, 14, 14, W - 28, H - 28, 10); g.fill();
  g.save(); roundRect(g, 14, 14, W - 28, H - 28, 10); g.clip();
  g.strokeStyle = 'rgba(255,215,140,0.35)'; g.lineWidth = 2;
  for (let i = -H; i < W + H; i += 18) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i + H, H); g.stroke();
    g.beginPath(); g.moveTo(i, H); g.lineTo(i + H, 0); g.stroke();
  }
  g.restore();
  g.fillStyle = '#7a0f1c'; g.beginPath(); g.ellipse(W / 2, H / 2, 64, 44, 0, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#e8c070'; g.lineWidth = 4; g.stroke();
  g.fillStyle = '#e8c070'; g.font = 'bold 48px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('NQ', W / 2, H / 2 + 2);
  backTex = toTex(cv); return backTex;
}

const VS = /* glsl */`
uniform vec2 uDir; uniform float uFold; uniform float uR;
varying vec2 vUv; varying float vShade;
void main(){
  vUv = uv;
  vec3 p = position; vec2 q = p.xz;
  float s = dot(q, uDir); float u = s - uFold; float y = 0.0; float shade = 1.0;
  if (u > 0.0) {
    float th = u / uR; float along;
    if (th < 3.14159265) { along = uFold + uR * sin(th); y = uR * (1.0 - cos(th)); shade = 0.72 + 0.28 * abs(cos(th)); }
    else { along = uFold - (u - 3.14159265 * uR); y = 2.0 * uR + 0.0004; }
    q += uDir * (along - s);
  }
  vShade = shade;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(q.x, p.y + y, q.y, 1.0);
}`;
const FS = /* glsl */`
uniform sampler2D mapBack; uniform sampler2D mapFace; uniform float uLight;
varying vec2 vUv; varying float vShade;
void main(){
  vec4 c = gl_FrontFacing ? texture2D(mapBack, vUv) : texture2D(mapFace, vec2(1.0 - vUv.x, vUv.y));
  if (c.a < 0.5) discard;
  gl_FragColor = vec4(c.rgb * vShade * uLight, 1.0);
}`;

let sharedGeo = null;
export class PeelCard {
  constructor(card = 0) {
    if (!sharedGeo) { sharedGeo = new THREE.PlaneGeometry(CARD_W, CARD_H, 40, 56); sharedGeo.rotateX(-Math.PI / 2); }
    this.uniforms = {
      uDir: { value: new THREE.Vector2(1, 0) }, uFold: { value: 10 }, uR: { value: CARD_W * 0.07 },
      mapBack: { value: backTexture() }, mapFace: { value: faceTexture(card) }, uLight: { value: 1 },
    };
    this.mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(sharedGeo, this.mat);
    this.mesh.userData.card = this;
    this.card = card;
    this.amount = 0; this.target = 0;       // 絞り量 0..1
    this.dir = new THREE.Vector2(1, 0);
    this.faceUp = false; this.flipT = 0; this.flipping = false;
    this.baseRot = 0; this.quarter = 0; this.rotTarget = 0;
  }
  // 卓上で90度ずつ回転（絞りの向きを変える）
  setBaseRot(r) { this.baseRot = r; this.rotTarget = r + this.quarter * Math.PI / 2; this.mesh.rotation.y = this.rotTarget; }
  setRot(q) {
    if (q === this.quarter) return;
    this.quarter = q; this.rotTarget = this.baseRot + q * Math.PI / 2;
    this.target = 0; this._pending = null;
  }
  setCard(c, masked = false) { this.card = c; this.uniforms.mapFace.value = faceTexture(c, masked); }
  extent(d = this.dir) { return Math.abs(d.x) * CARD_W / 2 + Math.abs(d.y) * CARD_H / 2; }
  setPeel(dx, dz, a) {
    const d = new THREE.Vector2(dx, dz);
    if (d.lengthSq() < 1e-6) d.set(1, 0);
    d.normalize();
    if (d.distanceTo(this.dir) > 0.01 && this.amount > 0.02) {
      // 向きが変わったら一旦伏せる（置き直し）
      this.target = 0; this._pending = { d, a };
      return;
    }
    this.dir.copy(d); this.target = a;
  }
  flip() {
    if (this.faceUp || this.flipping) return;
    this.flipping = true; this.flipT = 0;
  }
  setFaceUpImmediate(v) {
    this.faceUp = v; this.flipping = false; this.amount = this.target = 0;
    this.mesh.rotation.z = v ? Math.PI : 0; this.mesh.position.y = this.baseY ?? this.mesh.position.y;
  }
  update(dt) {
    if (this.baseY === undefined) this.baseY = this.mesh.position.y;
    const dr = this.rotTarget - this.mesh.rotation.y;
    if (Math.abs(dr) > 0.002) {
      this.mesh.rotation.y += dr * (1 - Math.exp(-dt * 12));
      this.mesh.position.y = this.baseY + Math.min(0.02, Math.abs(dr) * 0.02);
      this.target = 0;
    } else if (!this.flipping && Math.abs(dr) > 0) { this.mesh.rotation.y = this.rotTarget; this.mesh.position.y = this.baseY; }
    const k = 1 - Math.exp(-dt * 14);
    this.amount += (this.target - this.amount) * k;
    if (this._pending && this.amount < 0.02) { this.dir.copy(this._pending.d); this.target = this._pending.a; this._pending = null; }
    if (this.flipping) {
      this.flipT = Math.min(1, this.flipT + dt * 2.6);
      const e = this.flipT < 0.5 ? 2 * this.flipT * this.flipT : 1 - Math.pow(-2 * this.flipT + 2, 2) / 2;
      this.mesh.rotation.z = Math.PI * e;
      this.mesh.position.y = this.baseY + Math.sin(Math.PI * this.flipT) * 0.08;
      this.amount *= 0.8; this.target = 0;
      if (this.flipT >= 1) { this.flipping = false; this.faceUp = true; this.mesh.position.y = this.baseY; }
    }
    const e = this.extent();
    this.uniforms.uDir.value.copy(this.dir);
    this.uniforms.uFold.value = this.amount < 0.001 ? 10 : e - this.amount * 2 * e;
  }
  // ローカル座標(x,z)の掴み位置から、めくる方向を決める（辺 or 角）
  static dirFromGrab(x, z) {
    const nx = x / (CARD_W / 2), nz = z / (CARD_H / 2);
    if (Math.abs(nx) > 0.55 && Math.abs(nz) > 0.6) return new THREE.Vector2(Math.sign(x) * CARD_W, Math.sign(z) * CARD_H).normalize();
    return Math.abs(nx) > Math.abs(nz) ? new THREE.Vector2(Math.sign(x) || 1, 0) : new THREE.Vector2(0, Math.sign(z) || 1);
  }
}
