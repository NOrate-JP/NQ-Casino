// チンチロ用 3D物理演算（cannon-es）
// 振った人のブラウザでシミュレーションし、軌跡(フレーム)を記録→全員で同じ映像を再生する方式
import * as CANNON from 'cannon-es';

// 丼の内側断面 [半径, 高さ]：底は浅く、上に行くほど立ち上がる（飛び出しにくい）
const PROFILE = [[3.4, 0], [5.5, 1.2], [6.5, 2.7], [6.9, 4.4]];
export const BOWL = { bottomR: 3.4, rimR: 6.9, depth: 4.4, tableY: -0.9, profile: PROFILE };
export const DIE_CUT = 0.13; // 角の面取り量（見た目の角丸と合わせる）
export const FPS = 30;
// BoxGeometry のマテリアル順 [+x,-x,+y,-y,+z,-z] に対応する出目（対面の和が7）
export const FACE_VALUES = [1, 6, 2, 5, 3, 4];

// 角を落とした立方体（切頂立方体）の凸多面体
function chamferedDieShape(h = 0.5, c = DIE_CUT) {
  const verts = [], idx = new Map();
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) for (let a = 0; a < 3; a++) {
    const v = [sx * h, sy * h, sz * h];
    v[a] = [sx, sy, sz][a] * (h - c);
    idx.set(`${sx}${sy}${sz}${a}`, verts.length);
    verts.push(v);
  }
  const faces = [];
  const sortFace = (ids, n) => {
    const cen = [0, 1, 2].map((k) => ids.reduce((s, i) => s + verts[i][k], 0) / ids.length);
    // 面内の基底
    const ref = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = [n[1] * ref[2] - n[2] * ref[1], n[2] * ref[0] - n[0] * ref[2], n[0] * ref[1] - n[1] * ref[0]];
    const w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const ang = (i) => { const d = verts[i].map((x, k) => x - cen[k]); return Math.atan2(d[0] * w[0] + d[1] * w[1] + d[2] * w[2], d[0] * u[0] + d[1] * u[1] + d[2] * u[2]); };
    return ids.sort((a, b) => ang(a) - ang(b));
  };
  // 6つの八角形
  for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
    const ids = [];
    verts.forEach((v, i) => { if (Math.abs(v[a] - s * h) < 1e-9) ids.push(i); });
    const n = [0, 0, 0]; n[a] = s;
    faces.push(sortFace(ids, n));
  }
  // 8つの三角形
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const ids = [0, 1, 2].map((a) => idx.get(`${sx}${sy}${sz}${a}`));
    const l = Math.sqrt(3);
    faces.push(sortFace(ids, [sx / l, sy / l, sz / l]));
  }
  return new CANNON.ConvexPolyhedron({ vertices: verts.map((v) => new CANNON.Vec3(...v)), faces });
}
let dieShape = null;

function buildWorld() {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -55, 0) });
  world.allowSleep = true;
  world.solver.iterations = 25;

  const mBowl = new CANNON.Material('bowl');
  const mDie = new CANNON.Material('die');
  const mTable = new CANNON.Material('table');
  world.addContactMaterial(new CANNON.ContactMaterial(mBowl, mDie, { friction: 0.09, restitution: 0.3 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDie, mDie, { friction: 0.08, restitution: 0.3 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mTable, mDie, { friction: 0.5, restitution: 0.2 }));

  const table = new CANNON.Body({ mass: 0, material: mTable });
  table.addShape(new CANNON.Plane());
  table.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  table.position.y = BOWL.tableY;
  world.addBody(table);

  const bowl = new CANNON.Body({ mass: 0, material: mBowl });
  // 底は平らな箱（円柱より接触が安定する）
  bowl.addShape(new CANNON.Box(new CANNON.Vec3(BOWL.bottomR + 0.5, 0.5, BOWL.bottomR + 0.5)), new CANNON.Vec3(0, -0.5, 0));
  const N = 40, th = 0.6;
  const P = BOWL.profile;
  for (let k = 0; k < P.length - 1; k++) {
    const [r1, y1] = P[k], [r2, y2] = P[k + 1];
    const dr = r2 - r1, dh = y2 - y1;
    const L = Math.hypot(dr, dh), tilt = Math.atan2(dr, dh);
    const rMid = (r1 + r2) / 2, yMid = (y1 + y2) / 2;
    const w = (2 * Math.PI * r2 / N) * 1.25;
    const qz = new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 0, 1), -tilt);
    for (let i = 0; i < N; i++) {
      const phi = (i / N) * Math.PI * 2;
      const qy = new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 1, 0), phi);
      const q = qy.mult(qz);
      const lx = rMid + Math.cos(tilt) * th / 2, ly = yMid - Math.sin(tilt) * th / 2;
      const pos = new CANNON.Vec3(lx * Math.cos(phi), ly, -lx * Math.sin(phi));
      bowl.addShape(new CANNON.Box(new CANNON.Vec3(th / 2, L / 2 + 0.2, w / 2)), pos, q);
    }
  }
  world.addBody(bowl);

  const dice = [];
  for (let i = 0; i < 3; i++) {
    dieShape = dieShape || chamferedDieShape();
    const d = new CANNON.Body({ mass: 1, material: mDie, shape: dieShape });
    d.linearDamping = 0.03; d.angularDamping = 0.03;
    d.sleepSpeedLimit = 0.25; d.sleepTimeLimit = 0.4;
    world.addBody(d);
    dice.push(d);
  }
  return { world, dice, bowl, table };
}

