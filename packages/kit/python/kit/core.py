"""Places, bones, boxes, paint. Axes: u along the weapon (tip = large), v up in the picture (the cutting edge looks DOWN, -v), w towards the viewer."""
import numpy as np, math, contextlib
from .shape import *
CFG = dict(name='weapon', kind='sword', grip=(0, 0), dens=5., loop=48, frames=24, view=None, size=1., still=False)          # still: moving paint as its first picture, 24 times faster
def weapon(name, kind='sword', grip=(18, 0), dens=5, loop=48, frames=24, size=1.0):
    """grip = (u, v) of the middle of the fist. loop = ticks until moving paint repeats, frames = pictures in it"""
    CFG.update(name=name, kind=kind, grip=tuple(grip), dens=float(dens), loop=int(loop), frames=int(frames), size=size); bone(name, None, (grip[0], grip[1], 0)); CUR[0] = name
def TX(): return 1 / CFG['dens']
def unit(a): a = np.asarray(a, float); return a / (np.linalg.norm(a) + 1e-15)
def model(p): p = np.asarray(p, float); return np.stack([p[..., 1], p[..., 0], -p[..., 2]], -1)
unmodel = model          # the same swap leads back
def _un(q): q = np.asarray(q, float); return np.stack([q[..., 1], q[..., 0], -q[..., 2]], -1)
unmodel = _un
BOXES, BONES, CUR, DATA = [], {}, [None], {}
def reset(): BOXES.clear(); BONES.clear(); CUR[0] = None; RAMP.clear(); GLOW.clear(); DATA.clear()
def bone(name, parent=None, pivot=None):
    """a part that moves by itself. pivot (u, v, w) = where it hangs or turns. parent: default the whole weapon"""
    if name in BONES: raise ValueError(f'bone {name} is there twice')
    root = next(iter(BONES), None); BONES[name] = dict(name=name, parent=parent or root, pivot=tuple(float(x) for x in (*(pivot or (0, 0, 0)), 0, 0)[:3])); return name
@contextlib.contextmanager
def on(name, parent=None, pivot=None):
    """everything built inside belongs to this bone (made here when it is new)"""
    if name not in BONES: bone(name, parent or CUR[0], pivot)
    old, CUR[0] = CUR[0], name
    try: yield name
    finally: CUR[0] = old
FACES = {'north': ((0, 0, -1), (-1, 0, 0), (0, -1, 0)), 'south': ((0, 0, 1), (1, 0, 0), (0, -1, 0)), 'east': ((1, 0, 0), (0, 0, -1), (0, -1, 0)), 'west': ((-1, 0, 0), (0, 0, 1), (0, -1, 0)), 'up': ((0, 1, 0), (1, 0, 0), (0, 0, 1)), 'down': ((0, -1, 0), (1, 0, 0), (0, 0, -1))}
LIGHT = unit([-.25, .8, .55])
class Q:
    """what a paint function gets: every texel of one face.
    u v w   place on the whole weapon (arrays)          x y   own place on the piece: along, across, 0 in the middle      lx ly   its length and width
    n       where the face looks (u, v, w)              light   -1 dark .. 1 lit, by where the face looks (one number)     t    0..1, place in the loop (live pieces)
    s       way along the body (blades, lofts: 0..1)     a     way round it 0..1        e    blades: 0 at the edge .. 1 at the back; plates: distance from the outline     edge_on  True on narrow sides"""
    def __init__(s, P, L, n, size, t, face):
        s.P = P; s.u, s.v, s.w = P[..., 0], P[..., 1], P[..., 2]; s.x, s.y, s.z = L[..., 0], L[..., 1], L[..., 2]; s.lx, s.ly, s.lz = (float(k) for k in size); s.n = n; s.t = t; s.face = face
        s.light = float(np.clip((np.array([n[0], n[1], abs(n[2])]) @ LIGHT - .45) * 1.9, -1, 1)); s.edge_on = abs(n[2]) < .35; s.shape = P.shape[:-1]; s.s = np.zeros(s.shape); s.a = np.zeros(s.shape); s.way = s.x + s.lx / 2; s.e = np.zeros(s.shape); s.back = n[2] < 0
    @property
    def rim(s): return np.minimum(s.lx / 2 - np.abs(s.x), s.ly / 2 - np.abs(s.y))          # distance from the border of the piece
    def full(s, k): return np.full(s.shape, float(k))
