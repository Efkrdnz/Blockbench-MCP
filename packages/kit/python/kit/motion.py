"""Idle and swing. Times in seconds. Turns in degrees about the weapon's own axes (u, v, w): about w + is anticlockwise in the picture, about u a roll."""
import numpy as np, math
from .core import *
from . import fx
ANIMS = {}
HIT = [0]                    # when the blow of swing() lands
def _rot(x): x = (0, 0, x) if np.ndim(x) == 0 else x; return (float(x[1]), float(x[0]), -float(x[2]))
def _pos(x): return (float(x[1]), float(x[0]), -float(x[2]))
class Clip:
    def __init__(s, name, seconds, loop): s.name, s.T, s.tr = name, float(seconds), {}; ANIMS[name] = (s.T, 'loop' if loop else 'once', s.tr); s.loop = loop
    def _set(s, b, ch, keys, lin):
        if b not in BONES: raise ValueError(f'{s.name}: no bone {b}. There are: {", ".join(BONES)}')
        o = [c for c in s.tr.get(b, {}) if c.replace('_linear', '') == ch]; [s.tr[b].pop(c) for c in o]; s.tr.setdefault(b, {})[ch + ('_linear' if lin else '')] = [(round(float(t), 4), v) for t, v in sorted(keys, key=lambda k: k[0])]; return s
    def turn(s, b, keys, linear=False): return s._set(b, 'rotation', [(t, _rot(v)) for t, v in keys], linear)
    def move(s, b, keys, linear=False): return s._set(b, 'position', [(t, _pos(v)) for t, v in keys], linear)
    def scale(s, b, keys, linear=False): return s._set(b, 'scale', [(t, (float(v),) * 3 if np.ndim(v) == 0 else (float(v[1]), float(v[0]), float(v[2]))) for t, v in keys], linear)
    def _f(s, b, ch, f, step=.05, tol=.02):
        ts = np.linspace(0, s.T, max(2, round(s.T / step)) + 1); s._set(b, ch, _thin([(t, f(t)) for t in ts], tol), False)
# one breath: in quicker than out, a short hold. Harmonic mixture, closes by itself
def _breath(x): return math.sin(2 * math.pi * x + .35 * math.sin(2 * math.pi * x)) * .86 + .14 * math.sin(4 * math.pi * x + 1.1)
class Idle(Clip):
    def breathe(s, deg=1.2, move=.3, breaths=None):
        """the whole weapon, calm"""
        n = breaths or max(1, round(s.T / 4.5)); r = CFG['name']; s._f(r, 'rotation', lambda t: _rot((.3 * deg * _breath(n * t / s.T + .2), 0, deg * _breath(n * t / s.T))), .2, .01); s._f(r, 'position', lambda t: _pos((move * _breath(n * t / s.T + .1), 0, 0)), .2, .005); return s
    def sway(s, b, deg=5, late=.1, axis='w', waves=None, seed=0):
        """a loose part follows the breath, late (0..1 of a breath)"""
        n = waves or max(1, round(s.T / 3)); i = 'uvw'.index(axis); z = h_ = float(rnd(seed, len(b), ord(b[-1])))
        def f(t): x = [0, 0, 0]; x[i] = deg * (.75 * _breath(n * t / s.T - late) + .25 * math.sin(2 * math.pi * ((n + 1) * t / s.T + z))); return _rot(x)
        s._f(b, 'rotation', f, .1, .03); return s
    def chain(s, bones, deg=4, late=.07, axis='w', waves=None):
        """chains, cords, ribbons, tails: every link a little later than the one before"""
        for i, b in enumerate(bones): s.sway(b, deg * (.6 + .6 * i / len(bones)), .1 + late * i, axis, waves)
        return s
    def event(s, b, at, deg=10, axis='w', rings=3):
        """one small thing that happens once in the loop: a knock that rings out"""
        i = 'uvw'.index(axis); k = [(0, 0), (at, 0), (at + .07, deg)] + [(at + .07 + .13 * (j + 1), deg * (-.55)**(j + 1)) for j in range(rings)] + [(at + .25 + .13 * (rings + 1), 0), (s.T, 0)]; s.turn(b, [(t, tuple(d if a == i else 0 for a in range(3))) for t, d in k]); return s
    def pulse(s, b, by=.05, beats=None):
        n = beats or max(1, round(s.T / 1.6)); s._f(b, 'scale', lambda t: (1 + by * fx.beat(n * t / s.T % 1),) * 3, .05, .004); return s
    def spin(s, b, turns=1, axis='w'): i = 'uvw'.index(axis); s.turn(b, [(s.T * j / 8, tuple(360 * turns * j / 8 if a == i else 0 for a in range(3))) for j in range(9)], linear=True); return s
    def twinkle(s, b, times=2, phase=0.): s._f(b, 'scale', lambda t: (max(.02, max(0, math.sin(2 * math.pi * (times * t / s.T + phase)))**3),) * 3, .05, .02); return s