export function topFace(q) {
  // q: {x,y,z,w}  各ローカル軸のワールドY成分を見る
  const { x, y, z, w } = q;
  const ax = [
    2 * (x * y + w * z),       // +x のY成分
    1 - 2 * (x * x + z * z),   // +y
    2 * (y * z - w * x),       // +z
  ];
  const cands = [ax[0], -ax[0], ax[1], -ax[1], ax[2], -ax[2]];
  let best = 0;
  for (let i = 1; i < 6; i++) if (cands[i] > cands[best]) best = i;
  return { value: FACE_VALUES[best], flat: cands[best] };
}

/**
 * power: 0..1  強いほど跳ねる（ションベンの危険）
 * fromAngle: 投げ入れる方向（ラジアン、テーブル上の席の方向）
 */
export function simulateThrow(power = 0.5, fromAngle = Math.random() * Math.PI * 2) {
  const { world, dice, bowl, table } = buildWorld();
  const sx = Math.cos(fromAngle), sz = Math.sin(fromAngle);
  dice.forEach((d, i) => {
    const side = (i - 1) * 1.35;
    d.position.set(sx * 4.4 - sz * side + (Math.random() - 0.5) * 0.3, 5.4 + i * 0.35, sz * 4.4 + sx * side + (Math.random() - 0.5) * 0.3);
    d.quaternion.setFromEuler(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
    const spd = 6 + power * 19 + Math.random() * 2;
    const spread = (Math.random() - 0.5) * 0.7;
    const dx = -sx * Math.cos(spread) + sz * Math.sin(spread);
    const dz = -sz * Math.cos(spread) - sx * Math.sin(spread);
    d.velocity.set(dx * spd, -3 - Math.random() * 2 + power * power * 9, dz * spd);
    // 進行方向に転がる回転 + ランダム回転（しっかり転がるように）
    const roll = spd * 1.6;
    d.angularVelocity.set(dz * roll + (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 10, -dx * roll + (Math.random() - 0.5) * 14);
  });

  const events = [];
  let t = 0;
  const lastHit = [0, 0, 0];
  dice.forEach((d, i) => {
    d.addEventListener('collide', (e) => {
      const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (v < 1.5 || t - lastHit[i] < 0.04 || events.length > 80) return;
      lastHit[i] = t;
      const k = e.body === bowl ? 'b' : e.body === table ? 't' : 'd';
      events.push([Math.round(t * 1000), k, Math.min(1, v / 20).toFixed(2) * 1]);
    });
  });

  const frames = [];
  const SUB = 8, dt = 1 / (FPS * SUB);
  let stillFrames = 0, f = 0;
  const maxFrames = FPS * 7;
  // エネルギー監視：他のサイコロに当たっていないのに急に跳ねる（接触の不具合）を抑える
  const G = 55;
  const energy = (d) => 0.5 * d.velocity.lengthSquared() + d.angularVelocity.lengthSquared() / 12 + G * d.position.y;
  const prevE = dice.map(energy);
  const clampEnergy = () => {
    const touching = new Set();
    for (const c of world.contacts) {
      const a = dice.indexOf(c.bi), b = dice.indexOf(c.bj);
      if (a >= 0 && b >= 0) { touching.add(a); touching.add(b); }
    }
    dice.forEach((d, i) => {
      const e = energy(d);
      if (!touching.has(i) && e > prevE[i] + 0.3) {
        const ke = e - G * d.position.y, allow = Math.max(0, prevE[i] - G * d.position.y);
        const k = ke > 1e-6 ? Math.sqrt(allow / ke) : 0;
        d.velocity.scale(k, d.velocity); d.angularVelocity.scale(k, d.angularVelocity);
        prevE[i] = energy(d);
      } else prevE[i] = Math.max(e, touching.has(i) ? e : 0) || e;
    });
  };
  for (f = 0; f < maxFrames; f++) {
    for (let s = 0; s < SUB; s++) { world.step(dt); t += dt; clampEnergy(); }
    for (const d of dice) {
      frames.push(
        Math.round(d.position.x * 1000), Math.round(d.position.y * 1000), Math.round(d.position.z * 1000),
        Math.round(d.quaternion.x * 1000), Math.round(d.quaternion.y * 1000), Math.round(d.quaternion.z * 1000), Math.round(d.quaternion.w * 1000)
      );
    }
    const slow = dice.every(d => d.sleepState === CANNON.Body.SLEEPING || (d.velocity.length() < 0.15 && d.angularVelocity.length() < 0.3));
    stillFrames = slow ? stillFrames + 1 : 0;
    if (stillFrames > FPS * 0.4) break;
  }

  const faces = [], outs = [];
  dice.forEach((d) => {
    const r = Math.hypot(d.position.x, d.position.z);
    const out = r > BOWL.rimR - 0.25 || d.position.y < 0.1;
    outs.push(out);
    faces.push(topFace(d.quaternion).value);
  });
  return {
    frames: frames.join(','),
    n: Math.min(f + 1, maxFrames),
    events,
    faces,
    out: outs.some(Boolean),
    outs,
  };
}

export function decodeFrames(str) {
  return Int32Array.from(str.split(','), Number);
}
