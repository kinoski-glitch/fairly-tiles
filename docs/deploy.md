# 公開の手順(Cloudflare Workers)

公開は GitHub Actions が自動で行う(`.github/workflows/deploy.yml`)。push するたびにテストを流し、通ったら公開する。

| ブランチ | 公開先 |
| --- | --- |
| `main` | 本番: `fairly-tiles`(`https://fairly-tiles.<アカウントのサブドメイン>.workers.dev`) |
| `stage` で始まるブランチ | 試験用: `fairly-tiles-dev`(`https://fairly-tiles-dev.<アカウントのサブドメイン>.workers.dev`) |

## 最初に1回だけ(作者がすること)

GitHub に、Cloudflare に公開してよいという鍵(API トークン)とアカウントの番号を登録する。リポジトリには書かない。

1. **API トークンを作る**: Cloudflare のダッシュボード → 右上の人のアイコン → 「My Profile」(プロフィール)→「API Tokens」→「Create Token」
   - テンプレートの「Edit Cloudflare Workers」の「Use template」を押す
   - 「Account Resources」は自分のアカウント、「Zone Resources」は「All zones」のままでよい(独自のドメインを使わないので、使われない)
   - 「Continue to summary」→「Create Token」。表示されたトークンをコピーする(この画面を閉じると二度と見られない)
2. **アカウント ID を調べる**: ダッシュボードの「Workers & Pages」を開くと、右側に「Account ID」がある。コピーする
3. **GitHub に登録する**: GitHub のこのリポジトリ → 「Settings」→「Secrets and variables」→「Actions」→「New repository secret」で2つ登録する
   - 名前 `CLOUDFLARE_API_TOKEN`、値は 1 のトークン
   - 名前 `CLOUDFLARE_ACCOUNT_ID`、値は 2 のアカウント ID
4. **声の音声を読む鍵を登録する**(下の「声の音声を読む鍵」)
5. **公開し直す**: GitHub の「Actions」タブ →「テストと公開」→ 一番上の実行 →「Re-run all jobs」(または、次の push を待つ)

公開されたアドレスは、Actions の実行結果の「公開」の行の最後に `https://fairly-tiles-dev....workers.dev` のように出る。

## 声の音声を読む鍵

声の音声(mp3)は、非公開のリポジトリ `fairly-tiles-voice` に置いている(設計書「声の置き場所」)。公開の作業がそこから音声を取ってこられるように、読み取り専用の鍵を登録する。やり方は2つあり、どちらか1つでよい(両方あるときはデプロイキーを使う)。本番(main)は、声の音声がそろわないと公開しない。試験用は声なしでも公開する。

### やり方A: 読み取り専用のトークン(スマホのブラウザだけでできる)

1. **トークンを作る**: https://github.com/settings/personal-access-tokens/new を開く(右上のアイコン → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token と同じ)
   - Token name は「fairly-tiles voice」など
   - Expiration(有効期限)は長め(1年など)。期限が切れると本番の公開が「声のまとまりが足りない」で止まるので、そのときは作り直して登録し直す
   - Repository access は「Only select repositories」で `fairly-tiles-voice` だけを選ぶ
   - Permissions の Repository permissions で「Contents」を「Read-only」にする(Metadata の Read-only は自動で付く)
   - 「Generate token」を押し、表示されたトークンをコピーする(この画面を閉じると二度と見られない)
2. **登録する**: GitHub の `fairly-tiles` →「Settings」→「Secrets and variables」→「Actions」→「New repository secret」
   - 名前 `VOICE_TOKEN`、値はコピーしたトークン

### やり方B: デプロイキー(PC で作る。期限がない)

1. **鍵を作る**(作者の PC の PowerShell。どのフォルダでもよい)

   ```powershell
   ssh-keygen -t ed25519 -C "fairly-tiles voice" -f fairly-tiles-voice -N '""'
   ```

   `fairly-tiles-voice`(秘密の鍵)と `fairly-tiles-voice.pub`(公開の鍵)の2つのファイルができる
2. **公開の鍵を声のリポジトリに登録する**: GitHub の `fairly-tiles-voice` →「Settings」→「Deploy keys」→「Add deploy key」
   - Title は「fairly-tiles の公開の作業」など。Key に `fairly-tiles-voice.pub` の中身を貼る
   - 「Allow write access」は**付けない**(読み取り専用)
3. **秘密の鍵を公開リポジトリに登録する**: GitHub の `fairly-tiles` →「Settings」→「Secrets and variables」→「Actions」→「New repository secret」
   - 名前 `VOICE_DEPLOY_KEY`、値は `fairly-tiles-voice`(拡張子のないほう)の中身を、`-----BEGIN` の行から `-----END` の行まで全部
4. PC にできた2つのファイルを消す(GitHub に登録したので、もう要らない)

## 本番のコミットと、配っているコードの確かめ

公開の作業は、本番を作ったコミットの番号を `/version.txt` に書く。そのコミットから手元で作ったファイルと、本番が配っているファイルが同じかは、`tools/audit/check-site.mjs` で確かめられる(README「配っているコードを確かめる」)。

## 料金

Durable Objects は無料プランでも使える(SQLite 版)。無料枠を超えると止まるだけで、勝手に課金はされない(有料プランにしていない限り)。

## 手元で動かす(開発用)

```sh
npm run web:build
npx wrangler dev --env=""      # http://127.0.0.1:8787
```
