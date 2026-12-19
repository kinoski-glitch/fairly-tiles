"""Pack rendered sprites into WebP atlases and build the preview page."""
import base64, io, json, os, sys
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'out')
SETS_WANTED = sys.argv[1:] or None

def load_sets():
    meta = json.load(open(os.path.join(OUT, 'sprites.json')))
    sets = {}
    for name, s in meta['sets'].items():
        sets[name] = {'elev': s['elev'], 'k': meta['k'], 'dir': OUT, 'sprites': s['sprites']}
    hp = os.path.join(HERE, 'hand5', 'hand5.json')
    if os.path.exists(hp):  # the own hand, rendered at a higher resolution
        h = json.load(open(hp))['hand']
        sets['hand'] = {'elev': h['elev'], 'k': h['k'], 'dir': os.path.join(HERE, 'hand5'), 'sprites': h['sprites']}
    return sets

def pack(set_):
    """One atlas for the tiles and one, laid out identically, for their shadows."""
    items = list(set_['sprites'].items())
    pad, maxw = 2, 1400
    x = y = rowh = 0; pos = {}
    for tid, sp in items:
        if x + sp['w'] + pad > maxw: x = 0; y += rowh + pad; rowh = 0
        pos[tid] = (x, y); x += sp['w'] + pad; rowh = max(rowh, sp['h'])
    W = maxw if y else x; H = y + rowh
    atlas = Image.new('RGBA', (W, H), (0, 0, 0, 0)); shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    out = {}
    for tid, sp in items:
        atlas.paste(Image.open(os.path.join(set_['dir'], sp['file'])).convert('RGBA'), pos[tid])
        shadow.paste(Image.open(os.path.join(set_['dir'], sp['shadow'])).convert('RGBA'), pos[tid])
        out[tid] = {'x': pos[tid][0], 'y': pos[tid][1], 'w': sp['w'], 'h': sp['h'], 'ax': sp['ax'], 'ay': sp['ay']}
    blobs = []
    for im in (atlas, shadow):
        buf = io.BytesIO(); im.save(buf, 'WEBP', quality=86, method=6); blobs.append(buf.getvalue())
    return blobs, W, H, out

def main():
    """Build the preview page with every rendered set embedded."""
    sets = load_sets()
    css, data, total = [], {}, 0
    for name, s in sets.items():
        if SETS_WANTED and name not in SETS_WANTED: continue
        (blob, sblob), W, H, sp = pack(s)
        total += len(blob) + len(sblob)
        css.append(f'.s-{name}{{background-image:url(data:image/webp;base64,{base64.b64encode(blob).decode()})}}')
        css.append(f'.s-{name}-sh{{background-image:url(data:image/webp;base64,{base64.b64encode(sblob).decode()})}}')
        data[name] = {'elev': s['elev'], 'k': s['k'], 'aw': W, 'ah': H, 'sprites': sp}
    tpl = open(os.path.join(HERE, 'page.html'), encoding='utf-8').read()
    html = tpl.replace('/*ATLAS_CSS*/', '\n'.join(css)).replace('/*SPRITES*/null', json.dumps(data, separators=(',', ':')))
    dst = os.environ.get('DST', os.path.join(HERE, 'dist', 'tiles3d.html'))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    open(dst, 'w', encoding='utf-8').write(html)
    print(f'atlases {total / 1024:.0f} KB, page {len(html) / 1024:.0f} KB -> {dst}')

if __name__ == '__main__':
    main()
