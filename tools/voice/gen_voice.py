"""VOICEVOX のエンジンで、発声・読み上げ・ナレーションの声を書き出す。

使い方:
  1. VOICEVOX を起動する(アプリでもエンジン単体でもよい。既定は http://127.0.0.1:50021)
     開発用のクラウド環境(Linux)では  sh tools/voice/engine.sh  で公式の Docker イメージを起動する
  2. tools/voice/voices.json で、選べる声(voices)・既定の割り当て(defaults)・ナレーションの声(narrator)を決める
     声の一覧は  python tools/voice/gen_voice.py --list
  3. python tools/voice/gen_voice.py                 すべて書き出す
     python tools/voice/gen_voice.py --only narrator  ナレーションだけ書き出し直す
     python tools/voice/gen_voice.py --only 3,8       スタイルID 3 と 8 の声だけ書き出し直す
     → assets/voice/ に MP3(ffmpeg がなければ WAV)と voices.json(クレジット付き)を書き出す。npm run web:build でページに入る

書き出す言葉は tools/voice/vocab.json(seat: 鳴き・役・ドラ・満貫など、narrator: 局・本場など)。
kana があれば、抑揚(アクセントの位置)をカナで指定する(VOICEVOX の AquesTalk 風の記法)。
Python の標準ライブラリだけで動く(Windows・Mac・Linux)。ffmpeg があれば MP3 に縮める。
VOICEVOX の声はキャラクターごとに利用規約があるので、声を足すときは公式の規約を確認し、
クレジット(「VOICEVOX:キャラクター名」)を表示すること(docs/design.md「音」)。
"""
import argparse, glob, json, os, shutil, subprocess, sys, tempfile, urllib.error, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', 'assets', 'voice')


def call(engine, path, params=None, body=None, post=False):
    url = engine.rstrip('/') + path + ('?' + urllib.parse.urlencode(params) if params else '')
    data = json.dumps(body).encode() if body is not None else (b'' if post else None)
    req = urllib.request.Request(url, data=data, method='POST' if data is not None else 'GET',
                                 headers={'Content-Type': 'application/json'} if data is not None else {})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def styles(engine):
    """スタイルID → (キャラクター名, スタイル名)"""
    out = {}
    for sp in json.loads(call(engine, '/speakers')):
        for st in sp['styles']:
            out[st['id']] = (sp['name'], st['name'])
    return out


