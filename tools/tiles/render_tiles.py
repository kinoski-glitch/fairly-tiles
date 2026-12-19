"""Render mahjong tile sprites from one 3D tile model (Blender, Cycles).

Every sprite is drawn with an orthographic camera, so a tile in a given
orientation looks the same wherever it sits on the table. Sprites carry an
anchor: the pixel where the centre of the tile's footprint on the table lands.

Usage: python render_tiles.py OUTDIR ELEVATION_DEG [ELEVATION_DEG ...]
"""
import bpy, bmesh, json, math, os, sys
import numpy as np
from mathutils import Vector, Euler
from bpy_extras.object_utils import world_to_camera_view

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else sys.argv[1]
ANGLES = [float(a) for a in (sys.argv[sys.argv.index('--') + 2:] if '--' in sys.argv else sys.argv[2:])]
FACES = os.path.join(HERE, 'faces')

# ---- tile dimensions (mm); 1 Blender unit = 1 mm ----
W, H, T = 26.0, 33.8, 19.0       # width, height, thickness (face artwork is 60x78, same ratio)
FRONT = float(os.environ.get('FRONT', 0.78))  # share of the thickness that is the ivory layer
BEVEL = 1.7
K = float(os.environ.get('K', 3.0))  # render resolution, pixels per mm
SAMPLES = int(os.environ.get('SAMPLES', 48))

IDS = [f'{n}{s}' for s in 'mps' for n in range(1, 10)] + list('ESWNPFC') + ['0m', '0p', '0s'] + [f'H{i}' for i in range(1, 9)]  # 花牌

def srgb(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c) + (1.0,)

IVORY, BACK = srgb('#f6f1e2'), srgb('#9b6a34')

def reset_scene():
    global BACK_MAT
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear(); BACK_MAT = None
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = SAMPLES
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGBA'
    sc.render.resolution_percentage = 100
    # world: soft uniform fill light
    world = bpy.data.worlds.new('w'); sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (1, 1, 1, 1)
    bg.inputs['Strength'].default_value = 0.38
    # key light: from the viewer's upper left, so shadows fall to the right and away
    sun_data = bpy.data.lights.new('sun', 'SUN')
    sun_data.energy = 2.4
    sun_data.angle = math.radians(10)
    sun = bpy.data.objects.new('sun', sun_data); sc.collection.objects.link(sun)
    d = Vector((0.42, 0.55, -0.72)).normalized()
    sun.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    # table plane that only catches shadows
    bpy.ops.mesh.primitive_plane_add(size=4000, location=(0, 0, 0))
    bpy.context.object.is_shadow_catcher = True
    return sc

def beveled_box(name, sx, sy, sz, loc):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= sx; v.co.y *= sy; v.co.z *= sz
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=BEVEL, segments=5, profile=0.5, affect='EDGES')
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = True
    ob = bpy.data.objects.new(name, me); ob.location = loc
    return ob

def img(path, colorspace='sRGB'):
    im = bpy.data.images.load(path, check_existing=True)
    im.colorspace_settings.name = colorspace
    return im

