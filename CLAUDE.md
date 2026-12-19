# CLAUDE.md — fairly-tiles

運営(作者自身)すら信用しなくていい、オンライン対戦麻雀。牌山は4人全員の端末が順番に暗号で混ぜて作り、対局中は誰も山を見られず、局後には誰でも検証できる。

作者は仕組みを理解したうえで作りたいと考えている。説明は日本語で、専門用語をかみ砕いて書くこと。

## まず読むもの

- `docs/design.md` が設計の正本。仕様・通信・設計を変えるときは、**先に design.md を更新してから**コードを書く。
- 未決事項は design.md の末尾にある。勝手に決めずに作者に聞く(ただし技術的な細部は提案してよい)。

## 絶対に守ること

**公平性**
- 乱数は `crypto.getRandomValues` だけ。ゲームのどこにも `Math.random` やシード付き擬似乱数を使わない。
- 並べ替えはフィッシャー–イェーツ法、抽選は棄却サンプリング(`core/src/random.js` の `randomInt` / `randomPermutation` を使う。`crypto.js` からも同じものを使える)。
- 暗号の処理は `core/` の中だけで行う。表側(画面)は表示と操作だけを受け持ち、鍵に触れない。
- 証明の方式は「シャッフルごとに証明を付ける」に決定済み。局後にまとめて検証する方式(`commitShuffle`)は比較用に残しているだけで、本番では使わない。
- 鍵の登録には、秘密を持っていることの証明(`keygen` の `pok`)を必ず付けて検証する。
- サーバーは中継と記録だけ。鍵を持たせない。

**安全**
- 利用者が入力した文字(名前など)は必ずエスケープする。厳しい CSP を設定し、外部のスクリプトを読み込まない。依存ライブラリは版を固定する。
- 端末の秘密は WebCrypto の「取り出せない鍵」で保存する(設計書「端末の秘密を守る」)。

**見た目と色**
- 勝負に関わる情報を色だけで区別しない(色覚の違いに配慮する。特に赤と緑)。赤ドラは配色②で区別し、ドラは牌の外のひし形の印で示す。
- 牌は `assets/tiles/atlas/` の画像を使う。影の画像を先にすべて描き、牌をその上に重ねる(影が牌の面に落ちないように)。
- 卓の傾きは45°。相手の手牌と鳴いた牌は80%の大きさ。自分の手牌と鳴いた牌は画面下の自分の帯に置き、鳴いた牌は右端から左へ並べる。

**法令**
- お金や換金できるものを賭けたり賞品にしたりする仕組みは作らない。
- フォントや素材は利用が認められたもの(OFL など)だけ。既存の麻雀ゲームの見た目は真似しない。
- 合法性が怪しいものは、曖昧にせず作者にはっきり伝える。
- 広告・有料の機能・寄付など、お金が入る仕組みは、`docs/legal.md`「4. 収入を得る前に確かめること」を見直し、作者と相談してから入れる(電気通信事業の届出は始める前に出す)。

## ルール(標準)

喰いタンあり・後付けあり・赤ドラ3枚。東風戦/半荘戦、四人打ち/三人打ちは部屋ごとに選べる。三人打ちの細部は設計書「三人打ち」(2026年11月18日に決定)。

## フォルダ

| 場所 | 中身 |
| --- | --- |
| `core/` | 裏側の部品。暗号(`src/crypto.js`)、1局の通しシミュレーション(`src/hand.js`)、ルール処理(`src/rules/`: 和了判定・待ち・向聴数・役・符・点数)、対局の進行(`src/game/`: 牌山・選べる操作・1局・半荘・通信路・CPU) |
| `core/src/online/` | 段階3のオンライン対戦: 端末の秘密と署名(`device.js`)、ログ(`log.js`)、暗号の山(`deck.js`)、場決め(`seating.js`)、部屋の出来事(入室・開始・結果)と部屋の成績表・部屋の対局の進め方(`roomstate.js`)、受け取り口と局の打ち切り(`mailbox.js`)、各端末で動かす進行役・切断と代走・局後の検証(`table.js`)、ログの受け取りと対局ごとの区切り(`session.js`)、WebSocket(`socket.js`)、部屋のルールの受け付け(`rules.js`)、ログだけからの検証(`verify.js`)、牌譜の k 手目の卓と山(`replay.js`)、名前の決まり(`names.js`)、ランダム戦の待合室の決まりとつなぎ方(`lobby.js`) |
| `server/` | サーバー(Cloudflare Workers + Durable Object)。中継と記録だけ。`src/room.js` 部屋(手元のテストでも動く)、`src/accounts.js` パスキーでのログインとランダム戦の戦績、`src/lobby.js` ランダム戦の待合室、`src/records.js` ランダム戦の結果のまとめ、`src/words.js` 名前の禁止語、`src/worker.js` Cloudflare の入り口 |
| `web/` | 練習卓(人1人と CPU 3人)とオンラインの部屋の画面。`npm run web:build` で `web/dist/play.html`(claude.ai の試作)と `web/dist/site/`(サーバーから配るページ)にまとめる。`#auto` を付けて開くと自分の席も CPU が打つ(通しの確認用)。`/?replay=<部屋の番号>&m=<対局>&r=<局>` で牌譜の再生(`src/replay.js`) |
| `tools/audit/` | 部屋のログだけから対局をまるごと検証する道具(`verify.mjs`。招待リンクか保存したログを渡す)、配っているファイルが手元で作ったものと同じかを確かめる道具(`check-site.mjs`) |
| `tools/bench/` | スマホで暗号の速さと、画面を離れたときの動きを測るページ |
| `tools/tiles/` | 牌の画像を作る道具。SVG の原画 → 面のテクスチャ → Blender で描き出し → アトラス |
| `assets/tiles/atlas/` | ゲームで使う牌の画像(45°の卓 + 自分の手牌)と `sprites.json` |
| `docs/design.md` | 設計書(正本) |
| `docs/deploy.md` | 公開の手順(GitHub Actions → Cloudflare)。`.github/workflows/deploy.yml`、`wrangler.jsonc` |
| `LICENSES/` | 牌の文字に使っているフォント(Yuji Syuku, SIL OFL 1.1)のライセンス |