class Box:
    """c centre; a length axis; b width axis; size (length, width, depth)"""
    def __init__(s, name, c, a, b, size, paint, faces=None, live=False, grid=True, k=1., extra=None, bone=None, flat=False):
        s.name, s.c, s.size, s.bone = name, np.asarray(c, float), np.maximum(np.asarray(size, float), 0), bone or CUR[0]; s.paint = as_paint(paint); s.k = k; s.extra = extra; s.flat = flat
        if s.bone not in BONES: raise ValueError(f'{name}: no bone {s.bone}. Call weapon(...) first')
        s.warp = None; s.lift = np.zeros(3); s.faces, s.live, s.grid, s.id = faces, live, grid, len(BOXES); s.uv = {}; s.sw = size[0] > size[1]; s.turn(a, b); s.dim = np.array([size[0], size[1], size[2]] if s.sw else [size[1], size[0], size[2]], float); BOXES.append(s)
    def turn(s, a, b): a = unit(a); b = np.asarray(b, float); b = unit(b - a * (a @ b)); s.a, s.b = a, b; Y, X = (model(b), model(a)) if s.sw else (model(a), model(b)); s.R = np.stack([X, Y, np.cross(X, Y)], 1)
    def euler(s):
        R = s.R
        if abs(R[2, 0]) > .999999: return [math.degrees(math.atan2(-R[0, 1] * np.sign(R[2, 0]), R[1, 1])), -90. * np.sign(R[2, 0]), 0.]
        return [math.degrees(math.atan2(R[2, 1], R[2, 2])), math.degrees(math.asin(max(-1, min(1, -R[2, 0])))), math.degrees(math.atan2(R[1, 0], R[0, 0]))]
    def normal(s, f): return unit(unmodel(s.R @ np.array(FACES[f][0], float)))
    def visible(s):
        out = []
        for f, (n, r, d) in FACES.items():
            ax = [i for i in range(3) if n[i]][0]
            if min(s.dim[i] for i in range(3) if i != ax) > 1e-6 and not (s.faces and f not in s.faces): out.append(f)
        return out
    def only(s, out):
        """keeps the one of the two large faces that looks along out"""
        s.faces = tuple(f for f in ('north', 'south') if s.normal(f) @ np.asarray(out, float) > 0); return s
    def layout(s, f):
        n, r, dn = map(np.array, FACES[f]); w = abs(r) @ s.dim; h = abs(dn) @ s.dim; D = CFG['dens'] * s.k; W, H = w * D, h * D; pu = pv = 0.
        if s.grid and np.allclose(np.abs(s.R).max(0), 1, atol=1e-6):          # straight pieces share one pixel grid
            corner = model(s.c - s.lift) + s.R @ (s.dim / 2 * n - r * w / 2 - dn * h / 2); R, E = s.R @ r, s.R @ dn; g = corner * D; pu = ((g @ np.abs(R)) * np.sign(R.sum())) % 1; pv = ((g @ np.abs(E)) * np.sign(E.sum())) % 1; pu = 0 if pu > 1 - 1e-4 or pu < 1e-4 else pu; pv = 0 if pv > 1 - 1e-4 or pv < 1e-4 else pv
        return W, H, pu, pv, max(1, math.ceil(W + pu - 1e-4)), max(1, math.ceil(H + pv - 1e-4))
    def picture(s, f, t=0.):
        n, r, dn = map(np.array, FACES[f]); w = abs(r) @ s.dim; h = abs(dn) @ s.dim; W, H, pu, pv, cw, ch = s.layout(f); D = CFG['dens'] * s.k
        x = np.clip(np.arange(cw) + .5 - pu, min(.02, W / 2), max(W - .02, W / 2)) / D; y = np.clip(np.arange(ch) + .5 - pv, min(.02, H / 2), max(H - .02, H / 2)) / D; X, Y = np.meshgrid(x, y); loc = s.dim / 2 * n + (X - w / 2)[..., None] * r + (Y - h / 2)[..., None] * dn
        P = unmodel(model(s.c - s.lift) + loc @ s.R.T); L = np.stack([loc[..., 0], loc[..., 1], loc[..., 2]] if s.sw else [loc[..., 1], loc[..., 0], loc[..., 2]], -1); nn = s.normal(f)
        if s.warp: P = s.warp(P)
        if s.flat and nn[2] < 0: nn = -nn                                     # both sides of a thin sheet share one picture, or they flicker
        q = Q(P, L, nn, s.size, t, f); q.box = s
        if s.extra: s.extra(q)
        o = np.asarray(s.paint(q))
        if o.shape[-1:] != (5,): raise ValueError(f'{s.name}: the paint function has to return ink(...), not {o.shape}')
        return np.array(np.broadcast_to(o, q.shape + (5,)), np.uint8)
# ------------------------------------------------------------------ colour
RAMP, GLOW = {}, {}
def hexc(h): return np.array([int(h[j:j + 2], 16) for j in (1, 3, 5)], float)
def ramp(name, *colours, glow=False):
    """colours from dark to light, 5 to 8 of them. Shift the hue: shadows cool, lights warm (or the other way round). glow: shines in the dark"""
    RAMP[name] = np.array([hexc(h) for h in colours]); GLOW[name] = glow
def ink(name, level, glow=None, alpha=255):
    """a picture out of a ramp: level 0 = darkest. Numbers between two steps are rounded: clear steps, no blur"""
    if name not in RAMP: raise ValueError(f'no ramp called {name}. There are: {", ".join(RAMP)}')
    r = RAMP[name]; i = np.clip(np.rint(np.asarray(level, float)), 0, len(r) - 1).astype(int); o = np.zeros(i.shape + (5,), np.uint8); o[..., :3] = r[i]; o[..., 3] = np.asarray(alpha); g = GLOW[name] if glow is None else glow; o[..., 4] = np.where(np.asarray(g), 255, 0); return o
def rgb(c, glow=False, alpha=255): c = np.asarray(c, float); o = np.zeros(c.shape[:-1] + (5,), np.uint8); o[..., :3] = np.rint(np.clip(c, 0, 255)); o[..., 3] = alpha; o[..., 4] = np.where(np.asarray(glow), 255, 0); return o
def put(under, mask, over): return np.where(np.asarray(mask)[..., None], over, under).astype(np.uint8)          # over where the mask is
def hole(o, mask): return np.where(np.asarray(mask)[..., None], 0, o).astype(np.uint8)                          # nothing where the mask is
def tint(o, colour, strength, steps=5, glow=None):
    """light of a colour falls on paint, in clear steps. strength 0..1; glow: from this strength on it shines"""
    q = np.floor(np.clip(strength, 0, 1) * steps + .5) / steps; o = np.broadcast_to(o, np.broadcast_shapes(np.shape(o), q.shape + (5,))); r = o.copy(); r[..., :3] = np.rint(o[..., :3] * (1 - q[..., None]) + hexc(colour) * q[..., None])
    if glow is not None: r[..., 4] = np.where(q >= glow, 255, o[..., 4])
    return r
def px(x): return np.floor(np.asarray(x) * CFG['dens'] + 1e-3)          # units -> texel number
def rnd(*a): return (np.sin(sum(np.asarray(x) * y for x, y in zip(a, (12.9898, 78.233, 37.719, 4.581)))) * 43758.5453) % 1
def noise(x, y, seed=0):
    """soft patches, -1..1, one patch per unit: noise(q.u/8, q.v/3) gives patches 8 long and 3 high"""
    xi, yi = np.floor(x), np.floor(y); fx, fy = x - xi, y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); g = lambda a, b: rnd(a, b, seed) * 2 - 1
    return (g(xi, yi) * (1 - fx) + g(xi + 1, yi) * fx) * (1 - fy) + (g(xi, yi + 1) * (1 - fx) + g(xi + 1, yi + 1) * fx) * fy
