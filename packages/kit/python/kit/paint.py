"""Materials: each gives back a paint function. Layers: take a picture and q, give back the picture with something drawn on it."""
import numpy as np, math
from .core import *
from .core import _un
def _mid(r, base): return (len(RAMP[r]) - 1) * .5 if base is None else base
def _around(q):
    """a pair of coordinates that runs on over the whole body, whatever it was built with"""
    return q.u * .9 + q.w * .35, q.v + q.w * .6
def steel(r, base=None, seed=0, patches=1.1, strokes=.5, light=.7, gleam=.8):
    """blade steel: broad quiet patches, slanted brush strokes, a few slanted gleams. Use a base about one step lower for the face that looks down"""
    def f(q):
        b = _mid(r, base); i = px(q.v) + np.floor(px(q.u) * .5); ln = 11 + 16 * rnd(i, seed); j = np.floor(px(q.u) / ln + rnd(i, 3, seed) * 9); m = rnd(i, j, seed); z = (q.u * .55 + q.v * 1.0 + seed * 7.3) / 23
        l = b + light * q.light + patches * noise(q.u / 13 + seed, q.v / 4.5, seed) + .45 * patches * noise(q.u / 5, q.v / 2.2, seed + 1) + strokes * np.where(m > .93, 1, np.where(m < .06, -1, 0)); h = (z + .13 * np.sin(z * 9)) % 1; l = l + gleam * np.where(h < .07, 1.0, np.where(h < .10, .5, 0)); return ink(r, l)
    return f
def metal(r, base=None, gain=1.5, wear=.7, seed=0, rim=.9):
    """fittings: lit by where the face looks, worn in soft patches, bright upper and dark lower border"""
    def f(q):
        b = _mid(r, base); x, y = _around(q); l = b + gain * q.light + wear * noise(x * .45, y * .5, seed); D = CFG['dens']
        l = l + np.where(rnd(np.floor(px(x + y) / 2), np.floor(px(x - y) / 9), seed) > .955, .9, 0)
        if rim and not hasattr(q, 'cap') and min(q.lx, q.ly) * D > 5: up = q.y * (1 if q.box.b @ np.array([-.3, 1, .2]) >= 0 else -1); l = l + np.where(q.ly / 2 - np.abs(q.y) < 1.05 / D, np.where(up > 0, rim, -rim), 0) * (q.ly * D > 5)
        return ink(r, l)
    return f
def leather(r, pitch=4.5, wire=None, seed=0, base=None, turns=1):
    """a strap wound round a grip (turned or loft). wire = ramp of a twisted wire in the groove"""
    def f(q):
        b = _mid(r, base); h = (q.way / pitch + q.a * turns) % 1; l = b + 1.1 * q.light + .9 * np.sin(np.clip(h / .9, 0, 1) * math.pi) - .5 + .6 * noise(q.way * .8, q.a * 9, seed); l = np.where(h > .88, 0, l); o = ink(r, l)
        if wire: w = h < .22; tw = ((q.way * 2.2 + q.a * 26) % 1) < .5; o = put(o, w, ink(wire, _mid(wire, None) + 1.3 * q.light + np.where(tw, .9, -.9) - (h > .18) * 1.2))
        return o
    return f
def crosswrap(r, under, pitch=6., width=.36, seed=0):
    """silk or cord wound crosswise over a grip, diamonds of the under ramp between"""
    def f(q):
        a = (q.a * 2) % 1; n = np.round(6.28 * np.mean(q.r) * .5 / pitch * 2) or 1; h1 = (q.way / pitch + a * n) % 1; h2 = (q.way / pitch - a * n) % 1; o = ink(under, _mid(under, None) + q.light + .8 * noise(q.way * 2, q.a * 20, seed))
        for h, k in ((h2, 0), (h1, 1)):
            on_ = np.abs(h - .5) < width / 1.25; e = np.abs(h - .5) / (width / 1.25); th = (px(q.way) + 2 * px(q.a * 12)) % 3 == 0; o = put(o, on_, ink(r, _mid(r, None) + 1.1 * q.light + .9 - 2.0 * (e > .74) + np.where(th, .5, -.2)))
        return o
    return f
