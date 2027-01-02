"""Effects on thin sheets, each in a bone of its own (so it can be hidden). They belong to the weapon at rest: fire, lightning, mist, rays, drops, motes, stars."""
import numpy as np, math
from . import fast
from .core import *
from .paint import noise, drift, beat
PI2 = 2 * math.pi
def _fxbone(name, pivot, parent=None): bone(name, parent or CUR[0], pivot); BONES[name]['fx'] = True; return name
def h(*a): return float(rnd(*a))
LOOP = 2.0
class Gas:
    """fire as moving gas: every texel is followed back through the draught to the place on the burning line it left. Heat there and then, minus cooling by age, is its colour"""
    def __init__(s, L, k, seed, n, strength, lines, calm=1.): s.L, s.k, s.seed, s.lines, s.calm = L, k, seed, lines, calm; g = np.random.default_rng(seed + 5); x = np.linspace(0, L, n + 2)[1:-1] + g.uniform(-.3, .3, n) * L / (n + 1); s.fires = [(p, (44 + 26 * g.random()) * k * (1 if i % 2 else 1.25), strength * (.85 + .5 * g.random() * (1 if i % 2 else 1.3)), g.random(), 1 + int(g.integers(0, 2))) for i, p in enumerate(x)]; s.n = int(L / (35 * k)) + 1
    def trace(s, u, v, t): U, age = fast.gas(u.ravel(), v.ravel(), float(t), s.k, float(s.seed), s.calm); return U.reshape(u.shape), age.reshape(u.shape)
    def bed(s, r, t):
        o = np.zeros_like(r); k = s.k
        for i in range(s.n): p = (i * 35 + 20 * (h(i, s.seed) - .5)) * k; w = (26 + 16 * h(i, s.seed, 3)) * k; o = np.maximum(o, .35 * np.clip(.42 + .85 * np.sin(PI2 * ((1 + i % 2) * t / LOOP + h(i, s.seed, 2))), 0, 1.3) * np.clip(1 - np.abs(r - p - 6 * k * np.sin(PI2 * (t / LOOP + i * .3))) / w, 0, 1)**.7)
        for p, w, st, ph, n in s.fires: z = (r - p - .18 * w * np.sin(PI2 * (t / LOOP + ph * 2))) / w; y = np.clip(np.abs(z), 0, 1); tt = t - .2 * y; o = np.maximum(o, st * (.34 + .5 * (.5 + .5 * np.sin(PI2 * (n * tt / LOOP + ph))) + .22 * (.5 + .5 * np.sin(PI2 * ((n + 2) * tt / LOOP + ph * 3.1)))) * np.clip(1 - y**1.15, 0, 1))
        e = 26 * k; return np.where((r < -e) | (r > s.L + e), 0, o * np.clip((r + e) / (2 * e), 0, 1)**.6 * np.clip((s.L + e - r) / (2 * e), 0, 1)**.6)
    def levels(s, x, y, t):
        base = np.interp(x, *s.lines); r, age = s.trace(x, np.maximum(y - base, .5), t); q = s.bed(r, t - age); z = r / s.k; st = (np.sin(PI2 * (z / 52 + (t - age) / LOOP) + s.seed) + .85 * np.sin(PI2 * (z / 30 - (t - age) / LOOP) + s.seed * 2.1) + .25 * np.sin(PI2 * (z / 18 + 2 * (t - age) / LOOP) + s.seed * 3.7)) / 2.15
        T = q + st * (.04 + .25 * np.clip(age * 2.4, 0, 1)) * (q > 0) - .92 * age - .62 * age * age; lv = np.where((age < 8) & (q > 0) & (y > base - 9 * s.k) & (T >= 0), np.digitize(T, [.10, .25, .45, .68, .98]), -1); on_ = np.pad(lv >= 0, 3); e = on_.copy()
        for a in range(2):
            for b in range(2): e &= np.roll(on_, (a, b), (0, 1))
        g = e.copy()
        for a in range(2):
            for b in range(2): g |= np.roll(e, (-a, -b), (0, 1))
        return np.where((age > .2) & ~g[3:-3, 3:-3], -1, lv)