def drift(x, y, t, du, dv, seed=0):
    """noise that flows by du, dv per loop and closes without a seam"""
    s = w = 0
    for i in range(3): p = (t + i / 3) % 1; a = 1 - abs(2 * p - 1); s = s + a * (.65 * noise(x - du * p, y - dv * p, seed + i * 31) + .35 * noise(2.1 * (x - du * p), 2.1 * (y - dv * p), seed + 9 + i * 31)); w += a
    return s / w * 1.35
def ease(x): x = np.clip(x, 0, 1); return x * x * (3 - 2 * x)
def near(q, pts, closed=False):
    """(distance to a line drawn on the weapon in u, v; way along it; side)"""
    p = np.asarray(pts, float); p = np.r_[p, p[:1]] if closed else p; return line_dist(q.u, q.v, p)
def as_paint(p):
    if isinstance(p, str): from .paint import metal; return metal(p)
    if not callable(p): raise ValueError('paint has to be a function of q, or the name of a ramp')
    return p
# ------------------------------------------------------------------ pieces
def _shared(a, b):
    """area that two convex outlines in a plane share"""
    o = [tuple(p) for p in a]
    for i in range(len(b)):
        p, q = b[i - 1], b[i]; s = lambda z: (q[0] - p[0]) * (z[1] - p[1]) - (q[1] - p[1]) * (z[0] - p[0]); n = []
        for j in range(len(o)):
            x, y = o[j - 1], o[j]; sx, sy = s(x), s(y)
            if (sx >= 0) != (sy >= 0): t = sx / (sx - sy); n.append((x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t))
            if sy >= 0: n.append(y)
        o = n
        if len(o) < 3: return 0.
    return abs(sum(o[i - 1][0] * o[i][1] - o[i][0] * o[i - 1][1] for i in range(len(o)))) / 2
def part(gap=.02):
    """two faces in one plane flicker in the game: the smaller one comes forward by a hair, which nobody sees"""
    planes = {}
    for b in BOXES:
        for f in b.visible():
            n, r, d = (b.R @ np.array(x, float) for x in FACES[f]); w, h = (np.abs(np.array(x)) @ b.dim / 2 for x in FACES[f][1:]); i = [k for k in range(3) if FACES[f][0][k]][0]
            if w * h > .1: planes.setdefault(tuple(np.rint(n * 50).astype(int)), []).append((b, n, r, d, w, h, model(b.c) + n * b.dim[i] / 2))
    for F in planes.values():
        if len(F) < 2: continue
        C = np.array([f[6] for f in F]); far = C @ F[0][1]; reach = np.array([math.hypot(f[4], f[5]) for f in F]); near_ = np.triu(np.abs(far[:, None] - far) < .3, 1) & (np.linalg.norm(C[:, None] - C[None], axis=-1) < reach[:, None] + reach)
        for i, j in zip(*np.nonzero(near_)):
            (A, n, r, d, w, h, _), (B, m, r2, d2, w2, h2, _) = F[i], F[j]
            if A is B or n @ m < .99999: continue
            ca, cb = C[i] + model(A.lift), C[j] + model(B.lift)
            if abs((cb - ca) @ n) > .01: continue
            q = [(x * w, y * h) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]; z = [cb - ca + r2 * x * w2 + d2 * y * h2 for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]; z = [(float(v @ r), float(v @ d)) for v in z]
            if sum(z[k - 1][0] * z[k][1] - z[k][0] * z[k - 1][1] for k in range(4)) < 0: z = z[::-1]
            if _shared(z, q) < .3: continue
            S = A if w * h < w2 * h2 else B; v = unmodel(n) * gap; S.lift = S.lift + v; S.c = S.c + v
def _grid(lo, hi, g, d): s = 1 / d; return np.floor((lo + g) / s + 1e-6) * s - g, np.ceil((hi + g) / s - 1e-6) * s - g
def facet(name, pts, paint, out=None, along=(1, 0, 0), grow=.4, live=False, k=1., extra=None, both=False):
    """a flat drawn piece through 3D corner points (u, v, w), cut to its outline by the texture. out = the way it looks; both: seen from both sides"""
    p = np.array(pts, float); o = p.mean(0); nn = np.linalg.svd(p - o)[2][2]; nn = nn * (1 if nn @ np.asarray(out if out is not None else (0, 0, 1), float) >= 0 else -1); a = np.asarray(along, float); a = a - nn * (a @ nn); a = unit(a) if np.linalg.norm(a) > 1e-3 else unit(np.cross(nn, [0.3, 1, 0.2])); b = np.cross(nn, a)
    q = np.c_[(p - o) @ a, (p - o) @ b]; D = CFG['dens'] * k; pg = poly(q).grow(grow / D); lo, hi = _grid(np.array(pg.bounds[:2]), np.array(pg.bounds[2:]), np.array([o @ a, o @ b]), D); c = o + a * (lo[0] + hi[0]) / 2 + b * (lo[1] + hi[1]) / 2; pa = as_paint(paint)
    def f(q): z = np.stack([q.x + (lo[0] + hi[0]) / 2, (q.y + (lo[1] + hi[1]) / 2)], -1); return hole(pa(q), ~pg.has(z[..., 0], z[..., 1]))
    bx = Box(name, c, a, b, (hi[0] - lo[0], hi[1] - lo[1], 0), f, faces=('north', 'south'), live=live, grid=False, k=k, extra=extra, flat=both); bx.b = b
    if not both: bx.only(nn)
    return bx
def box(name, c, size, paint, a=(1, 0, 0), b=(0, 1, 0), **k): return Box(name, c, a, b, size, paint, **k)
def bar(name, p, q, width, depth, paint, out=(0, 0, 1), up=None, **k):
    """a slim solid strip from p to q. out = the way its face looks; up = how far it stands above that line (default: half its depth)"""
    p, q = np.array((*p, 0)[:3], float), np.array((*q, 0)[:3], float); d = unit(q - p); o = np.array(out, float); o = o - d * (o @ d); o = unit(o) if np.linalg.norm(o) > 1e-3 else unit(np.cross(d, [0, .3, 1])); k.setdefault('grid', False)
    return Box(name, (p + q) / 2 - o * (0 if up is None else depth / 2 - up), d, np.cross(o, d), (np.linalg.norm(q - p) + .05, width, depth), paint, **k)