def wood(r, base=None, seed=0, knots=True):
    def f(q):
        y = q.v * 1.0 + q.w * .8 if not q.a.any() else q.a * 11; x = q.way if q.a.any() else q.u; b = _mid(r, base); g = noise(x / 11, y * .9 + .5 * noise(x / 6, y / 3, seed), seed); l = b + 1.0 * q.light + 1.0 * np.sin(g * 9 + y * 1.4) * .7 + .5 * noise(x / 3, y * 3.5, seed + 2); l = np.where(np.abs(noise(x / 16, y * 1.7, seed + 5)) < .05, l - 1.4, l)
        if knots: k = noise(x / 7, y / 2.2, seed + 8); l = np.where(k > .78, l - 1.3, l)
        return ink(r, l)
    return f
def bone_(r, base=None, seed=0, pits=True):
    """bone, horn, tooth, ivory"""
    def f(q):
        x, y = _around(q); l = _mid(r, base) + 1.5 * q.light + .7 * noise(x / 4, y / 2.5, seed) + .4 * noise(x / 1.5, y / 1.2, seed + 1); l = np.where(np.abs(noise(x / 9, y / 2.2, seed + 3)) < .035, l - 1.5, l)
        if pits: l = np.where(noise(x * 1.1, y * 1.1, seed + 4) > .80, l - 1.1, l)
        return ink(r, l)
    return f
def stone(r, base=None, seed=0, rough=1.):
    def f(q):
        x, y = _around(q); a = noise(x / 5, y / 4, seed); b = noise(x / 1.8, y / 1.6, seed + 1); l = _mid(r, base) + 1.3 * q.light + rough * (1.0 * np.sign(a) * np.abs(a)**.6 + .6 * b); l = np.where(np.abs(noise(x / 6 + 3, y / 3, seed + 6)) < .04, l - 1.6, l); return ink(r, l)
    return f
def crystal(r, seed=0, base=None, width=9., lean=.9, edge=True):
    """a cut stone: every face its own light, slanted planes inside, bright borders. For ice, gems, glass blades"""
    def f(q):
        sg = 1 if q.v.mean() >= 0 else -1; z = (q.u - lean * q.v * sg) / width + seed * .37; i = np.floor(z); h = z - i; s = (rnd(i, seed) - .4) * 1.7; w = .25 + .5 * rnd(i, 7, seed); l = _mid(r, base) + 1.2 * q.light + np.where(h < w, np.where(h < w * .5, s, s * .35), 0) + .3 * noise(q.u / 6, q.v / 3, seed)
        if edge: l = l + np.where(q.e > .9, .8, 0) * (q.e.max() <= 1.01)
        return ink(r, l)
    return f
def cloth(r, base=None, seed=0, hem=True, torn=0.):
    """ribbons, rags, flags: folds run on along the whole band"""
    def f(q):
        y = q.y / (q.ly / 2 + 1e-6); x = getattr(q, 'way', q.x); l = _mid(r, base) + 1.0 * np.sin(y * 2.4 + .55 * np.sin(x * .42 + seed) + x * .16) + .6 * noise(x * .25, y * 1.4, seed) + .3 * np.where((px(x) + px(q.y)) % 2 == 0, 1, -1) * (RAMP[r].shape[0] > 6)
        if hem: l = np.where(1 - np.abs(y) < 1.6 / CFG['dens'] / (q.ly / 2), l + .9 * np.sign(y), l)
        o = ink(r, l); return hole(o, (1 - np.abs(y)) * q.ly / 2 < torn * np.clip(noise(x * .9, np.sign(y) * 3, seed + 5), 0, 1)) if torn else o
    return f
def braid(r, seed=0):
    def f(q): x = getattr(q, 'way', q.x); y = np.abs(q.y); h = (x * 1.1 + y * 1.6) % 1; return ink(r, _mid(r, None) + np.where(h < .5, .9, -.6) - 1.2 * (q.ly / 2 - y < 1.1 / CFG['dens']) + .4 * np.sign(q.y))
    return f