def fire(name, line, height, r, side=1, tongues=None, lean=(17, -24), strength=1., seed=1, w=0, k=1.):
    """burns along a line (u, v points), its tips to the left of the line's direction (side=-1: to the right). height in units. r = ramp of 6, dark red .. white, glow=True. Two sheets leaning to either side. Keep the metal under it lit as well (tint)"""
    c = np.asarray(line, float)[:, :2]; a = c[-1] - c[0]; L = np.hypot(*a); a = a / L; n = np.array([-a[1], a[0]]) * side; z = (c - c[0]) @ n; x = (c - c[0]) @ a; U = 130 / height; lines = (x * U, z * U); m = max(2, round(L / height * 1.4)) if tongues is None else tongues; top = height * 1.55 + z.max(); N = len(RAMP[r]) - 1
    _fxbone(name, (*((c[0] + c[-1]) / 2), w))
    with on(name):
        for j, le in enumerate(lean):
            G = Gas(L * U, 1., seed + j * 7, m, strength, lines); t = math.radians(le); up = np.array([*(n * math.cos(t)), math.sin(t)]); nn = np.cross([*a, 0], up)
            def f(q, G=G): lv = G.levels(q.x * U, q.y * s_ * U, q.t * LOOP); return hole(ink(r, np.clip(lv, 0, 5) / 5 * N, glow=True), lv < 0)
            s_ = 1 if np.cross(nn, [*a, 0]) @ up > 0 else -1; bx = sheet(f'{name}_{j + 1}', rect(-height * .35, min(-.3, z.min()) if s_ > 0 else -top, L + height * .6, top if s_ > 0 else -min(-.3, z.min())), f, at=(*c[0], w + (.15 if j else -.15)), normal=nn, along=(*a, 0), live=True, k=k, cut=False)
def bolt(name, a, b, r, strikes=3, branches=2, width=.38, rough=.34, seed=0, rest=.35, w=0, reach=None, k=1.):
    """lightning that jumps from a to b: each strike takes a new path, breaks into pieces and dies, then a dark pause. r = ramp dark blue .. white, glow=True. Put it between two parts that carry it"""
    from .paint import crack
    a, b = np.array((*a, 0)[:2], float), np.array((*b, 0)[:2], float); L = np.hypot(*(b - a)); R = reach or max(2.5, L * .22); d = (b - a) / L; nr = np.array([-d[1], d[0]]); N = len(RAMP[r]) - 1; P = []
    for i in range(strikes):
        m = crack((0, 0), (L, 0), seed + i * 17, kinks=max(5, int(L / 2.2)), rough=rough); g = np.random.default_rng(seed + i * 5); br = []
        for j in range(branches): s = int(g.integers(1, len(m) - 2)); an = math.radians(g.uniform(23, 49)) * g.choice([-1, 1]); ln = L * g.uniform(.12, .28); br.append(crack(m[s], m[s] + ln * np.array([math.cos(an), math.sin(an)]), seed + i * 5 + j, 3, .5))
        P.append((m, br))
    def f(q):
        z = q.t * strikes; i = int(z) % strikes; x = (z % 1) / (1 - rest); o = np.zeros(q.shape + (5,), np.uint8)
        if x >= 1: return o
        m, br = P[i]; pw = (1 - .55 * x) * (1 if x < .25 or .45 < x < .6 else .7)
        for j, (c, wd) in enumerate([(m, width)] + [(c, width * .6) for c in br]):
            e, s, _ = line_dist(q.x, q.y, c); pc = np.floor(s / 1.7 + i); alive = rnd(pc, i, j, seed) > (x - .3) * 1.35; wd = wd * pw; out = rnd(np.floor(s / 2.3), j, seed) > .45; o = put(o, (e < wd + .3) & alive & out, ink(r, q.full(N * .3), glow=True)); o = put(o, (e < wd) & alive, ink(r, N * np.clip(.62 + .6 * (1 - e / wd) * pw, 0, 1), glow=True))
        return o
    _fxbone(name, (*a, w))
    with on(name):
        for j, t in enumerate((12, -70)): t = math.radians(t); nn = np.array([*(nr * -math.sin(t)), math.cos(t)]); sheet(f'{name}_{j + 1}', rect(-.8, -R, L + .8, R), f, at=(*a, w), normal=nn, along=(*d, 0), live=True, k=k, cut=False)