## コマンド

```sh
npm install
npm test                 # core のテスト(暗号の正しさ、ズルの検出、偏りの統計テスト)
npm run bench:build      # tools/bench/dist/bench.html を作る
npm run web:build        # web/dist/play.html(練習卓)、web/dist/site/(サーバーから配るページ)、声のまとまりを作る
npx wrangler dev --env="" # サーバーを手元で動かす(http://127.0.0.1:8787。先に web:build)
node tools/audit/verify.mjs <招待リンク>  # 部屋のログから全局を検証し直す
node tools/audit/check-site.mjs          # 本番が配っているファイルと、手元で作ったもの(web:build)を比べる
```

公開は GitHub Actions が行う(main → 本番、stage で始まるブランチ → 試験用)。手順は `docs/deploy.md`。

声を書き出し直すとき。開発用のクラウド環境では、公式の Docker イメージでエンジンを起動してから書き出す(作者の PC なら VOICEVOX のアプリを起動するだけでよい):

```sh
sh tools/voice/engine.sh                          # エンジンを起動(クラウド環境。初回は約2GB取ってくる)
python tools/voice/gen_voice.py --list            # 使える声の一覧
python tools/voice/gen_voice.py                   # すべて書き出す(assets/voice/)
python tools/voice/gen_voice.py --only narrator   # ナレーションだけ書き出し直す
```

言葉と読み・抑揚は `tools/voice/vocab.json`、選べる声とナレーションの声は `tools/voice/voices.json`。

牌の画像を作り直すとき(Blender は Python モジュールで使う: `pip install bpy==5.2.3`、Python 3.13):

```sh
node tools/tiles/gen_faces.cjs          # SVG の原画 → faces/*.png
python3 tools/tiles/make_masks.py       # 彫りのマスク
python3 tools/tiles/render_tiles.py tools/tiles/out 45            # 卓の牌(約10分)
K=5 TEST=hand IDS=ALL PREFIX=hand5 python3 tools/tiles/render_tiles.py tools/tiles/hand5 24   # 自分の手牌
python3 tools/tiles/export_atlas.py     # assets/tiles/atlas/ に書き出す
```

`sprites.json` の見方: 牌の位置は卓の上の mm 座標で決め、平行投影(遠近なし)で画面に写す。画面 x = X·k、画面 y = −Y·sin(45°)·k(k は 1mm あたりの px)。各画像の `ax, ay` は「牌が卓に接する面の中心」が画像のどこに来るか。

## 次にやること(段階7: 牌譜の再生)

設計は `docs/design.md`「段階7: 牌譜の再生」(2026年12月19日に作者が決定)。局後の検証のついでに牌譜を記録し、検証OKの局を1手ずつ再生する。ブランチ `stage7-replay` で作り、試験用の公開先で作者がスマホで見る。

段階1〜6は main に入り、本番に公開した(段階6は2026年12月19日。公開リポジトリ `kinoski-glitch/fairly-tiles` に移った)。

段階6で作者が決めたこと(2026年12月18日): コードは AGPL-3.0-or-later、牌の画像は CC BY-NC-ND 4.0、新しい公開リポジトリで開発を続ける(履歴は新しく始める)、準備ができたらすぐ公開する。声の音声(mp3)は公開リポジトリに入れず、非公開の `fairly-tiles-voice` に置く(`assets/voice/README.md`)。

**公開リポジトリに入れないもの**: 声の音声、作者の個人のメールアドレス(コミットの記録を含む)、作者個人についての記述。古いリポジトリ(`fairly-tiles-archive`、非公開)の履歴やブランチを公開リポジトリに送らない。

それ以前に決めたこと(2026年12月15〜16日): 運営者はハンドルネーム「kinoski」、問い合わせは kinoski.game@gmail.com、部屋の記録は最後の書き込みから1年で自動で消す、利用規約とプライバシーポリシーは下書きのまま本番に出す(広く知らせるのは専門家の確認のあと)。
まだ決まっていないこと: アプリの名前とアイコン、部屋の記録を消してほしいと言われたときの扱い、利用規約の合意管轄と制定日。

## 進め方

- 開発は Claude(Claude Code)が担う。Muse(別の AI)は方針への意見とレビュー。見た目と仕様の最終判断は作者がする。
- 見た目は試作を作者がスマホで見て決める。
- コミットはこまめに、内容が分かる日本語のメッセージで。