def _line3(c): c = np.asarray(c, float); return np.c_[c, np.zeros(len(c))] if c.shape[1] == 2 else c
def rail(name, line, width, depth, paint, tol=.12, side=0, out=(0, 0, 1), taper=None, closed=False, **k):
    """strips along a curve in the picture, joints closed. side +1: lies left of the line, -1 right, 0 on it. taper(t 0..1) -> factor"""
    c = np.asarray(line, float)[:, :2]; w = _line3(line)[:, 2]; c = np.r_[c, c[:1]] if closed else c; p = simplify(c, tol) if tol else c; n = len(p) - 1; L = [np.hypot(*(p[i + 1] - p[i])) for i in range(n)]; tot = sum(L); s = 0; out_ = []
    for i in range(n):
        if L[i] < 1e-6: continue
        d = (p[i + 1] - p[i]) / L[i]; nr = np.array([-d[1], d[0]]); tm = (s + L[i] / 2) / tot; f = taper(tm) if taper else 1; b = width * f; e = [0, 0]
        for j, q in enumerate((i - 1, i + 1)):
            if closed: q %= n
            if 0 <= q < n and L[q] > 1e-6:
                d2 = (p[q + 1] - p[q]) / L[q]; cr = (d2[0] * d[1] - d2[1] * d[0]) if j == 0 else (d[0] * d2[1] - d[1] * d2[0]); an = abs(math.asin(max(-1, min(1, cr))))
                if side == 0: e[j] = b / 2 * math.tan(an / 2)
                elif cr * side < 0: e[j] = b * math.tan(an / 2)
        m = (p[i] + p[i + 1]) / 2 + d * (e[1] - e[0]) / 2 + nr * side * b / 2; dp = depth(tm) if callable(depth) else depth; ww = float(np.interp(tm, np.linspace(0, 1, len(w)), w))
        def ex(q, s0=s + L[i] / 2 + (e[1] - e[0]) / 2, tot=tot): q.s = (s0 + q.x) / tot; q.way = s0 + q.x
        out_.append(Box(f'{name}_{i + 1}', [m[0], m[1], ww], [d[0], d[1], 0], [nr[0], nr[1], 0], (L[i] + e[0] + e[1], b, dp + (i % 2) * .03), paint, grid=False, extra=ex, **k)); s += L[i]
    return out_
def sheet(name, shape, paint, at=(0, 0, 0), normal=(0, 0, 1), along=(1, 0, 0), live=False, k=1., cut=True):
    """a thin drawn sheet, seen from both sides: effects, leaves, feathers, cloth. shape = Shape or corner points in u, v (its own place when normal and along are as given), or (length, width) round at"""
    nn = unit(normal); a = np.asarray(along, float); a = unit(a - nn * (a @ nn)); b = np.cross(nn, a); at = np.asarray((*at, 0)[:3], float)
    if not isinstance(shape, Shape) and np.ndim(shape) == 1: l, h = shape; shape = rect(-l / 2, -h / 2, l / 2, h / 2)
    sh = shape if isinstance(shape, Shape) else poly(shape); D = CFG['dens'] * k; lo, hi = _grid(np.array(sh.bounds[:2]), np.array(sh.bounds[2:]), np.array([at @ a, at @ b]), D); m = (lo + hi) / 2; pa = as_paint(paint)
    def ex(q): q.x = q.x + m[0]; q.y = q.y + m[1]; q.e = sh.sdf(q.x, q.y)
    def f(q): o = pa(q); return hole(o, q.e < 0) if cut else o
    return Box(name, at + a * m[0] + b * m[1], a, b, (hi[0] - lo[0], hi[1] - lo[1], 0), f, faces=('north', 'south'), live=live, grid=False, k=k, extra=ex, flat=True)
def plate(name, shape, thick, paint, rim=None, rw=.5, w=0, tol=.12, step=.12, live=False, k=1., back=True):
    """a flat piece with thickness: the drawing on both faces, a solid rim of strips round it (no stair steps). q.e = distance from the outline"""
    sh = shape if isinstance(shape, Shape) else poly(shape); pts = sh.pts if sh.pts is not None else outline(sh); pa = as_paint(paint)
    def ex(q): q.e = sh.sdf(q.u, q.v)
    for sg in ((1, -1) if back else (1,)):
        b = facet(f'{name}_{"f" if sg > 0 else "b"}', [(x, y, w + sg * thick / 2) for x, y in pts], lambda q: hole(pa(q), q.e < .02), out=(0, 0, sg), grow=0, live=live, k=k, extra=ex)
    if rim is not None:
        a = np.sum(pts[:, 0] * np.roll(pts[:, 1], -1) - np.roll(pts[:, 0], -1) * pts[:, 1]); pts = pts if a > 0 else pts[::-1]
        rail(name + '_rim', np.c_[pts, np.full(len(pts), w)], rw, thick + step, rim, tol=tol, side=1, closed=True)
def outline(sh, n=160):
    """the outline of a joined or cut shape, found on a fine grid (one closed line, the longest)"""
    b = sh.bounds; h = max(b[2] - b[0], b[3] - b[1]) / n; U, V = np.meshgrid(np.arange(b[0] - 2 * h, b[2] + 3 * h, h), np.arange(b[1] - 2 * h, b[3] + 3 * h, h)); S = sh.sdf(U, V); seg = {}
    for j in range(S.shape[0] - 1):
        for i in np.nonzero(np.abs(np.sign(S[j, :-1]) + np.sign(S[j, 1:]) + np.sign(S[j + 1, :-1]) + np.sign(S[j + 1, 1:])) < 4)[0]:
            q = [(0, 0), (1, 0), (1, 1), (0, 1)]; e = []
            for c in range(4):
                (x0, y0), (x1, y1) = q[c], q[(c + 1) % 4]; a, d = S[j + y0, i + x0], S[j + y1, i + x1]
                if (a >= 0) != (d >= 0): t = a / (a - d); key = tuple(sorted(((i + x0, j + y0), (i + x1, j + y1)))); e.append((key, (U[0, 0] + h * (i + x0 + t * (x1 - x0)), V[0, 0] + h * (j + y0 + t * (y1 - y0)))))
            for a, d in zip(e[::2], e[1::2]): seg.setdefault(a[0], []).append((d[0], a[1])); seg.setdefault(d[0], []).append((a[0], d[1]))
    best = []; seen = set()
    for k0 in seg:
        if k0 in seen: continue
        line, k, last = [], k0, None
        while k not in seen: seen.add(k); nx = [z for z in seg[k] if z[0] != last] or seg[k]; line.append(nx[0][1]); last, k = k, nx[0][0]
        if len(line) > len(best): best = line
    return simplify(np.array(best + best[:1]), h * .35)[:-1]
