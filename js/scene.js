// 3Dローポリ空間（カジノフロア・テーブル・アバター・カメラ）
import * as THREE from 'three';

export const TABLE_Y = 0.8;           // テーブル天板の高さ
export const BAC_POS = new THREE.Vector3(-3.2, 0, 0);
export const CHIN_POS = new THREE.Vector3(3.2, 0, 0);
export const ROU_POS = new THREE.Vector3(0, 0, -3.8);
export const BAC_SEATS = 7, CHIN_SEATS = 6, ROU_SEATS = 6;

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.BasicShadowMap;
    this.pixelScale = 0.55;           // 低解像度レンダリング（ドット感）
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0c0610);
    this.scene.fog = new THREE.Fog(0x0c0610, 9, 22);
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.01, 60);
    this.camPos = new THREE.Vector3(0, 4, 8); this.camLook = new THREE.Vector3(0, 0.8, 0);
    this.camFrom = null; this.camTo = null; this.camT = 1; this.camDur = 1;
    this.orbit = true; this.orbitT = 0;
    this.updaters = new Set();
    this.clock = new THREE.Clock();
    this.lookOffset = new THREE.Vector2(0, 0);
    this.buildRoom();
    this.bac = this.buildBaccaratTable();
    this.chin = this.buildChinchiroTable();
    this.rou = this.buildRouletteTable();
    // 歩行用：障害物と各テーブルの近接判定
    this.obstacles = [
      { x: BAC_POS.x, z: BAC_POS.z - 0.2, r: 2.35 },
      { x: CHIN_POS.x, z: CHIN_POS.z, r: 2.0 },
      { box: [ROU_POS.x - 1.6, ROU_POS.z - 1.3, ROU_POS.x + 2.1, ROU_POS.z + 1.4] },
    ];
    this.spots = {
      bac: { x: BAC_POS.x, z: BAC_POS.z, r: 3.4, stand: [BAC_POS.x, BAC_POS.z + 2.9], name: 'バカラ' },
      chin: { x: CHIN_POS.x, z: CHIN_POS.z, r: 3.1, stand: [CHIN_POS.x, CHIN_POS.z + 2.6], name: 'チンチロ' },
      rou: { x: ROU_POS.x + 0.2, z: ROU_POS.z, r: 3.3, stand: [ROU_POS.x, ROU_POS.z + 2.4], name: 'ルーレット' },
    };
    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(Math.floor(w * this.pixelScale), Math.floor(h * this.pixelScale), false);
    this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // ---------- カメラ ----------
  moveCamera(pos, look, dur = 1.2) {
    this.orbit = false; this.follow = null;
    this.camFrom = { p: this.camPos.clone(), l: this.camLook.clone() };
    this.camTo = { p: pos.clone(), l: look.clone() };
    this.camT = 0; this.camDur = dur;
  }
  startOrbit() { this.orbit = true; this.follow = null; }
  setFollow(fn) { this.orbit = false; this.follow = fn; }

  frame() {
    const dt = Math.min(0.05, this.clock.getDelta());
    for (const fn of this.updaters) fn(dt);
    if (this.follow) {
      // 追従カメラ（歩行・ボール追尾など）
      const f = this.follow(dt);
      if (f.snap) { this.camPos.copy(f.pos); this.camLook.copy(f.look); }
      else { const k = 1 - Math.exp(-dt * (f.speed || 4)); this.camPos.lerp(f.pos, k); this.camLook.lerp(f.look, k); }
    } else if (this.orbit) {
      this.orbitT += dt * 0.08;
      this.camPos.set(Math.cos(this.orbitT) * 7.5, 3.4, Math.sin(this.orbitT) * 7.5);
      this.camLook.set(0, 0.9, 0);
    } else if (this.camT < 1) {
      this.camT = Math.min(1, this.camT + dt / this.camDur);
      const t = this.camT, e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camPos.lerpVectors(this.camFrom.p, this.camTo.p, e);
      this.camLook.lerpVectors(this.camFrom.l, this.camTo.l, e);
    }
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
    // 首振り（マウス位置で少しだけ視線をずらす）
    if (!this.follow) {
      this.camera.rotateY(-this.lookOffset.x * 0.12);
      this.camera.rotateX(-this.lookOffset.y * 0.08);
    }
    this.renderer.render(this.scene, this.camera);
  }

  // ---------- 部屋 ----------
  buildRoom() {
    const s = this.scene;
    s.add(new THREE.HemisphereLight(0x8070a0, 0x201010, 0.55));
    s.add(new THREE.AmbientLight(0x403030, 0.5));
    const mkSpot = (x, z, col = 0xffe0b0, inten = 40) => {
      const l = new THREE.SpotLight(col, inten, 9, Math.PI / 5, 0.5, 1.6);
      l.position.set(x, 4.2, z); l.target.position.set(x, 0, z);
      l.castShadow = true; l.shadow.mapSize.set(1024, 1024); l.shadow.bias = -0.0015; l.shadow.normalBias = 0.01;
      s.add(l, l.target);
      const shade = new THREE.Mesh(new THREE.ConeGeometry(0.45, 0.35, 8, 1, true), new THREE.MeshLambertMaterial({ color: 0x2a1a08, side: THREE.DoubleSide, emissive: 0x302010 }));
      shade.position.set(x, 3.9, z); s.add(shade);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 6, 4), new THREE.MeshBasicMaterial({ color: 0xfff0c0 }));
      bulb.position.set(x, 3.75, z); s.add(bulb);
    };
    mkSpot(BAC_POS.x, BAC_POS.z); mkSpot(CHIN_POS.x, CHIN_POS.z); mkSpot(ROU_POS.x - 0.5, ROU_POS.z); mkSpot(ROU_POS.x + 0.8, ROU_POS.z, 0xffe0b0, 25);
    const pl = new THREE.PointLight(0xff3060, 6, 10); pl.position.set(0, 3, -6); s.add(pl);
    const pl2 = new THREE.PointLight(0x30a0ff, 5, 10); pl2.position.set(0, 3, 6); s.add(pl2);

    // 床（カーペット柄）
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const g = cv.getContext('2d');
    g.fillStyle = '#4a0d1a'; g.fillRect(0, 0, 128, 128);
    g.fillStyle = '#6b1726';
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { g.beginPath(); g.arc(16 + i * 32, 16 + j * 32, 9, 0, 7); g.fill(); }
    g.strokeStyle = '#c99a3c'; g.lineWidth = 2;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { g.beginPath(); g.moveTo(16 + i * 32, 2 + j * 32); g.lineTo(30 + i * 32, 16 + j * 32); g.lineTo(16 + i * 32, 30 + j * 32); g.lineTo(2 + i * 32, 16 + j * 32); g.closePath(); g.stroke(); }
    const ft = new THREE.CanvasTexture(cv); ft.wrapS = ft.wrapT = THREE.RepeatWrapping; ft.repeat.set(12, 12);
    ft.magFilter = THREE.NearestFilter; ft.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.MeshLambertMaterial({ map: ft }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; s.add(floor);

    // 壁
    const wallMat = new THREE.MeshLambertMaterial({ color: 0x1c0f22, flatShading: true });
    const goldMat = new THREE.MeshLambertMaterial({ color: 0xb08a30, emissive: 0x2a1a00, flatShading: true });
    const R = 11;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const wall = new THREE.Mesh(new THREE.BoxGeometry(7.3, 6, 0.3), wallMat);
      wall.position.set(Math.cos(a) * R, 3, Math.sin(a) * R); wall.lookAt(0, 3, 0); s.add(wall);
      const trim = new THREE.Mesh(new THREE.BoxGeometry(7.3, 0.12, 0.35), goldMat);
      trim.position.set(Math.cos(a) * (R - 0.05), 2.6, Math.sin(a) * (R - 0.05)); trim.lookAt(0, 2.6, 0); s.add(trim);
      // スロットマシン風の箱
      for (let k = -1; k <= 1; k++) {
        if (i % 2) continue;
        const slot = this.makeSlot(i * 3 + k);
        const aa = a + k * 0.14;
        slot.position.set(Math.cos(aa) * (R - 0.8), 0, Math.sin(aa) * (R - 0.8)); slot.lookAt(0, 0, 0);
        s.add(slot);
      }
    }
    // ネオンサイン
    const sc = document.createElement('canvas'); sc.width = 512; sc.height = 128;
    const sg = sc.getContext('2d');
    sg.font = 'bold 92px "Arial Black", Impact, sans-serif'; sg.textAlign = 'center'; sg.textBaseline = 'middle';
    sg.shadowColor = '#ff2a6d'; sg.shadowBlur = 24; sg.fillStyle = '#ffd1e0'; sg.fillText('NQ CASINO', 256, 66);
    const st = new THREE.CanvasTexture(sc); st.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(5, 1.25), new THREE.MeshBasicMaterial({ map: st, transparent: true }));
    sign.position.set(0, 4.3, -10.6); s.add(sign);
    this.neon = sign;
    this.updaters.add(() => { sign.material.opacity = 0.85 + Math.sin(performance.now() / 90) * 0.04 + (Math.random() < 0.01 ? -0.5 : 0); });
  }

  makeSlot(seed) {
    const grp = new THREE.Group();
    seed = Math.abs(seed);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.7, 0.7), new THREE.MeshLambertMaterial({ color: [0x6a1020, 0x1a3060, 0x503010][seed % 3], flatShading: true }));
    body.position.y = 0.85; grp.add(body);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.45), new THREE.MeshBasicMaterial({ color: [0x60ffd0, 0xffd060, 0xff60a0][seed % 3] }));
    scr.position.set(0, 1.25, 0.36); grp.add(scr);
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.18, 0.74), new THREE.MeshBasicMaterial({ color: 0xffe080 }));
    top.position.y = 1.78; grp.add(top);
    this.updaters.add(() => { scr.material.color.setHSL(((performance.now() / 3000) + seed * 0.13) % 1, 0.8, 0.6); });
    return grp;
  }

  // ---------- バカラ台 ----------
  buildBaccaratTable() {
    const grp = new THREE.Group(); grp.position.copy(BAC_POS); this.scene.add(grp);
    // 半円テーブル（ディーラーは -z 側の直線部）
    const shape = new THREE.Shape();
    const RR = 1.55, cz = -0.55;
    shape.moveTo(-RR, 0);
    shape.absarc(0, 0, RR, Math.PI, 0, false); // y<0 側の半円 → 回転後 +z（プレイヤー側）
    shape.lineTo(-RR, 0);
    const rail = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: true, bevelSize: 0.1, bevelThickness: 0.05, bevelSegments: 2, curveSegments: 20 }), new THREE.MeshLambertMaterial({ color: 0x3a1c0c, flatShading: true }));
    rail.rotation.x = -Math.PI / 2; rail.position.set(0, TABLE_Y - 0.13, cz); rail.castShadow = true; grp.add(rail);
    // フェルト（高解像度テクスチャ）
    const ft = this.baccaratFelt();
    const felt = new THREE.Mesh(new THREE.ShapeGeometry(shape, 32), new THREE.MeshLambertMaterial({ map: ft }));
    felt.rotation.x = -Math.PI / 2; felt.position.set(0, TABLE_Y + 0.031, cz); felt.receiveShadow = true;
    // ShapeGeometryのUVを形状のバウンディングに合わせる
    const uv = felt.geometry.attributes.uv, pos = felt.geometry.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (pos.getX(i) + RR) / (2 * RR), 1 + pos.getY(i) / RR);
    grp.add(felt);
    // 脚
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, TABLE_Y, 8), new THREE.MeshLambertMaterial({ color: 0x241008, flatShading: true }));
    leg.position.set(0, TABLE_Y / 2, 0.1); grp.add(leg);
    // シュー
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.12, 0.4), new THREE.MeshLambertMaterial({ color: 0x101010, flatShading: true }));
    shoe.position.set(1.08, TABLE_Y + 0.1, cz + 0.16); shoe.rotation.y = -0.5; grp.add(shoe);
    // ディーラー
    const dealer = this.makeAvatar(0x202020, 'DEALER', { bowtie: true, standing: true });
    dealer.position.set(0, 0, cz - 0.45); grp.add(dealer);
    // 席位置（円弧）
    const seats = [];
    for (let i = 0; i < BAC_SEATS; i++) {
      const a = Math.PI * (0.12 + 0.76 * (i / (BAC_SEATS - 1)));  // 右→左
      const ang = Math.PI - a;
      const x = Math.cos(ang) * (RR + 0.45), z = cz + Math.sin(ang) * (RR + 0.45);
      seats.push({ x, z, ang, betAng: ang });
      const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 0.55, 8), new THREE.MeshLambertMaterial({ color: 0x701828, flatShading: true }));
      stool.position.set(x, 0.28, z); grp.add(stool);
    }
    // 中央の席から順に埋まるよう並べ替え
    const ordered = [3, 2, 4, 1, 5, 0, 6].map((i) => seats[i]);
    return { grp, seats: ordered, cz, RR, shoePos: new THREE.Vector3(1.0, TABLE_Y + 0.12, cz + 0.2) };
  }

  baccaratFelt() {
    const W = 2048, H = 1024;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    // canvas上端 = ディーラー側(直線部)、下端 = プレイヤー側
    const grd = g.createRadialGradient(W / 2, 0, 100, W / 2, 0, W * 0.6);
    grd.addColorStop(0, '#16704a'); grd.addColorStop(1, '#0b4a30');
    g.fillStyle = grd; g.fillRect(0, 0, W, H);
    const cx = W / 2, cy = 0;
    const m = 1024 / 1.55; // px per meter
    const ring = (r1, r2, fill, label, col) => {
      g.beginPath(); g.arc(cx, cy, r2, 0, Math.PI); g.arc(cx, cy, r1, Math.PI, 0, true); g.closePath();
      g.fillStyle = fill; g.fill(); g.strokeStyle = '#e8d38a'; g.lineWidth = 5; g.stroke();
      g.save(); g.fillStyle = col; g.font = 'bold 54px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const rr = (r1 + r2) / 2, chars = label.split(''), step = 44 / rr;
      const span = step * chars.length;
      chars.forEach((ch, i) => {
        const a = Math.PI / 2 + span / 2 - (i + 0.5) * step;
        g.save(); g.translate(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); g.rotate(a - Math.PI / 2); g.fillText(ch, 0, 0); g.restore();
      });
      g.restore();
    };
    ring(1.3 * m, 1.51 * m, 'rgba(20,60,160,0.35)', 'PLAYER  1:1', '#cfe0ff');
    ring(1.09 * m, 1.28 * m, 'rgba(170,20,30,0.35)', 'BANKER  0.95:1', '#ffd6d6');
    ring(0.9 * m, 1.07 * m, 'rgba(30,140,60,0.35)', 'TIE  8:1', '#d6ffd8');
    const box = (x, y, w, h, col, t) => {
      g.strokeStyle = col; g.lineWidth = 4; g.setLineDash([12, 8]); g.strokeRect(x - w / 2, y - h / 2, w, h); g.setLineDash([]);
      g.fillStyle = col; g.font = 'bold 34px Georgia'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, x, y - h / 2 - 22);
    };
    box(cx - 0.41 * m, 0.32 * m, 0.52 * m, 0.5 * m, '#9fc0ff', 'PLAYER');
    box(cx + 0.41 * m, 0.32 * m, 0.52 * m, 0.5 * m, '#ffa0a0', 'BANKER');
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    return t;
  }

  // ---------- チンチロ台 ----------
  buildChinchiroTable() {
    const grp = new THREE.Group(); grp.position.copy(CHIN_POS); this.scene.add(grp);
    const top = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 0.08, 20), new THREE.MeshLambertMaterial({ color: 0x5a3018, flatShading: true }));
    top.position.y = TABLE_Y; top.receiveShadow = true; top.castShadow = true; grp.add(top);
    // 天板に畳っぽい布
    const cv = document.createElement('canvas'); cv.width = cv.height = 512;
    const g = cv.getContext('2d');
    g.fillStyle = '#7c1a1a'; g.beginPath(); g.arc(256, 256, 256, 0, 7); g.fill();
    g.strokeStyle = '#d8b060'; g.lineWidth = 6; g.beginPath(); g.arc(256, 256, 236, 0, 7); g.stroke();
    g.lineWidth = 2; g.beginPath(); g.arc(256, 256, 120, 0, 7); g.stroke();
    g.fillStyle = '#d8b060'; g.font = 'bold 30px serif'; g.textAlign = 'center';
    ['ピンゾロ ×5', 'ゾロ目 ×3', 'シゴロ ×2', 'ヒフミ −2'].forEach((t, i) => {
      g.save(); g.translate(256, 256); g.rotate(i * Math.PI / 2 + Math.PI / 4); g.fillText(t, 0, -170); g.restore();
    });
    const tt = new THREE.CanvasTexture(cv); tt.colorSpace = THREE.SRGBColorSpace;
    const cloth = new THREE.Mesh(new THREE.CircleGeometry(1.08, 32), new THREE.MeshLambertMaterial({ map: tt }));
    cloth.rotation.x = -Math.PI / 2; cloth.position.y = TABLE_Y + 0.041; cloth.receiveShadow = true; grp.add(cloth);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.4, TABLE_Y, 8), new THREE.MeshLambertMaterial({ color: 0x241008, flatShading: true }));
    leg.position.y = TABLE_Y / 2; grp.add(leg);
    const seats = [];
    for (let i = 0; i < CHIN_SEATS; i++) {
      const ang = Math.PI / 2 + (i - (CHIN_SEATS - 1) / 2) * (Math.PI * 1.55 / CHIN_SEATS) ;
      const x = Math.cos(ang) * 1.55, z = Math.sin(ang) * 1.55;
      seats.push({ x, z, ang });
      const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 0.55, 8), new THREE.MeshLambertMaterial({ color: 0x184070, flatShading: true }));
      stool.position.set(x, 0.28, z); grp.add(stool);
    }
    const ordered = [2, 3, 1, 4, 0, 5].map((i) => seats[i]);
    seats.length = 0; seats.push(...ordered);
    const houseSeat = { x: 0, z: -1.55, ang: -Math.PI / 2 };
    const house = this.makeAvatar(0x4a2a10, '胴元', { standing: false });
    house.position.set(houseSeat.x, 0, houseSeat.z);
    house.rotation.y = Math.atan2(-houseSeat.x, -houseSeat.z);
    grp.add(house);
    return { grp, seats, houseSeat, house };
  }

  // ---------- ルーレット台 ----------
  buildRouletteTable() {
    const grp = new THREE.Group(); grp.position.copy(ROU_POS); this.scene.add(grp);
    const W = 2.6, D = 1.05;
    const wood = new THREE.MeshLambertMaterial({ color: 0x3a1c0c, flatShading: true });
    const rail = new THREE.Mesh(new THREE.BoxGeometry(W + 0.16, 0.1, D + 0.16), wood);
    rail.position.y = TABLE_Y - 0.03; rail.castShadow = true; rail.receiveShadow = true; grp.add(rail);
    const feltMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const felt = new THREE.Mesh(new THREE.PlaneGeometry(W, D), feltMat);
    felt.rotation.x = -Math.PI / 2; felt.position.y = TABLE_Y + 0.021; felt.receiveShadow = true; grp.add(felt);
    [-1, 1].forEach((sx) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.3, TABLE_Y, 0.6), new THREE.MeshLambertMaterial({ color: 0x241008, flatShading: true }));
      leg.position.set(sx * 0.9, TABLE_Y / 2, 0); grp.add(leg);
    });
    // ホイール（回転部は roulette.js で作る）
    const wheelBase = new THREE.Group(); wheelBase.position.set(-0.85, TABLE_Y + 0.021, 0); grp.add(wheelBase);
    // ディーラー
    const dealer = this.makeAvatar(0x202020, 'CROUPIER', { bowtie: true, standing: true });
    dealer.position.set(-0.45, 0, -0.95); grp.add(dealer);
    const seats = [];
    [0, 0.48, -0.48, 0.96, -0.96].forEach((x) => seats.push({ x, z: 1.0, ang: Math.PI / 2 }));
    seats.push({ x: 1.65, z: 0.05, ang: 0 });
    seats.forEach((st) => {
      const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 0.55, 8), new THREE.MeshLambertMaterial({ color: 0x206040, flatShading: true }));
      stool.position.set(st.x, 0.28, st.z); grp.add(stool);
    });
    return { grp, seats, felt, feltMat, wheelBase, W, D };
  }

  // ---------- アバター ----------
  makeAvatar(color, name, opt = {}) {
    const grp = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color, flatShading: true });
    const skin = new THREE.MeshLambertMaterial({ color: 0xe0b090, flatShading: true });
    const baseY = opt.standing ? 0.55 : 0.4;
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.22, 0.6, 6), mat);
    torso.position.y = baseY + 0.55; torso.castShadow = true; grp.add(torso);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.26, 0.24), skin);
    head.position.y = baseY + 1.0; head.castShadow = true; grp.add(head);
    const hair = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.08, 0.26), new THREE.MeshLambertMaterial({ color: 0x1a1010 }));
    hair.position.y = baseY + 1.14; grp.add(hair);
    const eyeM = new THREE.MeshBasicMaterial({ color: 0x101010 });
    [-0.05, 0.05].forEach((x) => { const e = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.01), eyeM); e.position.set(x, baseY + 1.02, 0.122); grp.add(e); });
    if (opt.bowtie) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.03), new THREE.MeshBasicMaterial({ color: 0xaa0000 })); b.position.set(0, baseY + 0.82, 0.19); grp.add(b); }
    [-1, 1].forEach((sx) => {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.42), mat);
      arm.position.set(sx * 0.2, baseY + 0.55, 0.2); arm.rotation.x = 0.35; grp.add(arm);
    });
    const label = makeLabel(name);
    label.position.y = baseY + 1.45; grp.add(label);
    grp.userData = { head, torso, label, baseY };
    return grp;
  }
}

