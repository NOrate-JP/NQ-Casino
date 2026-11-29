// CPUプレイヤー（ホストのブラウザが代わりに操作する）
const FIRST = ['ミスター', 'マダム', 'ドクター', 'キャプテン', 'ラッキー', 'ビッグ', 'リトル', 'クール', 'ワイルド', 'ゴールデン', 'ミッドナイト', 'シルバー'];
const LAST = ['レオ', 'ローズ', 'ジャック', 'リリー', 'マックス', 'ケイト', 'サム', 'ミア', 'ボブ', 'ノア', 'ルナ', 'ジョー', 'エマ', 'ハンク', 'ヴィク', 'ゼン'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

export function cpuName(used) {
  for (let i = 0; i < 50; i++) {
    const n = `${pick(FIRST)}・${pick(LAST)}`;
    if (!used.has(n)) return n;
  }
  return `${pick(FIRST)}・${pick(LAST)}${Math.floor(Math.random() * 90 + 10)}`;
}
export const rand = (a, b) => a + Math.random() * (b - a);
export function cpuBetAmount(chips) {
  const opts = [50, 100, 100, 200, 300, 500, 500, 1000, 2000, 5000].filter((v) => v <= Math.max(50, chips / 5));
  return opts.length ? pick(opts) : 0;
}
export { pick };

/**
 * テーブルごとのCPU行動スケジューラ
 * plan(round) で各CPUの「行動予定時刻」を決め、due(uid) で実行時刻を過ぎたか判定する
 */
export class CpuPlanner {
  constructor() { this.round = null; this.at = {}; this.done = {}; }
  reset(round) { if (this.round !== round) { this.round = round; this.at = {}; this.done = {}; } }
  due(uid, minS, maxS) {
    if (this.done[uid]) return false;
    const t = performance.now();
    if (!this.at[uid]) this.at[uid] = t + rand(minS, maxS) * 1000;
    return t >= this.at[uid];
  }
  finish(uid) { this.done[uid] = true; }
}