def _thin(k, tol):
    """leaves out keys that a smooth line hits anyway"""
    keep = [0]; v = [np.array(x[1]) for x in k]
    for i in range(1, len(k) - 1):
        if np.abs(v[i - 1] - 2 * v[i] + v[i + 1]).max() > tol or i - keep[-1] >= 5: keep.append(i)
    return [k[i] for i in keep + [len(k) - 1]]
def idle(seconds=6., breathe=True):
    """the loop at rest, 5 to 8 s. Motes and drips go in by themselves"""
    c = Idle('misc.idle', seconds, True); T = c.T; breathe and c.breathe()
    for m in fx.MOTES:
        n = max(1, round(T / m['per'])); pos, sc, ro = [], [], []
        for t in np.linspace(0, T, round(T / .1) + 1):
            x = (n * t / T + m['ph']) % 1; z = min(1, x / .08, max(.02, (1 - x) / .25)); w = m['way'] * (x * .55 + .45 * x * x); sw = m['sway'] * min(1, x * 4) * math.sin(9 * x + m['ph'] * 6); pos.append((t, (w[0] + sw, w[1] + .3 * sw, w[2] + .5 * m['sway'] * math.sin(6 * x + 2)))); sc.append((t, max(.02, z))); ro.append((t, (60 * math.sin(7 * x + 1), 70 * math.sin(9 * x), 40 * math.sin(5 * x)) if m['turn'] else (0, 0, 0)))
        c.move(m['name'], pos, True); c.scale(m['name'], sc, True); m['turn'] and c.turn(m['name'], ro, True)
    for m in fx.DRIPS:
        n = max(1, round(T / m['per'])); pos, sc = [], []
        for t in np.linspace(0, T, round(T / .05) + 1):
            x = (n * t / T + m['ph']) % 1
            if x < .62: g = .15 + .85 * ease(x / .62)**.8; pos.append((t, (0, 0, 0))); sc.append((t, g))
            elif x < .97: y = (x - .62) / .35; pos.append((t, tuple(m['d'] * m['fall'] * y * y))); sc.append((t, 1 if y < .85 else max(.02, (1 - y) / .15)))
            else: pos.append((t, (0, 0, 0))); sc.append((t, .02))
        c.move(m['name'], pos, True); c.scale(m['name'], sc, True)
    return c
# seconds, hangs back, turn, tick of the cut, holds at the bottom
SWINGS = dict(dagger=(.55, 8, 42, .06, .15, 0), sword=(.8, 20, 64, .09, .20, 0), katana=(.8, 18, 66, .08, .19, 0), greatsword=(1.05, 24, 62, .10, .23, .05), axe=(1.0, 25, 66, .10, .23, .05), hammer=(1.1, 26, 64, .11, .24, .06), scythe=(1.0, 22, 62, .09, .22, .03), staff=(.9, 20, 58, .09, .20, 0), spear=(.7, 0, 0, .07, .16, 0))
class Swing(Clip):
    def follow(s, bones, amount=1., axis='w', stiff=150., damp=7., seed=0):
        """loose parts are thrown back by the blow, swing out and come to rest: a spring, so every part is late by itself. bones = a name or a chain of names"""
        bones = [bones] if isinstance(bones, str) else list(bones); i = 'uvw'.index(axis); dt = 1 / 240; n = int(s.T * 240) + 1; a = np.interp(np.arange(n) * dt, [k[0] for k in s.main], [k[1] for k in s.main]); a = np.convolve(np.pad(a, 8, 'edge'), np.ones(17) / 17, 'valid'); acc = np.gradient(np.gradient(a, dt), dt)
        for j, b in enumerate(bones):
            z = .8 + .4 * float(rnd(j, seed, len(b))); x = v = 0.; o = []
            for q in range(n): v += (-stiff / (1 + .35 * j) * z * x - damp * v - .22 * amount * acc[max(0, q - int(.018 * 240 * j))] / (1 + .25 * j)) * dt; x += v * dt; o.append(x)
            m = 60 * amount; o = m * np.tanh(np.array(o) / m); o *= np.clip((s.T - np.arange(n) * dt) / .2, 0, 1); k = [(t / 20, float(o[min(n - 1, int(t * 12))])) for t in range(int(s.T * 20) + 1)] + [(s.T, 0.)]; k = k if k[-2][0] < s.T - .02 else k[:-2] + [k[-1]]; s.turn(b, [(t, tuple(d if h == i else 0 for h in range(3))) for t, d in k])
        return s
    def flash(s, b, big=1.25):
        """a part that swells for a moment with the blow"""
        h = s.hit; s.scale(b, [(0, 1), (h - .06, 1), (h, big), (h + .12, 1 + (big - 1) * .5), (h + .3, 1), (s.T, 1)]); return s
