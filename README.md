# 夜空日和

空にかざして星を見る、個人用の星空ウェブアプリ。

## 公開方法（GitHub Pages）
1. このフォルダのファイルをすべてリポジトリ直下に置く
2. Settings → Pages → Branch を `main` / `(root)` にして保存
3. 表示された https の URL をスマホで開く（センサー・カメラは https が必要）

## ファイル
| ファイル | 役割 |
|---|---|
| index.html / style.css | 画面と見た目 |
| app.js | 操作・センサー・状態管理 |
| sky.js | 星空の描画 |
| conditions.js | 夜空日和スコア・月・天気 |
| data.js | 星座などの辞書 |
| stars.js | 星表（d3-celestial、BSD-3-Clause） |
| favicon-*.png / icon-*.png / apple-touch-icon.png / manifest.webmanifest | ファビコンとホーム画面のアイコン（元画像 favicon_yozorabiyori.png から作成） |
| milkyway.js | 天の川の濃さ地図（d3-celestial を2°格子に縮小、約14KB） |
| astronomy.browser.min.js | Astronomy Engine 2.1.19（MIT） |

## 夜空日和スコア
18時〜翌5時を1時間ごとに「暗さ × 雲 × 雨 × 月明かり」で採点し、いちばん良い2時間の平均を表示。街明かりは含まない。天気は Open-Meteo（CC BY 4.0、非商用の無料枠）。

## 星の位置のずれ調整
かざすモードの「ずれ調整」（または設定）から調整できる。「いまの位置を記憶」で透かしを出し、スマホを動かして本物と重ねて「ここで固定」。左右・上下・傾き・広さのバーは「細かい調整」に折りたたんである。値は端末に保存される。カメラ使用時の画角の初期値は68°、通常は78°。

## まだ入っていないもの
観測記録・お気に入り（GAS連携）
