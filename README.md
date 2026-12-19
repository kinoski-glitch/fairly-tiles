# fairly-tiles

運営(作者自身)すら信用しなくていい、オンライン対戦麻雀です。

牌山は、卓の全員の端末が順番に暗号で混ぜて作ります。対局中は誰も山を見られず、ほかの全員が結託しても、運営でも見えません。局が終わると、誰でも山全体と全員の操作を検証できます。

- 遊ぶ: https://fairly-tiles.kinoski.workers.dev
- しくみの説明(図解): https://fairly-tiles.kinoski.workers.dev/fairness
- 部屋の対局を検証する: https://fairly-tiles.kinoski.workers.dev/verify

「fairly-tiles」は仮の名前です。

## できること

- 友達部屋(招待リンクで集まる)と、ランダム戦(知らない人と自動で卓を組む。パスキーでログイン)
- 四人打ち・三人打ち、東風戦・半荘戦
- 練習卓(CPU 3人と打つ。通信なし)
- 局のあとに、部屋のログだけから全局を検証する(ブラウザでも、コマンドでも)

## しくみ

- 牌山は「メンタルポーカー」という方法で作ります。各端末が順番に、牌を暗号のまま混ぜ直し、正しく混ぜたことの証明(ゼロ知識証明)を付けます。牌は全員の錠がかかった状態で、ツモるときは本人以外の全員が自分の錠を外します。
- サーバーは中継と記録だけをします。鍵を持たないので、山を見ることも、牌をすり替えることもできません。通信はすべて各端末の鍵で署名され、ハッシュの連鎖でつながっているので、サーバーが記録を書き換えると分かります。
- 詳しくは [設計書](docs/design.md) と [通信仕様](docs/protocol.md)(版1)。

**防げないこと**:手牌を教え合う「通し」は、どの麻雀ゲームでも防げません。

## 配っているコードを確かめる

サーバー(運営)が、このリポジトリと違うスクリプトを配っていないかを確かめられます。同じコードからは、いつ誰が作っても同じファイルができるように作っています。

```sh
curl -s https://fairly-tiles.kinoski.workers.dev/version.txt   # 本番を作ったコミット
git checkout <そのコミット>
npm ci
npm run web:build
node tools/audit/check-site.mjs https://fairly-tiles.kinoski.workers.dev
```

本番の各ファイルを取ってきて、手元で作ったものとハッシュで比べます。声の音声は比べません(下の「声」)。

確かめられるのは、この道具を使った人に届いたファイルだけです。サーバーが人によって違うファイルを配ると、ほかの人に届いたものは分かりません。サーバーのプログラムは外から確かめられませんが、サーバーは鍵を持たず、中継と記録だけをするので、信用しなくていい作りにしています。

## 部屋の対局を検証する

```sh
node tools/audit/verify.mjs <招待リンク>
```

ブラウザでは https://fairly-tiles.kinoski.workers.dev/verify に招待リンクを入れます。どちらも、部屋のログだけから、牌山の混ぜ方の証明・全員の署名・各局の進行と点数を確かめ直します。ブラウザでは、検証OKの局を「再生」から1手ずつ見返せます(局が終わって公開された、全員の手牌と山の並びも見られます)。部屋の記録は、最後の書き込みから1年で消えます。

## 開発

```sh
npm ci
npm test                  # テスト(暗号の正しさ、ズルの検出、偏りの統計テスト)
npm run web:build         # 画面をまとめる(web/dist/)
npx wrangler dev --env="" # サーバーを手元で動かす(http://127.0.0.1:8787。先に web:build)
```

| 場所 | 中身 |
| --- | --- |
| `core/` | ルール・暗号・対局の進行・検証(画面も通信もない部品) |
| `server/` | サーバー(Cloudflare Workers + Durable Objects)。中継と記録だけ |
| `web/` | 画面と説明ページ |
| `tools/audit/` | 部屋のログの検証、配っているコードの確かめ |
| `tools/tiles/` | 牌の画像を作る道具(SVG の原画 → Blender で描き出し) |
| `tools/voice/` | 声を書き出す道具(VOICEVOX) |
| `docs/` | 設計書・通信仕様・公開の手順・法的事項の確認リスト |

開発は Claude(Claude Code)が担い、作者が仕様と見た目を決めています。開発の決まりは [CLAUDE.md](CLAUDE.md)。

## 声

声は [VOICEVOX](https://voicevox.hiroshiba.jp/) で書き出しています(VOICEVOX:ずんだもん、VOICEVOX:春日部つむぎ、VOICEVOX:玄野武宏(CV:ガロ)、VOICEVOX:四国めたん)。

キャラクターの利用規約で再配布が認められていないため、**声の音声はこのリポジトリに入れていません**。声の一覧(`assets/voice/voices.json`)と書き出しの道具(`tools/voice/`)だけを入れています。音声がなくても作れて、そのときは端末の読み上げ機能で代わりに喋ります。

## ライセンス

Copyright (C) 2026 kinoski

| もの | ライセンス |
| --- | --- |
| 下に挙げないもの(コード・文書・設定) | [GNU AGPL 3.0 またはそれ以降](LICENSE)(AGPL-3.0-or-later) |
| 牌の画像(`assets/tiles/`)、アプリのアイコン(`web/static/*.png`)、牌の絵柄を描くコード(`tools/tiles/tiles.js`) | [CC BY-NC-ND 4.0](LICENSES/CC-BY-NC-ND-4.0.txt) |
| 牌の文字の輪郭(`tools/tiles/glyphs.json`) | [SIL OFL 1.1](LICENSES/OFL-1.1-YujiSyuku.txt)(Yuji Syuku, Copyright 2021 The Yuji Project Authors) |

- AGPL では、このコードを改造してネットのサービスとして動かすとき、その利用者に改造したコードを公開する必要があります。
- 牌の画像は、作者名(kinoski)を書けば、改変せず、営利でない用途に限って配れます。
- 使っているライブラリのライセンスは、それぞれのパッケージにあります(`package.json`)。

## English

fairly-tiles is an online mahjong game where you do not have to trust anyone, not even the operator. Every player's device shuffles the encrypted wall in turn with a zero-knowledge shuffle proof (mental poker on ristretto255). Nobody can see the wall during a round, the relay server holds no keys, and anyone can verify every round from the room log afterwards. The protocol is specified in [docs/protocol.md](docs/protocol.md) (in Japanese).

Code: AGPL-3.0-or-later. Tile images: CC BY-NC-ND 4.0. Voice audio is not included in this repository.
