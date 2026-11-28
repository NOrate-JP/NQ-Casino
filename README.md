# NQ CASINO

3Dローポリ空間で遊ぶオンラインカジノ（Firebase匿名ログイン + Realtime Database + GitHub Pages）。

## ゲーム
- **バカラ**（プント・バンコ / 8デッキ）… PLAYER 1:1 / BANKER 0.95:1 / TIE 8:1（TIE時はP/B返金）。
  P1枚目→B1枚目を配ってディーラーがオープン → P2枚目を配って絞る → B2枚目を配って絞る → 3枚目も同様。
  各サイドの最高額ベッターがカードを「絞る」（絞り中はカード隅のインデックスを隠す）。他の全員も同じカードのアップ＆絞り具合をリアルタイムで見る。
  ベットのない側はディーラーが即オープン。3枚目は通常の第三カードルール。
- **チンチロ** … 子（賭け額の多い順）→最後に親の順に、各自最大3投。全員が振り終わってから、親と各子で役の強い方が勝ち。
  ピンゾロ×5 / ゾロ目×3 / シゴロ×2 / 通常の目×1 / ヒフミは2倍払い / ションベン・目なし(3投)は1倍払い。同じ強さはワカレ。
  物理演算で振り、軌跡を全員で再生。

- **ルーレット**（ヨーロピアン / シングルゼロ）… ストレート35倍・スプリット17倍・ストリート11倍・コーナー8倍・ライン5倍・
  ダズン/カラム2倍・赤黒/奇偶/ハイロー1倍。マスの境目・角をクリックでスプリット/コーナー等。結果はホストが決め、
  ボールの軌道はサーバー時刻から全員同じ動きで再生。

## セットアップ
1. `js/firebase-config.js` を置く（`firebase-config.example.js` 参照。他ゲームのものを流用可）
2. Firebase コンソールで Authentication → 匿名 を有効化、Realtime Database を作成
3. `database.rules.json` の内容を Realtime Database のルールに追加（`nqcasino/` 配下のみ使用）
4. GitHub に push → Pages を有効化

## ファイル
- `js/main.js` 部屋・プレイヤー・カメラ / `js/net.js` Firebase
- `js/scene.js` 3D空間・テーブル・アバター / `js/cards.js` トランプ＋絞りシェーダー
- `js/baccarat.js` バカラ / `js/chinchiro.js` チンチロ / `js/roulette.js` ルーレット / `js/dice-physics.js` 物理（cannon-es）
- `js/audio.js` 効果音（WebAudio合成）
