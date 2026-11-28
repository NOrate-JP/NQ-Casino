// 効果音（WebAudioで合成。後から音源ファイルに差し替えやすいよう関数単位）
let ctx = null, master = null;
export function initAudio() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain(); master.gain.value = 0.5; master.connect(ctx.destination);
}
function env(node, t, a, d, peak = 1) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  node.connect(g); g.connect(master);
  return g;
}
function noiseBuf() {
  const b = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
let _noise = null;

export function sfxDice(kind, strength = 0.5) {
  if (!ctx) return;
  const t = ctx.currentTime;
  const s = Math.max(0.05, Math.min(1, strength));
  if (kind === 'b') { // 丼に当たる「チン」
    const f = 2600 + Math.random() * 900;
    [1, 2.76, 5.4].forEach((m, i) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f * m / (i ? 1.6 : 1);
      env(o, t, 0.002, 0.35 / (i + 1), 0.35 * s / (i + 1)); o.start(t); o.stop(t + 0.5);
    });
  } else if (kind === 'd') { // サイコロ同士「カチッ」
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 1700 + Math.random() * 500;
    env(o, t, 0.001, 0.05, 0.3 * s); o.start(t); o.stop(t + 0.1);
  } else { // テーブル「コトッ」
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(260, t); o.frequency.exponentialRampToValueAtTime(90, t + 0.1);
    env(o, t, 0.002, 0.12, 0.5 * s); o.start(t); o.stop(t + 0.2);
  }
}
export function sfxFlip() {
  if (!ctx) return;
  _noise = _noise || noiseBuf();
  const t = ctx.currentTime;
  const src = ctx.createBufferSource(); src.buffer = _noise;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3000; bp.Q.value = 0.7;
  src.connect(bp); env(bp, t, 0.005, 0.12, 0.4); src.start(t); src.stop(t + 0.2);
}
export function sfxChip() {
  if (!ctx) return;
  const t = ctx.currentTime;
  [0, 0.035].forEach((dt) => {
    const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = 3200 + Math.random() * 600;
    env(o, t + dt, 0.001, 0.03, 0.08); o.start(t + dt); o.stop(t + dt + 0.06);
  });
}
export function sfxTick() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 900;
  env(o, t, 0.001, 0.04, 0.12); o.start(t); o.stop(t + 0.06);
}
export function sfxWin(big = false) {
  if (!ctx) return;
  const t = ctx.currentTime;
  const notes = big ? [523, 659, 784, 1047, 1319] : [659, 784, 1047];
  notes.forEach((f, i) => {
    const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f;
    env(o, t + i * 0.09, 0.005, 0.25, 0.12); o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.35);
  });
}
export function sfxLose() {
  if (!ctx) return;
  const t = ctx.currentTime;
  [392, 330, 262].forEach((f, i) => {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
    env(o, t + i * 0.13, 0.005, 0.25, 0.08); o.start(t + i * 0.13); o.stop(t + i * 0.13 + 0.35);
  });
}
export function sfxHeart() { // 絞り中のドキドキ
  if (!ctx) return;
  const t = ctx.currentTime;
  [0, 0.16].forEach((dt, i) => {
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(70, t + dt); o.frequency.exponentialRampToValueAtTime(40, t + dt + 0.12);
    env(o, t + dt, 0.005, 0.14, i ? 0.35 : 0.5); o.start(t + dt); o.stop(t + dt + 0.2);
  });
}