def inset(pts, d):
    """an outline moved inwards by d, point by point"""
    p = np.asarray(pts, float)[:, :2]; area = np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]); s = 1 if area > 0 else -1; o = []
    for i in range(len(p)):
        a, b = unit(p[i] - p[i - 1]), unit(p[(i + 1) % len(p)] - p[i]); n1, n2 = np.array([-a[1], a[0]]) * s, np.array([-b[1], b[0]]) * s; m = unit(n1 + n2); o.append(p[i] + m * d / max(.45, m @ n1))
    return np.array(o)
def _inside(p, o):
    """every corner of p inside o, and no side of it turned round"""
    d = lambda z: np.roll(z, -1, 0) - z; a, b = d(o), d(p); return bool((np.sum(a * b, 1) > -.8 * np.hypot(*a.T)).all() and (poly(o).sdf(p[:, 0], p[:, 1]) > -.05).all())
def deepest(o, most):
    """how far this outline can shrink inwards"""
    lo, hi = 0., float(most)
    for _ in range(9): m = (lo + hi) / 2; lo, hi = (m, hi) if _inside(inset(o, m), o) else (lo, m)
    return math.floor(lo * 10) / 10
def carve(name, outline_, levels, paint, rim=None, rw=.4, top=None, back=True, w=0, centre=None, grow=.45, live=False, k=1., crease=None):
    """a body carved from the front, like a skull, an axe head, a shield: rings of corners, each further in and higher, joined by flat cut faces. The back is its mirror image.
    levels = [(0, half depth at the outline), (inset, half depth), ...]; an inset between 0 and 1 written as 's.7' scales towards the centre instead. top = paint of the last, flat face. crease = ramp or paint for slim strips on the ridges"""
    outline_ = simplify(outline(outline_), .15) if isinstance(outline_, Shape) else outline_; o = np.asarray(outline_, float)[:, :2]; o = simplify(np.r_[o, o[:1]], .12)[:-1] if len(o) > 24 else o; c = np.asarray(centre if centre is not None else o.mean(0), float); R = [(c + (o - c) * float(l[1:]) if isinstance(l, str) else inset(o, l) if np.ndim(l) == 0 else np.asarray(l, float), z) for l, z in levels]; n = len(o); sh = poly(o)
    for l, (p, _) in zip(levels, R): np.ndim(l[0]) == 0 and not isinstance(l[0], str) and not _inside(p, o) and print(f"{name}: {l[0]} inwards is deeper than its narrowest part, so pieces stick out. {deepest(o, l[0]):.1f} is the most, or 's.6' (shrinks to the middle)")
    def ex(q): q.e = sh.sdf(q.u, q.v)
    for sg in ((1, -1) if back else (1,)):
        f = 'f' if sg > 0 else 'b'
        for j, ((A, za), (B, zb)) in enumerate(zip(R[:-1], R[1:])):
            for i in range(n):
                q = [(*A[i], w + sg * za), (*A[(i + 1) % n], w + sg * za), (*B[(i + 1) % n], w + sg * zb), (*B[i], w + sg * zb)]; q = [x for m, x in enumerate(q) if all(np.linalg.norm(np.subtract(x, y)) > .05 for y in q[:m])]
                if len(q) < 3: continue
                mid = np.mean(q, 0); out = np.array([mid[0] - c[0], mid[1] - c[1], sg * 1.5]); parts = [q] if len(q) == 3 or _flat(q) else [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]
                for h, z in enumerate(parts): nn = np.cross(np.subtract(z[1], z[0]), np.subtract(z[2], z[0])); nn = nn * np.sign(nn[2] * sg) if abs(nn[2]) > 1e-6 else out; facet(f'{name}{f}_{j + 1}_{i + 1}{"ab"[h] if len(parts) > 1 else ""}', z, paint, out=nn, grow=grow, live=live, k=k, extra=ex)
            if crease is not None:
                for i in range(n): a, b = (*B[i], w + sg * zb), (*B[(i + 1) % n], w + sg * zb); np.linalg.norm(np.subtract(a, b)) > .3 and bar(f'{name}{f}_c{j + 1}_{i + 1}', a, b, .25, .25, crease, out=(0, 0, sg), up=.06)
        if len(R[-1][0]) > 2 and np.ptp(R[-1][0], 0).max() > .3: facet(f'{name}{f}_top', [(*x, w + sg * R[-1][1]) for x in R[-1][0]], top or paint, out=(0, 0, sg), grow=grow, live=live, k=k, extra=ex)
    if rim is not None: a = np.sum(o[:, 0] * np.roll(o[:, 1], -1) - np.roll(o[:, 0], -1) * o[:, 1]); p = o if a > 0 else o[::-1]; rail(name + '_rim', np.c_[p, np.full(len(p), w)], rw, 2 * R[0][1] + .14, rim, tol=.05, side=1, closed=True)