def mist(name, line, reach, r, side=-1, density=.5, seed=0, w=0, lean=(14, -18), speed=1., alpha=(150, 95), k=.6):
    """cold mist, smoke or miasma that leaves a line and thins out to one side (side=-1: downwards for a line that runs towards the tip). Half see-through, leaves in a few places with gaps"""
    c = np.asarray(line, float)[:, :2]; a = c[-1] - c[0]; L = np.hypot(*a); a = a / L; n = np.array([-a[1], a[0]]) * side; zl, xl = (c - c[0]) @ n, (c - c[0]) @ a; _fxbone(name, (*((c[0] + c[-1]) / 2), w))
    with on(name):
        for j, le in enumerate(lean):
            t = math.radians(le); up = np.array([*(n * math.cos(t)), math.sin(t)]); nn = np.cross([*a, 0], up); s_ = 1 if np.cross(nn, [*a, 0]) @ up > 0 else -1
            def f(q, j=j):
                y = (q.y * s_ - np.interp(q.x, xl, zl)) / reach; src = np.clip(.5 + 1.1 * noise(q.x / reach * 1.3 - y * .5, 0 * q.x, seed + j), 0, 1); d = drift(q.x / reach * 2.2 - y, y * 3.0, q.t, .6 * speed, 2. * speed, seed + j * 5); v = src * (1.25 - 1.3 * np.clip(y, 0, 1)) * np.clip(y * 7 + .8, 0, 1) + .5 * d - (1 - density); e = np.clip(np.minimum(q.x + reach * .3, L + reach * .3 - q.x) / reach * 2, 0, 1); v = v * e - .1 * (1 - e); return np.where((v > .12)[..., None] & (y > -.05)[..., None], ink(r, (len(RAMP[r]) - 1) * np.clip(.25 + .8 * v, 0, 1), alpha=np.where(v > .45, alpha[0], alpha[1])), 0).astype(np.uint8)
            sheet(f'{name}_{j + 1}', rect(-reach * .3, -reach * 1.05 if s_ < 0 else min(-.4, zl.min()), L + reach * .3, -min(-.4, zl.min()) if s_ < 0 else reach * 1.05), f, at=(*c[0], w + (.2 if j else -.2)), normal=nn, along=(*a, 0), live=True, k=k, cut=False)
def rays(name, at, r, n=5, length=14, width=2.4, spread=70, direction=90, seed=0, w=0, k=.7):
    """soft beams that leave a lamp or a gem: see-through, narrow at the root, uneven lengths. direction in degrees in the picture (90 = up)"""
    _fxbone(name, (*at, w)[:3]); g = np.random.default_rng(seed)
    with on(name):
        for i in range(n):
            an = math.radians(direction + (i / (max(1, n - 1)) - .5) * spread + g.uniform(-5, 5)); ln = length * g.uniform(.6, 1.1)
            for j, z in enumerate((1, .62)):
                def f(q, ln=ln * z, ph=g.random(), wd=width * z): x = q.x / ln; b = np.exp(-((q.y / (wd * (.18 + .32 * x))) ** 2)) * np.clip(1 - x, 0, 1)**1.5 * (.8 + .2 * math.sin(PI2 * (q.t + ph))); dz = ((px(q.x) + 2 * px(q.y)) % 4) / 4; return np.where((b > .10 + .08 * dz)[..., None], ink(r, (len(RAMP[r]) - 1) * np.clip(.4 + .6 * b, 0, 1), glow=True, alpha=np.clip(40 + 170 * b, 30, 210).astype(np.uint8)), 0).astype(np.uint8)
                sheet(f'{name}_{i + 1}{"ab"[j]}', rect(0, -width * z / 2, ln * z, width * z / 2), f, at=(at[0], at[1], w + .1 * j + .03 * i), normal=(-math.sin(an) * .2 * (-1)**i, math.cos(an) * .2 * (-1)**i, 1), along=(math.cos(an), math.sin(an), 0), live=True, k=k, cut=False)