def scales(r, size=2.2, base=None, seed=0):
    """overlapping scales or waves"""
    def f(q):
        x, y = (q.way, q.a * 6.28 * q.r) if q.a.any() and hasattr(q, 'r') else _around(q); y = y / size; j0 = np.floor(y); best = np.zeros(q.shape); lv = np.full(q.shape, -1.)
        for d in (1, 0): j = j0 + d; i = np.round(x / size - .5 * (j % 2)); cx = i + .5 * (j % 2); h = np.hypot(x / size - cx, y - j); on_ = h < .72; lv = np.where(on_, np.where(h > .60, 1.1, np.where(h > .5, -1.1, .5 - h)), lv)
        return ink(r, _mid(r, base) + 1.2 * q.light + lv)
    return f
def flesh(r, belly=None, seed=0):
    """smooth living skin on a loft: dark above, lighter towards the side it bends to. belly = ramp of the underside (q.a around .5)"""
    def f(q):
        l = _mid(r, None) + 1.3 * q.light + .8 * noise(q.way / 2.5, q.a * 6, seed); o = ink(r, l)
        if belly: o = put(o, np.abs(q.a - .5) < .17, ink(belly, _mid(belly, None) + 1.0 * q.light + .5 * noise(q.way, q.a * 9, seed + 2)))
        return o
    return f
def gem(r, seed=0):
    def f(q): l = _mid(r, None) + 1.7 * q.light + .6 * np.sign(noise(q.u / 1.3, q.v / 1.1 + q.w, seed)); return ink(r, l)
    return f
def glowing(r, base=None, pulse=0., seed=0):
    """something that is light itself: brightest in the middle. pulse: how much it beats (needs live=True)"""
    def f(q): d = np.clip(q.rim / (min(q.lx, q.ly) / 2 + 1e-6), 0, 1); return ink(r, _mid(r, base) + 1.8 * (d - .5) + pulse * beat(q.t) + .4 * noise(q.u, q.v + q.w, seed), glow=True)
    return f
def leaf(r, teeth=5, base=None):
    """for a sheet whose length is the leaf: middle vein, side veins, a lit and a shaded half. The sheet's shape gives the outline"""
    def f(q): x = q.x - q.x.min(); v = ((x * 1.2 - np.abs(q.y) * 1.3) % 1.6) < .28; l = _mid(r, base) + np.where(q.y > 0, .7, -.5) + np.where(v, .9, 0) + np.where(q.e < .3, .9, 0); return ink(r, np.where(np.abs(q.y) < .17, l + 1.5, l))
    return f
def feather(r, base=None, seed=0):
    def f(q): b = (q.x * 2.2 - np.abs(q.y) * 1.7); i = np.floor(b); l = _mid(r, base) + np.where(q.y > 0, .5, -.5) + (rnd(i, seed) - .5) * 1.6 + np.where(q.e < .28, .8, 0); return hole(ink(r, np.where(np.abs(q.y) < .15, l + 1.8, l)), (rnd(np.floor(b / 2), np.sign(q.y), seed) > .9) & (q.e < .9))
    return f
def beat(t, at=.12): g = lambda c, w: math.exp(-((((t - c) + .5) % 1 - .5) / w)**2); return g(at, .05) + .7 * g(at + .18, .05)          # two beats, then rest
# ------------------------------------------------------------------ layers: o = the picture so far
def both(a, b, where):
    """paint a, and paint b where where(q) is true"""
    a, b = as_paint(a), as_paint(b); return lambda q: put(a(q), where(q), b(q))
def engrave(o, q, lines, r, level=None, width=.2, cut=None):
    """thin inlaid lines (gold in steel). lines = list of point lists in u, v. cut = ramp: a dark line under them, so they lie deep"""
    lv = _mid(r, None) + .8 if level is None else level
    for c in lines:
        d, a, s = near(q, c)
        if cut: o = put(o, (d < width + .2) & (s < 0), ink(cut, q.full(0)))
        o = put(o, d < width, ink(r, lv + .9 * noise(a * .35, 0 * a, 3)))
    return o