def _flat(q, tol=.06): q = np.array(q, float); n = np.cross(q[1] - q[0], q[2] - q[0]); return np.linalg.norm(n) < 1e-9 or abs((q[3] - q[0]) @ n) / np.linalg.norm(n) < tol
def blade(name, edge, back, bevel, flat=None, ridge=.42, thick=2.2, rim='', spine=None, double=False, cuts=9, back_thick=.5, live=False, k=1., tip_sharp=.35, nicks=None):
    """a blade with real cut faces. edge, back = lines from the root to the SAME tip point (smooth through the points given). ridge = where its thickest line lies, 0 edge .. 1 back, number or function of the way.
    bevel = paint between edge and ridge, flat = between ridge and back. rim = paint of the cutting edge, spine = of the back (double: another edge). nicks = a Shape that is cut out of it, sharp as drawn: broken teeth, notches. In the paint q.s = 0 root .. 1 tip, q.e = 0 edge .. 1 back"""
    E0, B0 = [np.asarray(x, float)[:, :2] for x in (edge, back)]; E, B = [curve(x, .25) if len(x) > 2 else np.linspace(x[0], x[1], 60) for x in (E0, B0)]
    if np.linalg.norm(E[-1] - B[-1]) > .6: raise ValueError(f'{name}: edge and back have to end at the same tip')
    t = np.linspace(0, 1, cuts + 1)**.92; t = np.sort(np.r_[t[:-1], .5 * (t[-2] + 1), 1]); P, S = along(E, t), along(B, t); r = np.array([ridge(x) if callable(ridge) else ridge for x in t])[:, None]; C = P + (S - P) * r; wd = np.linalg.norm(S - P, axis=1); h = thick / 2 * np.sqrt(np.clip(wd / wd.max(), 0, 1)) * (1 - .25 * t); h[-1] = .1; eh = np.full(len(t), .1); bh = eh if double else np.minimum(back_thick, h * .9); Lb = np.hypot(*np.diff(E, axis=0).T).sum()
    flat = flat or bevel; spine = spine or rim or flat; rim = rim or bevel
    if nicks is not None: cut = lambda p: (lambda pa: lambda q: hole(pa(q), nicks.has(q.u, q.v)))(as_paint(p)); bevel, flat, spine, rim = map(cut, (bevel, flat, spine, rim))
    def ex(q): d, a, _ = line_dist(q.u, q.v, E); g, _, _ = line_dist(q.u, q.v, B); q.s = a / Lb; q.e = d / (d + g + 1e-6); q.d = d
    z = lambda p, w: (p[0], p[1], w)
    for i in range(len(t) - 1):
        ad = (*(C[i + 1] - C[i]), 0)
        for sg in (1, -1):
            f = 'f' if sg > 0 else 'b'
            for part, X, xh, pa in (('bevel', P, eh, bevel), ('flat', S, bh, flat)):
                q = [z(X[i], sg * xh[i]), z(X[i + 1], sg * xh[i + 1]), z(C[i + 1], sg * h[i + 1]), z(C[i], sg * h[i])]; q = [x for m, x in enumerate(q) if all(np.linalg.norm(np.subtract(x, y)) > .08 for y in q[:m])]
                if len(q) >= 3: facet(f'{name}_{part}_{i + 1}{f}', q, pa, out=(0, 0, sg), along=ad, grow=.5, live=live, k=k, extra=ex)
            if h[i] > .3: bar(f'{name}_ridge_{i + 1}{f}', z(C[i], sg * h[i]), z(C[i + 1], sg * h[i + 1]), .22, .22, _level(flat, +.8), out=(0, 0, sg), up=.05, extra=ex)
        for part, X, pa, dp in (('edge', P, rim, .42), ('back', S, rim if double else spine, 2 * max(bh[i], bh[i + 1]) + .12 if not double else .42)):
            d = unit(X[i + 1] - X[i]); o = np.array([-d[1], d[0]]); o = o * (1 if o @ (X[i] - C[i] + X[i + 1] - C[i + 1]) > 0 else -1); bar(f'{name}_{part}_{i + 1}', z(X[i], 0), z(X[i + 1], 0), dp, .36, pa, out=(*o, 0), up=.06, extra=ex)
def _level(p, d):
    """the same paint for a strip on a ridge, seen as if it looked up"""
    pa = as_paint(p)
    def f(q): q.light = min(1, q.light + .5); return pa(q)
    return f
def _frames(c):
    """a pair of cross axes for every point of a line, without twisting"""
    c = np.asarray(c, float); T = [unit(c[min(i + 1, len(c) - 1)] - c[max(i - 1, 0)]) for i in range(len(c))]; e = np.array([0, 1., 0]) - T[0] * T[0][1]; e = unit(e) if np.linalg.norm(e) > .1 else unit(np.cross(T[0], [0, 0, 1.])); o = []
    for d in T: e = unit(e - d * (e @ d)); o.append((e, np.cross(d, e)))
    return T, o