MATS = {}
def face_material(tid):
    if tid in MATS: return MATS[tid]
    m = bpy.data.materials.new('face_' + tid); m.use_nodes = True
    nt = m.node_tree; N = nt.nodes; L = nt.links
    bsdf = N['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.3
    bsdf.inputs['Coat Weight'].default_value = 0.35
    bsdf.inputs['Coat Roughness'].default_value = 0.12
    bsdf.inputs['Subsurface Weight'].default_value = 0.06
    bsdf.inputs['Subsurface Scale'].default_value = 0.6
    if tid == 'back':
        bsdf.inputs['Base Color'].default_value = IVORY
        MATS[tid] = m; return m
    tc = N.new('ShaderNodeTexCoord')
    sep = N.new('ShaderNodeSeparateXYZ'); L.new(tc.outputs['Object'], sep.inputs[0])
    u = N.new('ShaderNodeMath'); u.operation = 'MULTIPLY_ADD'; u.inputs[1].default_value = 1 / W; u.inputs[2].default_value = 0.5
    v = N.new('ShaderNodeMath'); v.operation = 'MULTIPLY_ADD'; v.inputs[1].default_value = 1 / H; v.inputs[2].default_value = 0.5
    L.new(sep.outputs['X'], u.inputs[0]); L.new(sep.outputs['Z'], v.inputs[0])
    uv = N.new('ShaderNodeCombineXYZ'); L.new(u.outputs[0], uv.inputs['X']); L.new(v.outputs[0], uv.inputs['Y'])
    tex = N.new('ShaderNodeTexImage'); tex.image = img(os.path.join(FACES, tid + '.png')); tex.extension = 'EXTEND'
    msk = N.new('ShaderNodeTexImage'); msk.image = img(os.path.join(FACES, tid + '_mask.png'), 'Non-Color'); msk.extension = 'EXTEND'
    L.new(uv.outputs[0], tex.inputs['Vector']); L.new(uv.outputs[0], msk.inputs['Vector'])
    # only the flat front face (object-space normal pointing -Y) carries the artwork
    nsep = N.new('ShaderNodeSeparateXYZ'); L.new(tc.outputs['Normal'], nsep.inputs[0])
    front = N.new('ShaderNodeMath'); front.operation = 'LESS_THAN'; front.inputs[1].default_value = -0.93
    L.new(nsep.outputs['Y'], front.inputs[0])
    mix = N.new('ShaderNodeMix'); mix.data_type = 'RGBA'
    L.new(front.outputs[0], mix.inputs['Factor']); mix.inputs['A'].default_value = IVORY
    L.new(tex.outputs['Color'], mix.inputs['B']); L.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
    ink = N.new('ShaderNodeMath'); ink.operation = 'MULTIPLY'
    L.new(msk.outputs['Color'], ink.inputs[0]); L.new(front.outputs[0], ink.inputs[1])
    rough = N.new('ShaderNodeMapRange'); rough.inputs['To Min'].default_value = 0.3; rough.inputs['To Max'].default_value = 0.55
    L.new(ink.outputs[0], rough.inputs['Value']); L.new(rough.outputs['Result'], bsdf.inputs['Roughness'])
    # engraved artwork: the inked strokes sit slightly below the surface
    bump = N.new('ShaderNodeBump'); bump.invert = True
    bump.inputs['Strength'].default_value = 0.55; bump.inputs['Distance'].default_value = 0.35
    L.new(ink.outputs[0], bump.inputs['Height']); L.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    MATS[tid] = m; return m

BACK_MAT = None
def back_material():
    global BACK_MAT
    if BACK_MAT: return BACK_MAT
    m = bpy.data.materials.new('back'); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = BACK
    b.inputs['Roughness'].default_value = 0.34
    b.inputs['Coat Weight'].default_value = 0.35
    b.inputs['Coat Roughness'].default_value = 0.12
    BACK_MAT = m; return m

def make_tile(tid, coll):
    """Upright tile, front face toward -Y, centred at the origin."""
    tf, tb = T * FRONT, T * (1 - FRONT)
    a = beveled_box('f_' + tid, W, tf, H, (0, -T / 2 + tf / 2, 0)); a.data.materials.append(face_material(tid))
    b = beveled_box('b_' + tid, W, tb, H, (0, T / 2 - tb / 2, 0)); b.data.materials.append(back_material())
    root = bpy.data.objects.new('tile_' + tid, None)
    for o in (root, a, b): coll.objects.link(o)
    a.parent = root; b.parent = root
    return root

# orientation -> (rotation, footprint size x, y on the table, height above the table of the centre)
ORIENT = {
    'up0':   (Euler((-math.pi / 2, 0, 0)), W, H, T / 2),            # lying face up, top away from viewer
    'up180': (Euler((-math.pi / 2, 0, math.pi)), W, H, T / 2),
    'up90':  (Euler((-math.pi / 2, 0, math.pi / 2)), H, W, T / 2),   # top points left
    'up270': (Euler((-math.pi / 2, 0, -math.pi / 2)), H, W, T / 2),  # top points right
    'down0': (Euler((math.pi / 2, 0, 0)), W, H, T / 2),             # face down
    'down90': (Euler((math.pi / 2, 0, math.pi / 2)), H, W, T / 2),
    'standBack': (Euler((0, 0, math.pi)), W, T, H / 2),             # opponent across: back toward viewer
    'standLeft': (Euler((0, 0, -math.pi / 2)), T, W, H / 2),        # left player's hand (faces point left)
    'standRight': (Euler((0, 0, math.pi / 2)), T, W, H / 2),        # right player's hand
    'hand': (Euler((0, 0, 0)), W, T, H / 2),                       # own hand, front toward viewer
}

def camera(sc, elev_deg, target, width_mm, height_px):
    cam_data = bpy.data.cameras.new('cam'); cam_data.type = 'ORTHO'
    cam = bpy.data.objects.new('cam', cam_data); sc.collection.objects.link(cam); sc.camera = cam
    e = math.radians(elev_deg)
    f = Vector((0, math.cos(e), -math.sin(e)))
    cam.location = Vector(target) - f * 2000
    cam.rotation_euler = f.to_track_quat('-Z', 'Y').to_euler()
    cam_data.ortho_scale = width_mm
    cam_data.clip_start = 1; cam_data.clip_end = 5000
    sc.render.resolution_x = int(round(width_mm * K))
    sc.render.resolution_y = int(height_px)
    return cam

def render_set(name, elev, ids, orient, cols=None):
    """Render tiles (all in one orientation, or a list of (orient, id) pairs) in one image and crop them."""
    sc = reset_scene()
    coll = sc.collection
    jobs = [(orient, t) for t in ids] if isinstance(orient, str) else orient
    e = math.radians(elev)
    cols = cols or min(len(jobs), 8)
    pitch_x = 58.0
    # rows: lying tiles need less room than standing ones (their shadows are shorter)
    rows, cur = [], []
    for j in jobs:
        if len(cur) == cols or (cur and j[0].startswith('stand') != cur[-1][0].startswith('stand')):
            rows.append(cur); cur = []
        cur.append(j)
    rows.append(cur)
    # rows are spaced from their projected extents so no crop can catch a neighbour
    se, ce = math.sin(e), math.cos(e)
    def shadow_extra(h):  # how far a shadow reaches above the tile's own top on screen (mm)
        return max(0.0, 0.764 * h * se - h * ce)
    def extents(row):
        up = dn = 0.0
        for o, _ in row:
            _, fx, fy, zc = ORIENT[o]
            h = 2 * zc
            up = max(up, fy / 2 * se + h * ce + shadow_extra(h) + 3)
            dn = max(dn, fy / 2 * se + 3)
        return up, dn
    ext = [extents(r) for r in rows]
    ys_screen = [0.0]
    for i in range(1, len(rows)):
        ys_screen.append(ys_screen[-1] - (ext[i - 1][1] + ext[i][0] + 12))
    top = ys_screen[0] + ext[0][0]; bottom = ys_screen[-1] - ext[-1][1]
    mid = (top + bottom) / 2
    centres = []
    for (row, ysc) in zip(rows, ys_screen):
        y = (ysc - mid) / se
        for c, (o, tid) in enumerate(row):
            rot, fx, fy, zc = ORIENT[o]
            x = (c - (cols - 1) / 2) * pitch_x
            t = make_tile('back' if o.startswith(('down', 'stand')) else tid, coll)
            t.rotation_euler = rot
            t.location = (x, y, zc)
            centres.append((o, tid, x, y, fx, fy, zc))
    width_mm = cols * pitch_x + 30
    span_y = (top - bottom) + 24
    cam = camera(sc, elev, (0, 0, 0), width_mm, span_y * K)
    if sc.render.resolution_y > sc.render.resolution_x:
        cam.data.sensor_fit = 'VERTICAL'; cam.data.ortho_scale = span_y
    # two passes: the tiles alone, then only the shadows they cast on the table.
    # The page draws every shadow first and the tiles on top, so a shadow can
    # never land on another tile's face.
    plane = bpy.data.objects['Plane']
    path = os.path.join(OUT, f'_raw_{name}.png')
    plane.hide_render = True
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    plane.hide_render = False
    for ob in sc.objects:
        if ob.type == 'MESH' and ob is not plane:
            ob.visible_camera = False
    sc.cycles.samples = max(8, SAMPLES // 2)
    spath = os.path.join(OUT, f'_raw_{name}_sh.png')
    sc.render.filepath = spath
    bpy.ops.render.render(write_still=True)
    from PIL import Image
    im = Image.open(path).convert('RGBA'); sh = Image.open(spath).convert('RGBA')
    RX, RY = sc.render.resolution_x, sc.render.resolution_y
    def px(p):
        v = world_to_camera_view(sc, cam, Vector(p))
        return v.x * RX, (1 - v.y) * RY
    sprites = {}
    a = np.maximum(np.asarray(im)[:, :, 3], np.asarray(sh)[:, :, 3])
    for o, tid, x, y, fx, fy, zc in centres:
        corners = [px((x + sx * fx / 2, y + sy * fy / 2, z)) for sx in (-1, 1) for sy in (-1, 1) for z in (0, zc * 2)]
        xs = [c[0] for c in corners]; ys = [c[1] for c in corners]
        extra = shadow_extra(2 * zc) * K
        x0, x1 = int(min(xs)) - 8, int(max(xs)) + 55              # shadows fall to the right
        y0, y1 = int(min(ys) - extra) - 10, int(max(ys)) + 8      # and away from the viewer
        x0, y0 = max(x0, 0), max(y0, 0)
        cell = a[y0:y1, x0:x1]
        ys_, xs_ = np.nonzero(cell > 3)
        tx0, tx1, ty0, ty1 = xs_.min(), xs_.max() + 1, ys_.min(), ys_.max() + 1
        box = (x0 + tx0, y0 + ty0, x0 + tx1, y0 + ty1)
        crop = im.crop(box); scrop = sh.crop(box)
        ax, ay = px((x, y, 0))
        fn = f'{name}_{o}_{tid}.png'; sfn = f'{name}_{o}_{tid}_sh.png'
        crop.save(os.path.join(OUT, fn)); scrop.save(os.path.join(OUT, sfn))
        sprites.setdefault(o, {})[tid] = {'file': fn, 'shadow': sfn, 'w': crop.width, 'h': crop.height,
                                          'ax': round(ax - box[0], 2), 'ay': round(ay - box[1], 2)}
    return sprites if not isinstance(orient, str) else sprites[orient]

def main():
    os.makedirs(OUT, exist_ok=True)
    meta = {'k': K, 'tile': {'w': W, 'h': H, 't': T}, 'sets': {}}
    for elev in ANGLES:
        tag = f'e{int(elev)}'
        jobs = [(o, t) for o in ('up0', 'up90', 'up180', 'up270') for t in IDS]
        jobs += [(o, 'back') for o in ('down0', 'down90', 'standBack', 'standLeft', 'standRight')]
        res = render_set(tag, elev, None, jobs, cols=19)
        for o, sp in res.items():
            meta['sets'][f'{tag}_{o}'] = {'elev': elev, 'sprites': sp}
        with open(os.path.join(OUT, 'sprites.json'), 'w') as fh:
            json.dump(meta, fh, indent=1)

if os.environ.get('TEST'):
    os.makedirs(OUT, exist_ok=True)
    e = ANGLES[0]
    ids = os.environ.get('IDS', '1m,0p,C,8s').split(',') if os.environ.get('IDS') != 'ALL' else IDS
    out = {o: {'elev': e, 'k': K, 'sprites': render_set(f'{os.environ.get("PREFIX", "test")}_{o}', e, ids if not o.startswith(('down', 'stand')) else ['back'], o)}
           for o in os.environ['TEST'].split(',')}
    with open(os.path.join(OUT, os.environ.get('PREFIX', 'test') + '.json'), 'w') as fh: json.dump(out, fh, indent=1)
else:
    main()