def main():
    try:  # Windows の画面でも日本語を出せるようにする
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--engine', default=os.environ.get('VOICEVOX_ENGINE', 'http://127.0.0.1:50021'))
    ap.add_argument('--list', action='store_true', help='使える声(スタイルID)の一覧を出す')
    ap.add_argument('--only', default='', help='書き出し直す声(スタイルIDをカンマ区切り、または narrator)')
    args = ap.parse_args()
    table = styles(args.engine)
    if args.list:
        for sid, (name, style) in sorted(table.items()):
            print(f'{sid:4d}  {name}({style})')
        return
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        print('ffmpeg がないので WAV のまま書き出します(ページがかなり大きくなります。ffmpeg を入れるのがおすすめ)')
    conf = json.load(open(os.path.join(HERE, 'voices.json'), encoding='utf-8'))  # Windows でも UTF-8 で読む
    vocab = json.load(open(os.path.join(HERE, 'vocab.json'), encoding='utf-8'))
    os.makedirs(OUT, exist_ok=True)
    mf = os.path.join(OUT, 'voices.json')
    old = json.load(open(mf, encoding='utf-8')) if os.path.exists(mf) else {}
    only = {x.strip() for x in args.only.split(',') if x.strip()}

    def info_of(v):
        sid = v['style']
        if sid not in table:
            sys.exit(f'スタイルID {sid} がエンジンにありません(--list で確認)')
        name, style = table[sid]
        # クレジットは「VOICEVOX:キャラクター名」。キャラクターの規約に別の表記例があれば voices.json の credit で指定する
        return {'style': sid, 'name': name, 'styleName': style, 'credit': v.get('credit', f'VOICEVOX:{name}')}

    def remove(prefix):
        for f in glob.glob(os.path.join(OUT, prefix + '-*.mp3')) + glob.glob(os.path.join(OUT, prefix + '-*.wav')):
            os.remove(f)

    def render(tmp, v, words, prefix):
        sid, files, plain = v['style'], {}, []
        for w in words:
            q = json.loads(call(args.engine, '/audio_query', {'text': w['read'], 'speaker': sid}, post=True))
            if w.get('kana'):  # 抑揚をカナで指定する
                try:
                    q['accent_phrases'] = json.loads(call(args.engine, '/accent_phrases', {'text': w['kana'], 'speaker': sid, 'is_kana': 'true'}, post=True))
                except Exception:
                    plain.append(f'{w["key"]}({w["kana"]})')  # 記法が読めなければ、エンジンの抑揚のまま
            q['speedScale'] = v.get('speed', 1.1)
            q['pitchScale'] = v.get('pitch', 0.0)
            q['intonationScale'] = v.get('intonation', 1.3)
            q['volumeScale'] = v.get('volume', 1.0)
            q['prePhonemeLength'] = 0.02
            q['postPhonemeLength'] = 0.04
            wav = call(args.engine, '/synthesis', {'speaker': sid}, q)
            if ffmpeg:
                src = os.path.join(tmp, f'{prefix}-{w["key"]}.wav')
                open(src, 'wb').write(wav)
                fn = f'{prefix}-{w["key"]}.mp3'
                subprocess.run([ffmpeg, '-y', '-loglevel', 'error', '-i', src, '-ac', '1', '-ar', '24000',
                                '-b:a', '32k', os.path.join(OUT, fn)], check=True)
            else:
                fn = f'{prefix}-{w["key"]}.wav'
                open(os.path.join(OUT, fn), 'wb').write(wav)
            files[w['key']] = fn
        if plain:
            print(f'  抑揚の指定が読めなかった言葉: {len(plain)}個(エンジンの抑揚で書き出し)')
            print('   ', '、'.join(plain))
        return files

    # 書き出したエンジンの版も残す(版が変わると声が少し変わることがあるため)
    manifest = {'engine': 'VOICEVOX', 'engineVersion': json.loads(call(args.engine, '/version')),
                'packs': {}, 'defaults': conf['defaults'], 'narrator': None}
    with tempfile.TemporaryDirectory() as tmp:
        for v in conf['voices']:
            sid = str(v['style'])
            if only and sid not in only and sid in old.get('packs', {}):
                manifest['packs'][sid] = old['packs'][sid]  # 書き出し直さない声はそのまま
                continue
            info = info_of(v)
            remove(f'p{sid}')
            info['files'] = render(tmp, v, vocab['seat'], f'p{sid}')
            manifest['packs'][sid] = info
            print(f'声 {sid}: {info["name"]}({info["styleName"]}) {len(info["files"])}語')
        if conf.get('narrator'):
            if only and 'narrator' not in only and old.get('narrator'):
                manifest['narrator'] = old['narrator']
            else:
                info = info_of(conf['narrator'])
                remove('n')
                info['files'] = render(tmp, conf['narrator'], vocab['narrator'], 'n')
                manifest['narrator'] = info
                print(f'ナレーション: {info["name"]}({info["styleName"]}) {len(info["files"])}語')
    # 使わなくなった声のファイルを消す
    keep = {fn for p in manifest['packs'].values() for fn in p['files'].values()}
    keep |= set((manifest['narrator'] or {}).get('files', {}).values())
    for f in glob.glob(os.path.join(OUT, '*.mp3')) + glob.glob(os.path.join(OUT, '*.wav')):
        if os.path.basename(f) not in keep:
            os.remove(f)
    with open(mf, 'w', encoding='utf-8') as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)
    print('書き出し:', os.path.normpath(OUT), f'({len(keep)}個)')


if __name__ == '__main__':
    main()
