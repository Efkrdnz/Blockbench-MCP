"""Pictures without Blockbench."""
import numpy as np, math
from PIL import Image, ImageDraw, ImageFont
from . import fast
from .core import *
from .core import FACES, CFG
from . import motion
CACHE = {}
def _par(n): return [n] + (_par(BONES[n]['parent']) if BONES[n]['parent'] else [])
CLAY = (196, 190, 182)
def shot(yaw=0, pitch=0, roll=90, size=(1200, 400), view=None, tick=0, anim=None, second=None, ss=2, bg=(24, 27, 38), hide=(), fx=True, clay=False, pad=.03, flat=None):
    """yaw 0 front, 90 from above its back edge, 180 back; roll 90 lying with the tip to the right, 45 as in a slot. view = (x0, y0, x1, y1) in units"""
    a, b = math.radians(yaw), math.radians(pitch); z = np.array([math.sin(a) * math.cos(b), math.sin(b), -math.cos(a) * math.cos(b)]); x = unit(np.cross([0, 1, 0], z)); y = np.cross(z, x); r = math.radians(roll); X, Y = x * math.cos(r) + y * math.sin(r), -x * math.sin(r) + y * math.cos(r)
    M = motion.pose(anim, tick / 20 if second is None else second) if anim else {n: np.eye(4) for n in BONES}; n_ = CFG['frames']; fr = int((tick if second is None else second * 20) / CFG['loop'] * n_) % n_; F, pts = [], []; off = {n for n in BONES if any(h in _par(n) for h in hide) or (not fx and any(BONES[m].get('fx') for m in _par(n)))}; l1, l2 = unit([-.45, .75, .6]), unit([.5, .1, .8])
    for bx in BOXES:
        if bx.bone in off: continue
        T = M[bx.bone]
        if abs(np.linalg.det(T[:3, :3])) < 3e-6: continue          # hidden by its scale
        c = T[:3, :3] @ model(bx.c) + T[:3, 3]; R = T[:3, :3] @ bx.R
        for f in bx.visible():
            key = (bx.id, f, fr if bx.live else 0)
            if key not in CACHE: CACHE[key] = bx.picture(f, fr / n_ if bx.live else 0.)
            art = CACHE[key]
            if clay or flat: art = art.copy(); art[..., :3] = flat or CLAY; art[..., 4] = 255 if flat else 0
            n, ri, dn = map(np.array, FACES[f]); w, h = abs(ri) @ bx.dim, abs(dn) @ bx.dim; W, H, pu, pv, _, _ = bx.layout(f); o = c + R @ (bx.dim / 2 * n - ri * w / 2 - dn * h / 2); r_, d_ = R @ ri * w, R @ dn * h; m = np.cross(r_, -d_); m = m / (np.linalg.norm(m) + 1e-12); m = np.array([m @ X, m @ Y, m @ z]); m = -m if m[2] < 0 else m; li = min(1, .42 + .55 * max(0, l1 @ m) + .45 * max(0, l2 @ m)) if not clay else min(1, .18 + .72 * max(0, l1 @ m) + .22 * max(0, l2 @ m)); F.append((o, r_, d_, art, W, H, pu, pv, li)); pts += [o, o + r_, o + d_, o + r_ + d_]
    pts = np.array(pts); px_, py_ = pts @ X, pts @ Y
    if view is None: view = (px_.min(), py_.min(), px_.max(), py_.max()); g = max(view[2] - view[0], view[3] - view[1]) * pad; view = (view[0] - g, view[1] - g, view[2] + g, view[3] + g)
    WW, HH = size[0] * ss, size[1] * ss; sc = min(WW / (view[2] - view[0]), HH / (view[3] - view[1])); cx, cy = (view[0] + view[2]) / 2, (view[1] + view[3]) / 2; img = np.zeros((HH, WW, 3), np.float32); img[:] = bg; zb = np.full((HH, WW), -1e9, np.float32)
    def draw(L, part):
        if not L: return
        f = np.array([[((o @ X) - cx) * sc + WW / 2, HH / 2 - ((o @ Y) - cy) * sc, o @ z, (r_ @ X) * sc, -(r_ @ Y) * sc, r_ @ z, (d_ @ X) * sc, -(d_ @ Y) * sc, d_ @ z, W, H, pu, pv, li] for o, r_, d_, _, W, H, pu, pv, li in L]); at, off_, b_ = {}, 0, []; g = np.zeros((len(L), 3), np.int64)
        for i, q in enumerate(L):
            if id(q[3]) not in at: at[id(q[3])] = off_; b_.append(q[3].ravel()); off_ += q[3].size
            g[i] = q[3].shape[1], q[3].shape[0], at[id(q[3])]
        fast.ras(img, zb, f, g, np.concatenate(b_), part)
    draw(F, 0); draw(sorted([q for q in F if ((q[3][..., 3] > 25) & (q[3][..., 3] <= 250)).any()], key=lambda s: (s[0] + s[1] / 2 + s[2] / 2) @ z), 1); im = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)); im = im.resize(size, Image.BOX) if ss > 1 else im; im.info['view'] = view; return im
def font(s):
    try: return ImageFont.load_default(s)
    except TypeError: return ImageFont.load_default()
def tag(im, t): d = ImageDraw.Draw(im); d.text((6, 3), t, font=font(14), fill=(190, 198, 214)); return im
def stack(ims, across=False, gap=4, bg=(10, 12, 18)):
    W = max(i.width for i in ims) if not across else sum(i.width + gap for i in ims) - gap; H = max(i.height for i in ims) if across else sum(i.height + gap for i in ims) - gap; o = Image.new('RGB', (W, H), bg); p = 0
    for i in ims: o.paste(i, (p, 0) if across else (0, p)); p += (i.width if across else i.height) + gap
    return o
VIEWS = dict(front=dict(), angle=dict(yaw=32, pitch=14), side=dict(yaw=90), back=dict(yaw=180, roll=-90), under=dict(yaw=-50, pitch=-10))