export function makeLabel(text, sub = '') {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 96;
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(0.44, 0.165, 1); sp.renderOrder = 10;
  sp.userData.draw = (t, s) => {
    const g = cv.getContext('2d'); g.clearRect(0, 0, 256, 96);
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.beginPath(); g.roundRect(8, 6, 240, s ? 84 : 52, 12); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t.slice(0, 12), 128, 32);
    if (s) { g.fillStyle = '#ffd860'; g.font = 'bold 26px monospace'; g.fillText(s, 128, 68); }
    tex.needsUpdate = true;
  };
  sp.userData.draw(text, sub);
  return sp;
}

export function colorFromId(id) {
  let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return new THREE.Color().setHSL((h % 360) / 360, 0.55, 0.45).getHex();
}

// チップの3Dスタック
const chipGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.009, 10);
const chipMats = {};
const CHIP_COLORS = { 10000: 0xd4af37, 1000: 0x202020, 500: 0x7a2ea0, 100: 0x1a1a1a, 50: 0x1060c0, 10: 0xc02020, 1: 0xe0e0e0 };
const CHIP_VALUES = [10000, 1000, 500, 100, 50, 10, 1];
export function makeChipStack(amount) {
  const grp = new THREE.Group();
  let rest = Math.floor(amount), y = 0, n = 0;
  for (const v of CHIP_VALUES) {
    while (rest >= v && n < 24) {
      chipMats[v] = chipMats[v] || new THREE.MeshLambertMaterial({ color: v === 100 ? 0x30a050 : CHIP_COLORS[v], flatShading: true });
      const c = new THREE.Mesh(chipGeo, chipMats[v]);
      c.position.set((Math.random() - 0.5) * 0.004, y + 0.004, (Math.random() - 0.5) * 0.004);
      c.castShadow = true; grp.add(c);
      y += 0.0095; rest -= v; n++;
    }
  }
  return grp;
}