def star(name, at, size, r, arms=(1., .6), w=None):
    """a four-armed twinkle. Give its bone a little life with idle.twinkle(name)"""
    p = (*at, 0)[:3]; _fxbone(name, p); N = len(RAMP[r]) - 1
    def f(q): a, b = np.abs(q.x) / (size / 2), np.abs(q.y) / (size / 2); d = np.minimum(a / arms[0] + (b * 9)**.9 * .5, b / arms[1] + (a * 9)**.9 * .5); return hole(ink(r, N * np.clip(1.1 - d, 0, 1), glow=True), d >= 1)
    with on(name): sheet(name + '_1', (size, size), f, at=p); sheet(name + '_2', (size * .6, size * .6), f, at=p, normal=(0, 1, .2))
MOTES, DRIPS = [], []
SHAPES = dict(ember=([(-.5, -.5), (.5, -.5), (.5, .5), (-.5, .5)], 1), shard=([(-1, 0), (-.1, .45), (1, .1), (.1, -.4)], 1), petal=([(-.95, 0), (-.5, .5), (.1, .74), (.6, .6), (.86, .2), (.72, 0), (.9, -.3), (.5, -.66), (0, -.7), (-.55, -.45)], 1), leaf=([(-1, 0), (-.4, .42), (.3, .4), (1, 0), (.3, -.4), (-.4, -.42)], 1))
def motes(name, places, r, size=.9, kind='ember', rise=(0, 12, 0), sway=2., per=3., glow=True):
    """a few small things that leave the weapon and vanish: 'ember', 'shard', 'petal', 'leaf'. places = where they start; rise = the way they go (u, v, w). They move by themselves in every idle"""
    pts, _ = SHAPES[kind]
    for i, p in enumerate(places):
        bn = f'{name}_{i + 1}'; p = (*p, 0)[:3]; _fxbone(bn, p); z = size * (.75 + .5 * h(i, 3)); N = len(RAMP[r]) - 1
        with on(bn): sheet(bn, poly([(x * z, y * z) for x, y in pts]), lambda q, i=i: ink(r, N * (.55 + .35 * h(i, 9)) + N * .25 * q.x / z + (q.e < .2) * .8, glow=glow), at=p, normal=(.3, .2, 1), k=1.5)
        MOTES.append(dict(name=bn, way=np.array(rise, float) * (.7 + .6 * h(i, 1)), sway=sway, per=per * (.85 + .3 * h(i, 2)), ph=(i * .618) % 1, turn=kind in ('petal', 'leaf', 'shard')))
def drip(name, at, r, size=1.1, length=3.2, fall=24, per=3.2, phase=0., glow=False):
    """a drop that swells, hangs, falls and starts again: blood, resin, water, molten metal"""
    p = (*at, 0)[:3]; _fxbone(name, p); N = len(RAMP[r]) - 1; d = np.array([-.5, -.866, 0])
    def f(q): y = q.x + length / 2; c = length - size; z = y - c; hw = np.where(z >= -.25 * size, np.sqrt(np.clip(size**2 - z * z, 0, None)), size * (.12 + .85 * np.clip(y / c, 0, 1)**1.75)); x = q.y / np.maximum(hw, .05); hi = (x > -.5) & (x < -.05) & (z > -.5 * size) & (z < .4 * size); return hole(ink(r, np.where(hi, N, N * (.45 + .3 * -x)), glow=glow), np.abs(x) > 1)
    with on(name):
        for j, nn in enumerate(((0, 0, 1), (.866, -.5, 0))): sheet(f'{name}_{j + 1}', (length, 2 * size + .2), f, at=np.array(p) + d * length / 2, normal=nn, along=d, k=1.5, cut=False)
    DRIPS.append(dict(name=name, d=d, fall=fall, per=per, ph=phase))
def _clear(): MOTES.clear(); DRIPS.clear()