def swing(seconds=None, turn=None, back=None):
    """the blow of a click for a weapon without attacks of its own. Cut in ticks 2 to 4, runs past, comes back too far, rests. Numbers per kind; give your own if you like"""
    T, B, D, t0, t1, hold = SWINGS.get(CFG['kind'], SWINGS['sword']); k = (seconds or T) / T; T = seconds or T; B = B if back is None else back; D = D if turn is None else turn; c = Swing('attack.swing', T, False); r = CFG['name']; c.hit = HIT[0] = t1
    if CFG['kind'] == 'spear' and not D: c.main = [(0, 0), (T, 0)]; c.move(r, [(0, (0, 0, 0)), (.05, (-4, 0, 0)), (t1 * .8, (13, 0, 0)), (t1 + .08, (15, 0, 0)), (T * .62, (1, 0, 0)), (T * .8, (-1, 0, 0)), (T, (0, 0, 0))]); return c
    K = [(0, 0), (t0, -B), (t0 + (t1 - t0) * .5, D * .10), (t1, D * .84), (t1 + .07, D), (t1 + .15 + hold, D * (.80 if not hold else .95)), (t1 + (T - t1) * .5 + hold, D * .12), (t1 + (T - t1) * .68, -D * .10), (T * .88, D * .025), (T, 0)]; c.main = [(t, -d) for t, d in K]
    c.turn(r, [(t, (d * .05, d * .14, -d)) for t, d in K]); c.move(r, [(0, (0, 0, 0)), (t0, (-1.2, 0, 0)), (t1, (2.2, 0, 0)), (t1 + .1, (1.4, 0, 0)), (T * .8, (.1, 0, 0)), (T, (0, 0, 0))])
    for m in fx.MOTES + fx.DRIPS: c.scale(m['name'], [(0, .02), (T, .02)], True)
    return c
# ------------------------------------------------------------------ posing
def _at(keys, t, smooth):
    T = [a for a, _ in keys]; V = [np.array(v, float) for _, v in keys]
    if t <= T[0]: return V[0]
    if t >= T[-1]: return V[-1]
    i = max(j for j in range(len(T)) if T[j] <= t); x = (t - T[i]) / max(1e-9, T[i + 1] - T[i]); a, b = V[i], V[i + 1]
    if not smooth: return a + (b - a) * x
    p = V[i - 1] if i else a; n = V[i + 2] if i + 2 < len(V) else b; return .5 * (2 * a + (b - p) * x + (2 * p - 5 * a + 4 * b - n) * x * x + (3 * a - p - 3 * b + n) * x**3)
def pose(anim, t):
    """4x4 for every bone, in model space"""
    M = {}; tr = ANIMS[anim][2] if anim in ANIMS else {}
    def ch(n, c, d): x = tr.get(n, {}); return _at(x[c], t, True) if c in x else _at(x[c + '_linear'], t, False) if c + '_linear' in x else np.array(d, float)
    def get(n):
        if n in M: return M[n]
        b = BONES[n]; pv = model(b['pivot']); cx, cy, cz = np.cos(r := np.radians(ch(n, 'rotation', (0, 0, 0)))); sx, sy, sz = np.sin(r); R = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]) @ np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]) @ np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]]); A = np.eye(4); A[:3, :3] = R * ch(n, 'scale', (1, 1, 1)); A[:3, 3] = pv + ch(n, 'position', (0, 0, 0)) - A[:3, :3] @ pv; M[n] = (get(b['parent']) if b['parent'] else np.eye(4)) @ A; return M[n]
    for n in BONES: get(n)
    return M
