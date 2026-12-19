"""Write the game's tile atlases (45 degree table + own hand) to assets/tiles/atlas/.

Each set has a tile atlas, a shadow atlas laid out the same way, and an entry in
sprites.json: position in the atlas, size, and the anchor (pixel where the centre
of the tile's footprint on the table lands). Draw all shadows first, tiles on top.
"""
import json, os, sys
sys.argv = [sys.argv[0]]
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from build_page import load_sets, pack  # noqa: E402

DST = os.path.join(HERE, '..', '..', 'assets', 'tiles', 'atlas')
ELEV = os.environ.get('ELEV', '45')
os.makedirs(DST, exist_ok=True)
meta = {'unit': 'mm', 'tile': {'w': 26.0, 'h': 33.8, 't': 19.0}, 'sets': {}}
for name, s in load_sets().items():
    if not (name.startswith(f'e{ELEV}_') or name == 'hand'):
        continue
    (blob, sblob), W, H, sp = pack(s)
    open(os.path.join(DST, f'{name}.webp'), 'wb').write(blob)
    open(os.path.join(DST, f'{name}-sh.webp'), 'wb').write(sblob)
    meta['sets'][name] = {'elev': s['elev'], 'pxPerMm': s['k'], 'w': W, 'h': H, 'sprites': sp}
json.dump(meta, open(os.path.join(DST, 'sprites.json'), 'w'), separators=(',', ':'))
print('sets', len(meta['sets']))
