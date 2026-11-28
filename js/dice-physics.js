// チンチロ用 3D物理演算（cannon-es）
// 振った人のブラウザでシミュレーションし、軌跡(フレーム)を記録→全員で同じ映像を再生する方式
import * as CANNON from 'cannon-es';

export const BOWL = { bottomR: 2.6, rimR: 5.4, depth: 3.0, tableY: -0.9 };
export const FPS = 30;
// BoxGeometry のマテリアル順 [+x,-x,+y,-y,+z,-z] に対応する出目（対面の和が7）
export const FACE_VALUES = [1, 6, 2, 5, 3, 4];

function buildWorld() {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -55, 0) });
  world.allowSleep = true;
  world.solver.iterations = 25;

  const mBowl = new CANNON.Material('bowl');
  const mDie = new CANNON.Material('die');
  const mTable = new CANNON.Material('table');
  world.addContactMaterial(new CANNON.ContactMaterial(mBowl, mDie, { friction: 0.06, restitution: 0.45 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDie, mDie, { friction: 0.15, restitution: 0.3 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mTable, mDie, { friction: 0.5, restitution: 0.2 }));

  const table = new CANNON.Body({ mass: 0, material: mTable });
  table.addShape(new CANNON.Plane());
  table.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  table.position.y = BOWL.tableY;
  world.addBody(table);

  const bowl = new CANNON.Body({ mass: 0, material: mBowl });
  bowl.addShape(new CANNON.Cylinder(BOWL.bottomR + 0.4, BOWL.bottomR + 0.4, 0.5, 16), new CANNON.Vec3(0, -0.25, 0));
  const N = 28, dr = BOWL.rimR - BOWL.bottomR, dh = BOWL.depth;
  const L = Math.hypot(dr, dh), tilt = Math.atan2(dr, dh), th = 0.5;
  const rMid = (BOWL.bottomR + BOWL.rimR) / 2, yMid = dh / 2;
  const w = (2 * Math.PI * BOWL.rimR / N) * 1.2;
  const qz = new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 0, 1), -tilt);
  for (let i = 0; i < N; i++) {
    const phi = (i / N) * Math.PI * 2;
    const qy = new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 1, 0), phi);
    const q = qy.mult(qz);
    const lx = rMid + Math.cos(tilt) * th / 2, ly = yMid - Math.sin(tilt) * th / 2;
    const pos = new CANNON.Vec3(lx * Math.cos(phi), ly, -lx * Math.sin(phi));
    bowl.addShape(new CANNON.Box(new CANNON.Vec3(th / 2, L / 2 + 0.25, w / 2)), pos, q);
  }
  world.addBody(bowl);

  const dice = [];
  for (let i = 0; i < 3; i++) {
    const d = new CANNON.Body({ mass: 1, material: mDie, shape: new CANNON.Box(new CANNON.Vec3(0.5, 0.5, 0.5)) });
    d.linearDamping = 0.05; d.angularDamping = 0.08;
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
    d.position.set(sx * 3.2 - sz * side + (Math.random() - 0.5) * 0.3, 4.6 + i * 0.35, sz * 3.2 + sx * side + (Math.random() - 0.5) * 0.3);
    d.quaternion.setFromEuler(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
    const spd = 6 + power * 18 + Math.random() * 2;
    const spread = (Math.random() - 0.5) * 0.7;
    const dx = -sx * Math.cos(spread) + sz * Math.sin(spread);
    const dz = -sz * Math.cos(spread) - sx * Math.sin(spread);
    d.velocity.set(dx * spd, -3 - Math.random() * 2 + power * 2, dz * spd);
    d.angularVelocity.set((Math.random() - 0.5) * 28, (Math.random() - 0.5) * 28, (Math.random() - 0.5) * 28);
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
  for (f = 0; f < maxFrames; f++) {
    for (let s = 0; s < SUB; s++) { world.step(dt); t += dt; }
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
