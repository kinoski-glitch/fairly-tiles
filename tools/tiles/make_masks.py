"""Engraving masks for the tile faces: 1 where the artwork differs from the face colour."""
import glob, os
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
FACE = np.array([0xfa, 0xf6, 0xea], dtype=np.float32)
for p in glob.glob(os.path.join(HERE, 'faces', '*.png')):
    if p.endswith('_mask.png') or p.endswith('back.png'):
        continue
    a = np.asarray(Image.open(p).convert('RGB'), dtype=np.float32)
    m = np.clip(np.abs(a - FACE).max(axis=2) / 255.0 * 3.0, 0, 1)
    Image.fromarray((m * 255).astype(np.uint8), 'L').save(p.replace('.png', '_mask.png'))
print('masks done')