def vein(o, q, lines, r, width=.45, halo=1.6, pulse=.5, speed=1, flow=None, seed=0):
    """a light that runs along lines: hot core, coloured border, its shine on the material beside it. Use on live pieces"""
    R = RAMP[r]; n = len(R) - 1; col = '#%02x%02x%02x' % tuple(int(x) for x in R[max(1, n // 2)]); L = 0
    for j, c in enumerate(lines):
        d, a, _ = near(q, c); tot = np.linalg.norm(np.diff(np.asarray(c, float)[:, :2], axis=0), axis=1).sum(); w = width * (1.15 - .65 * a / tot); p = (a / max(tot, 1) * .8 - speed * q.t + j * .37 + seed) % 1; run = np.exp(-((p - .5) / .14)**2) * pulse; h = halo * (1 + run)
        o = tint(o, col, np.clip(1 - (d - w) / h, 0, 1) * (.55 + .4 * run) * (d >= w), 4); o = put(o, d < w, ink(r, n * .55 + n * .45 * (1 - d / w) + n * .3 * run, glow=True))
    return o
def rust(o, q, r, amount=.3, seed=0):
    """eaten patches with a torn border: rust, verdigris, moss, frost, blood"""
    x, y = q.u * .9 + q.w * .35, q.v + q.w * .6; m = noise(x / 6, y / 3.2, seed) + .45 * noise(x / 1.9, y / 1.4, seed + 1); lim = 1.05 - amount * 1.5; return put(o, m > lim, ink(r, _mid(r, None) + 1.2 * (m - lim) * 2 - 1.2 * (m < lim + .09) + .5 * noise(x, y, seed + 2)))
def stars(o, q, r, dens=.02, seed=0):
    """single lit texels that twinkle on live pieces"""
    X, Y = px(q.u), px(q.v + q.w); h = rnd(X, Y, seed); tw = .5 + .5 * np.sin(2 * math.pi * ((1 + np.floor(rnd(X, Y, 4) * 3)) * q.t + rnd(X, Y, 5))); return put(o, h < dens, ink(r, (len(RAMP[r]) - 1) * (.45 + .55 * np.rint(tw * 2) / 2), glow=True))
def stamp(o, q, at, rows, key, flip=False):
    """a small pixel picture drawn on the piece: rows of characters, key = {'#': ('G', 5), ...}, '.' = nothing. at = (u, v) of its middle; columns run along u, first row = top"""
    h = len(rows); w = max(map(len, rows)); x = (px(q.u) - math.floor(at[0] * CFG['dens'])).astype(int) + w // 2; y = -(px(q.v) - math.floor(at[1] * CFG['dens'])).astype(int) + h // 2; x = w - 1 - x if flip else x; ok = (x >= 0) & (x < w) & (y >= 0) & (y < h); g = np.array([list(r_.ljust(w, '.')) for r_ in rows]); c = np.where(ok, g[np.clip(y, 0, h - 1), np.clip(x, 0, w - 1)], '.')
    for ch, (r, l) in key.items(): o = put(o, c == ch, ink(r, q.full(l)))
    return o
def crack(a, b, seed=0, kinks=6, rough=.28):
    """points of a crack or a small bolt from a to b: uneven straight runs, no even zigzag"""
    a, b = np.array(a, float)[:2], np.array(b, float)[:2]; d = b - a; L = np.hypot(*d); n = np.array([-d[1], d[0]]) / L; g = np.random.default_rng(seed + 11); t = np.sort(np.r_[0, np.cumsum(g.uniform(.4, 1.6, kinks))]); t = t / (t[-1] + .8); s = g.choice([-1, 1]); o = [a]
    for x in t[1:]: o.append(a + d * x + n * s * L * rough * g.uniform(.25, 1) / kinks * 2); s = -s if g.random() < .84 else s
    return np.array(o + [b])