def loft(name, line, r, paint, sides=6, r2=None, rot=None, caps=(True, True), rings=None, ridge=None, live=False, k=1., grow=.4):
    """a body along a line of 3D points, each ring with its own radius: horns, necks, tentacles, handles, drops. r = number, list (one per point) or function of the way 0..1; r2 = radius across (towards the viewer), default the same.
    rings = number of cuts when the line is a smooth curve (default: the points as given). ridge = paint for slim strips on the long edges. In the paint q.s = way 0..1, q.a = round it 0..1 (0 = up), q.way in units, q.r = radius there"""
    c = _line3(line); c = along(curve(c, .2), np.linspace(0, 1, rings + 1)) if rings else c; n = len(c); d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))]; t = d / d[-1]; val = lambda x: np.array([x(y) for y in t]) if callable(x) else np.full(n, float(x)) if np.ndim(x) == 0 else np.interp(t, np.linspace(0, 1, len(x)), x) if len(x) != n else np.asarray(x, float)
    R1, R2 = val(r), val(r if r2 is None else r2); R1, R2 = np.maximum(R1, .02), np.maximum(R2, .02); T, F = _frames(c); rot = math.pi / sides if rot is None else math.radians(rot); an = [2 * math.pi * i / sides + rot for i in range(sides)]; V = [[c[j] + F[j][0] * R1[j] * math.cos(a) + F[j][1] * R2[j] * math.sin(a) for a in an] for j in range(n)]
    for j in range(n - 1):
        m = (c[j] + c[j + 1]) / 2; ax = unit(c[j + 1] - c[j]); ln = d[j + 1] - d[j]
        def ex(q, j=j, ax=ax, ln=ln): z = q.P - c[j]; h = np.clip(z @ ax / ln, 0, 1); q.way = d[j] + h * ln; q.s = q.way / d[-1]; y, x = z @ F[j][1] / max(R2[j], .05), z @ F[j][0] / max(R1[j], .05); q.a = (np.arctan2(y, x) / (2 * math.pi)) % 1; q.r = R1[j] + (R1[j + 1] - R1[j]) * h
        for i in range(sides):
            q = [V[j][i], V[j][(i + 1) % sides], V[j + 1][(i + 1) % sides], V[j + 1][i]]; q = [x for h, x in enumerate(q) if all(np.linalg.norm(x - y) > .06 for y in q[:h])]
            if len(q) >= 3: facet(f'{name}_{j + 1}_{i + 1}', q, paint, out=np.mean(q, 0) - m, along=ax, grow=grow, live=live, k=k, extra=ex)
            if ridge is not None and np.linalg.norm(V[j][i] - V[j + 1][i]) > .2: bar(f'{name}_r{j + 1}_{i + 1}', V[j][i], V[j + 1][i], .22, .22, ridge, out=(V[j][i] + V[j + 1][i]) / 2 - m, up=.05, extra=ex)
    for e, (o, j) in enumerate(zip(caps, (0, n - 1))):
        if o and R1[j] > .15:
            def ex2(q, j=j): q.way = q.full(d[j]); q.s = q.full(t[j]); q.a = (np.arctan2((q.P - c[j]) @ F[j][1], (q.P - c[j]) @ F[j][0]) / (2 * math.pi)) % 1; q.r = np.linalg.norm(q.P - c[j], axis=-1); q.cap = True
            facet(f'{name}_cap{e + 1}', V[j], paint, out=T[j] * (1 if e else -1), along=F[j][0], grow=.2, k=k, extra=ex2)
def turned(name, profile, paint, sides=8, v=0, w=0, flat=1., rot=None, caps=(True, True), live=False, k=1.):
    """a turned piece on the weapon's own axis: profile = [(u, r), ...]. Grips, rings, pommels, ferrules. flat < 1: thinner towards the viewer. q.s, q.a, q.way as in loft"""
    p = np.array(profile, float); u0, L = p[0, 0], p[-1, 0] - p[0, 0]; m = sides // 2
    for j, ((a, ra), (b, rb)) in enumerate(zip(p[:-1], p[1:])):
        if b - a < .02: continue
        if abs(ra - rb) < .02 and sides % 2 == 0 and flat == 1:
            def ex(q): q.way = q.u - u0; q.s = q.way / L; q.a = (np.arctan2((q.w - w) / flat, q.v - v) / (2 * math.pi)) % 1; q.r = ra; q.cap = abs(q.n[0]) > .7
            for i in range(m):
                t = math.pi * i / m + (0 if rot is None else math.radians(rot)); B = np.array([0, math.cos(t), math.sin(t) * flat]); D = np.array([0, -math.sin(t), math.cos(t) * flat]); wd = 2 * ra * math.tan(math.pi / 2 / m) * np.linalg.norm(B); dp = 2 * ra * np.linalg.norm(D)
                Box(f'{name}_{j + 1}{"abcdefgh"[i]}', ((a + b) / 2, v, w), (1, 0, 0), B, (b - a + i * .02, wd, dp), paint, grid=False, live=live, k=k, extra=ex, faces=('north', 'south') + (('east', 'west') if b - a + i * .02 > wd else ('up', 'down')))
        else: n0 = len(BOXES); loft(f'{name}_{j + 1}', [(a, v, w), (b, v, w)], [ra, rb], paint, sides=sides, r2=[ra * flat, rb * flat], rot=(180 / sides if rot is None else rot), caps=(caps[0] and j == 0, caps[1] and j == len(p) - 2), live=live, k=k); [setattr(x, 'extra', _shift(x.extra, a - u0, L)) for x in BOXES[n0:]]
def _shift(ex, a, L):
    def f(q): ex(q); q.way = q.way + a; q.s = q.way / L
    return f
def ring(name, c, r, width, depth, paint, rim=None, rw=.35, a0=0, a1=360, n=None, axis=(0, 0, 1), live=False, k=1.):
    """a flat ring or arc round c (radius r = its middle line): the face is ONE drawing, the borders slim strips, so it has no brick look. axis = the way it looks. q.a = degrees, q.r = distance from c"""
    n = n or max(10, int(abs(a1 - a0) / 360 * (14 + r * 1.2))); i0 = len(BOXES); full = abs(a1 - a0) >= 359.9; r0, r1 = r - width / 2, r + width / 2; pa = as_paint(paint); lim = [arc(0, 0, r1, a0, a1, n + 1), arc(0, 0, r0, a0, a1, n + 1)]; C = np.array((*c, 0)[:3], float)
    def ex(q): q.r = np.hypot(q.u, q.v); q.a = np.degrees(np.arctan2(q.v, q.u)) % 360; q.e = np.minimum(q.r - r0, r1 - q.r)
    def f(q): on_ = (q.e >= -.02) & (full | (((q.a - min(a0, a1)) % 360) <= abs(a1 - a0))); return hole(pa(q), ~on_)
    hw = r1 / math.cos(math.pi / n); parts = [(x, y) for x in (-1, 1) for y in (-1, 1)] if r > 5 else [(0, 0)]; h = math.ceil(hw * CFG['dens'] * k) / CFG['dens'] / k
    for sg in (1, -1):
        for x, y in parts:
            if not full:
                g = np.radians(np.linspace(a0, a1, 60)); z = np.c_[np.cos(g), np.sin(g)] * r
                if x and not ((z[:, 0] * x > -width) & (z[:, 1] * y > -width)).any(): continue
            b = Box(f'{name}_{"f" if sg > 0 else "b"}{x}{y}', (x * h / 2, y * h / 2, sg * depth / 2), (1, 0, 0), (0, 1, 0), ((h, h, 0) if x else (2 * h, 2 * h, 0)), f, faces=('north', 'south'), live=live, k=k, extra=ex); b.only((0, 0, sg))
    for j, (L, sd) in enumerate(zip(lim, (1, -1))): rail(f'{name}_rim{j + 1}', L, rw, depth + .1, rim if rim is not None else paint, tol=0, side=sd if a1 > a0 else -sd)
    M = frame(axis); place(i0, M, (0, 0, 0), C, keep=False)
    def whole(old):                                                          # measured round its own centre, painted in the place on the weapon
        def ex3(q): old and old(q); q.u, q.v, q.w = np.moveaxis(np.stack([q.u, q.v, q.w], -1) @ M.T + C, -1, 0)
        return ex3
    for b in BOXES[i0:]: b.extra = whole(b.extra)
