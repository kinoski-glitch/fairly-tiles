# Glyph outlines of the tile characters, from Yuji Syuku (SIL OFL 1.1, see LICENSES/).
# Needs: npm i --no-save @fontsource/yuji-syuku ; pip install fonttools brotli
import glob, json, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen

CHARS = "一二三四五六七八九萬東南西北白發中0123456789春夏秋冬梅蘭菊竹"
FONTS = {
  "yuji-syuku:400": "yuji-syuku/files/*-400-normal.woff2",
}
import os
OUTFILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "glyphs.json")
# すでにある字形は書き換えない(フォントの版が変わっても、今の牌の見た目を保つ)
out = json.load(open(OUTFILE)) if os.path.exists(OUTFILE) else {}
for key, pat in FONTS.items():
    res = out.get(key, {"glyphs": {}})
    need = set(CHARS) - set(res["glyphs"])
    for fn in sorted(glob.glob("node_modules/@fontsource/" + pat)):
        if not need: break
        f = TTFont(fn); cmap = f.getBestCmap(); gs = f.getGlyphSet()
        for ch in list(need):
            g = cmap.get(ord(ch))
            if not g: continue
            pen = SVGPathPen(gs); gs[g].draw(pen)
            bp = BoundsPen(gs); gs[g].draw(bp)
            res["glyphs"][ch] = {"d": pen.getCommands(), "b": bp.bounds}
            res["upm"] = f["head"].unitsPerEm
            need.discard(ch)
    if need: print(key, "missing", "".join(sorted(need)), file=sys.stderr)
    out[key] = res
json.dump(out, open(OUTFILE, "w"))
print({k: len(v["glyphs"]) for k, v in out.items()})