def frame(n, up=(0, 1, 0)):
    """turn that brings the drawing's face from the viewer to n"""
    n = unit(n); v = np.asarray(up, float); v = v - n * (v @ n); v = unit(v) if np.linalg.norm(v) > 1e-3 else unit(np.cross(n, [1, 0, 0])); return np.stack([np.cross(v, n), v, n], 1)
def rot(axis, deg): a = unit(axis); t = math.radians(deg); K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]]); return np.eye(3) + math.sin(t) * K + (1 - math.cos(t)) * K @ K
def place(i0, M, piv=(0, 0, 0), move=(0, 0, 0), keep=True):
    M, piv, move = np.asarray(M, float), np.asarray(piv, float), np.asarray(move, float)
    for b in BOXES[i0:]:
        b.c = piv + M @ (b.c - piv) + move; b.turn(M @ b.a, M @ b.b); old = b.warp; b.warp = (lambda P, old=old: (lambda Z: old(Z) if old else Z)((P - move - piv) @ M + piv))
@contextlib.contextmanager
def turned_by(axis, deg, pivot=(0, 0, 0), move=(0, 0, 0)):
    """what is built inside is turned about the axis through pivot, then moved. Its paint keeps the place it was drawn in"""
    i0 = len(BOXES); yield; place(i0, rot(axis, deg), (*pivot, 0)[:3], (*move, 0)[:3])
def ball(name, c, r, paint, sides=8, rings=5, **k):
    a = np.linspace(-90, 90, rings + 1); loft(name, [(c[0] + r * math.sin(math.radians(x)), c[1], (*c, 0)[2]) for x in a], [max(.05, r * math.cos(math.radians(x))) for x in a], paint, sides=sides, caps=(False, False), **k)
def ribbon(name, pts, width, paint, parts=6, parent=None, wave=.8, w=0, phase=0., end='cut', k=1.):
    """a band of cloth or a cord: one bone per part, each hanging from the one before. Its drawing runs on over the joints (q.way, q.s). Gives back the bone names for motion. end: 'cut' slanted, 'fork', 'flat'"""
    c = curve(pts, .2)[:, :2]; f = np.linspace(0, 1, parts + 1); z = along(c, f); q = [np.array([*z[i], w + wave * math.sin(t * 7 + phase) * min(1, t * 3)]) for i, t in enumerate(f)]; L = [np.linalg.norm(q[i + 1] - q[i]) for i in range(parts)]; tot = sum(L); s = 0; par = parent or CUR[0]; names = []; pa = as_paint(paint)
    for i in range(parts):
        bn = f'{name}_{i + 1}'; bone(bn, par, tuple(q[i])); par = bn; names.append(bn); a = (q[i + 1] - q[i]) / L[i]; nr = unit([-a[1], a[0], 0]); wd = width((i + .5) / parts) if callable(width) else width; e = [.03, .03]
        for j, m in enumerate((i - 1, i + 1)):
            if 0 <= m < parts: d2 = (q[m + 1] - q[m]) / L[m]; e[j] = wd / 2 * math.tan(math.acos(max(-1, min(1, a @ d2))) / 2) + .03
        def ex(Q_, s0=s + L[i] / 2 + (e[1] - e[0]) / 2): Q_.way = s0 + Q_.x; Q_.s = Q_.way / tot
        def g(Q_, last=i == parts - 1):
            o = pa(Q_)
            if last and end != 'flat': h = np.abs(Q_.y) / Q_.ly * 2 if end == 'fork' else Q_.y / Q_.ly + .5; o = hole(o, (Q_.lx / 2 - Q_.x) < (wd * .8 * (1 - h) if end == 'fork' else wd * .9 * h))
            return o
        Box(bn, (q[i] + q[i + 1]) / 2 + a * (e[1] - e[0]) / 2, a, nr, (L[i] + e[0] + e[1], wd, 0), g, faces=('north', 'south'), grid=False, extra=ex, bone=bn, flat=True, k=k); s += L[i]
    return names
def links(name, pts, size, paint, parent=None, k=2.):
    """a hanging chain: one bone per link, links turned crosswise. Gives back the bone names. size = length of a link"""
    c = _line3(curve(pts, .2)); tot = np.linalg.norm(np.diff(c, axis=0), axis=1).sum(); n = max(1, round(tot / size / .78)); p = along(c, np.linspace(0, 1, n + 1)); par = parent or CUR[0]; names = []; pa = as_paint(paint)
    def f(q): a, b = q.lx / 2, q.ly / 2; d = np.hypot(np.maximum(np.abs(q.x) - (a - b), 0), q.y); return hole(pa(q), (d > b) | (d < b * .48))
    for i in range(n):
        bn = f'{name}_{i + 1}'; bone(bn, par, tuple(p[i])); par = bn; names.append(bn); d = unit(p[i + 1] - p[i]); s = unit(np.cross(d, [0, 0, 1.])) if abs(d[2]) < .9 else np.array([0, 1., 0]); s = s if i % 2 == 0 else np.cross(d, s); m = (p[i] + p[i + 1]) / 2; th = size * .2
        for h in (1, -1): b = Box(f'{bn}{"ab"[h < 0]}', m + np.cross(d, s) * h * th / 2, d, s, (size, size * .58, 0), f, faces=('north', 'south'), grid=False, bone=bn, flat=True, k=k)
    return names
