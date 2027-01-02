"""A hold and a chain of cuts for the left click, in first person and with the whole body from outside. weapons/NAME/attacks.py holds the numbers, this file turns them into clips.
Every clip is made of overlapping soft moves; the blade turns about one axis in every cut, so its edge leads the whole way."""
import math, re
import numpy as np
from inspect_kit import *
_T = {}
def ease(x, a=3., b=6.):
    """0..1 without a corner, fastest at (a-1)/(a+b-2)"""
    if x <= 0: return 0.
    if x >= 1: return 1.
    if (a, b) not in _T: g = np.linspace(0, 1, 2001); f = g ** (a - 1) * (1 - g) ** (b - 1); s = np.concatenate([[0], np.cumsum((f[1:] + f[:-1]) / 2)]); _T[a, b] = s / s[-1]
    return float(np.interp(x * 2000, np.arange(2001), _T[a, b]))
def logm(R): q = quat(R); q = q if q[3] >= 0 else -q; n = np.linalg.norm(q[:3]); return np.zeros(3) if n < 1e-9 else q[:3] / n * 2 * math.degrees(math.atan2(n, q[3]))
def expm(v, k): n = np.linalg.norm(v); return np.eye(3) if n < 1e-9 or k == 0 else about(v / n, n * k)
class Way:
    def __init__(s, at, R): s.p0, s.R0, s.m = np.asarray(at, float), np.asarray(R, float), []; s.p, s.R = s.p0.copy(), s.R0.copy()
    def to(s, t0, t1, at=None, R=None, turn=None, a=3., b=6., bulge=(0, 0, 0)):
        at = s.p if at is None else np.asarray(at, float); v = np.zeros(3) if R is None and turn is None else logm(np.asarray(R) @ s.R.T) if turn is None else unit(turn[0]) * turn[1]; s.m.append((t0, t1, a, b, at - s.p, v, np.asarray(bulge, float))); s.p = at.copy(); s.R = expm(v, 1) @ s.R; return s
    def __call__(s, t):
        p, R = s.p0.copy(), s.R0
        for t0, t1, a, b, d, v, g in s.m: k = ease((t - t0) / (t1 - t0), a, b); p = p + d * k + g * 4 * k * (1 - k); R = expm(v, k) @ R
        return p, R
class Line:
    def __init__(s, x): s.x0 = np.array(x, float); s.x = s.x0.copy(); s.m = []
    def to(s, t0, t1, x, a=3., b=4., lift=0.): x = np.array(x, float); g = np.zeros(len(x)); g[1] = lift; s.m.append((t0, t1, a, b, x - s.x, g)); s.x = x; return s
    def __call__(s, t):
        x = s.x0.copy()
        for t0, t1, a, b, d, g in s.m: k = ease((t - t0) / (t1 - t0), a, b); x = x + d * k + g * 4 * k * (1 - k)
        return x
def spring(t, t0, amp, hz=4., damp=9.): x = t - t0; return 0. if x <= 0 else amp * math.exp(-damp * x) * math.sin(2 * math.pi * hz * x) * min(1., x / .02)
def aim(point, edge): p = unit(point); m = np.asarray(edge, float); m = unit(m - p * (m @ p)); return turn_of(p, np.cross(p, m))          # blade along point, cutting edge towards edge
def plane(u, v): u = unit(u); v = np.asarray(v, float); v = unit(v - u * (v @ u)); return u, v, np.cross(u, v)
def on(pl, a, way=1): u, v, _ = pl; a = math.radians(a); return aim(u * math.cos(a) + v * math.sin(a), way * (-u * math.sin(a) + v * math.cos(a)))
# ------------------------------------------------------------------ what the body does: hips x y z turn bend side | chest twist bend side | feet x y z toe
STAND = {1: ((.3, -1.6, -.4, -12, 4, 0), (12, 5, 0), (.8, 0, -4.8, 8), (-.9, 0, 4.2, 36)), 2: ((.1, -2.0, .3, 16, 4, 0), (8, 13, 4), (1.2, 0, 3.6, 38), (-.8, 0, -3.8, 8))}
BODY = {      # at the cut, and where it runs out
    'diagonal': (((-.3, -3.3, -2.6, -27, 10, -2), (-29, 15, -5), (.8, 0, -7.8, 4), None), ((-.5, -2.5, -1.5, -33, 7, -2), (-36, 8, -2), (.8, 0, -7.8, 4), None)),
    'level': (((.5, -2.4, -2.9, 12, 3, 2), (30, 5, 4), (1.0, 0, -7.6, 14), (-1.3, 0, 3.0, 18)), ((.3, -1.5, -1.8, 6, -1, 0), (13, -8, 0), (.7, .5, -5.0, 6), (-1.3, 0, 3.0, 18))),
    'over': (((.1, -4.4, -4.4, -8, 12, 0), (-5, 24, 0), (.7, 0, -10.2, 4), (-1.0, 0, 3.4, 42)), ((.1, -4.1, -4.2, -9, 11, 0), (-4, 19, 0), (.7, 0, -10.2, 4), (-1.0, 0, 3.4, 42))),
    'rising': (((.5, -1.1, -3.2, 34, -3, 0), (34, -7, 8), None, (-.7, 0, -6.0, 6)), ((.8, -1.9, -2.1, 39, 0, 0), (37, 0, 6), None, (-.7, 0, -6.0, 6))),
    'round': (((-.2, -2.7, -4.2, -26, 6, 0), (-37, 8, -4), (.9, 0, -6.8, 6), (-1.0, 0, 1.6, 36)), ((0, -1.2, -3.2, -16, 0, 0), (-8, -10, 0), (.9, 0, -6.8, 6), (-1.0, 0, 1.6, 36))),
    'thrust': (((0, -3.3, -4.9, -21, 8, 0), (-27, 7, 0), (.6, 0, -9.8, 4), None), ((0, -2.9, -4.2, -20, 6, 0), (-22, 5, 0), (.6, 0, -9.8, 4), None))}
SH = dict(right=(15, -21, 3), left=(-9, -22, 3))
class Maker:
    def __init__(s, folder, out, C):
        s.C, s.out, s.st = C, out, Stance(folder); d = s.st.data['display']; s.size = {0: float(d['firstperson_righthand']['scale'][0]), 1: float(d['thirdperson_righthand']['scale'][0])}; s.hands = C['HANDS']; gu, gv = C['GRIP']; s.R = (gv, gu, 0.); k = s.size[0]; s.L = (gv, gu - 4.6 / k, 0.); s.G = (gv, gu - (2.2 / k if s.hands == 2 else 0), 0.); s.tempo = C.get('TEMPO', 1.); s.turned = -1 if C.get('EDGE', 'down') == 'up' else 1
        names = [b['name'] for b in s.st.data['bones']]; par = {b['name']: (names[b['parent']] if b['parent'] >= 0 else None) for b in s.st.data['bones']}; s.loose = []
        for n in names:
            m = re.fullmatch(r'(.+)_1', n)
            if m:
                c = [n]
                while f'{m[1]}_{len(c) + 1}' in par and par[f'{m[1]}_{len(c) + 1}'] == c[-1]: c.append(f'{m[1]}_{len(c) + 1}')
                if len(c) > 1: s.loose.append(c)
        s.notes = []
    def clip(s, n, T, body, limbs, next=None):
        c = (s.st.body if body else s.st.clip)(n, T); c.next = next
        if body:
            k = int(T * 30); c.hipway = limbs[0]
            for i in range(k + 1): t = T * i / k; h, x, r, l = (f(t) for f in limbs); c.hips.key(t, tuple(h[:3]), turn=h[3], bend=h[4], side=h[5]); c.chest.key(t, twist=x[0], bend=x[1], side=x[2]); c.right_foot.key(t, tuple(r[:3]), toe=r[3]); c.left_foot.key(t, tuple(l[:3]), toe=l[3])
        return c
    def lead(s, c, f, body):
        c.W = c.frame(None, grip=s.G); z = s.size[body]; up = (lambda t: c.hipway(t)[:3]) if body else (lambda t: 0.); M = about((0, 1, 0), 180) if s.turned < 0 else np.eye(3); c.W.drive(-1, 99, lambda t: Pose(f(t)[0] + up(t), f(t)[1] @ M, z)); sides = ('right', 'left') if s.hands == 2 else ('right',)
        if body: [getattr(c, h).hold(0, c.W, s.R if h == 'right' else s.L) for h in sides]
        else: s.sleeves(c, sides)
        for b in s.loose: c.trail(b, c.W, stiff=140, damp=10, loose=.6, gravity=30, most=55)
    def sleeves(s, c, sides):
        """finds for every moment the way to the shoulder that shows no cut arm end and never jerks"""
        n = 220; i = np.arange(n) + .5; ph = np.arccos(1 - 2 * i / n); th = math.pi * (1 + 5 ** .5) * i; dirs = np.stack([np.cos(th) * np.sin(ph), np.sin(th) * np.sin(ph), np.cos(ph)], -1); dirs = dirs[(dirs[:, 1] < .75) & (dirs[:, 2] > .05)]; F = math.tan(math.radians(35)); ts = np.arange(0, c.seconds + 1e-6, .025); near = np.degrees(np.arccos(np.clip(dirs @ dirs.T, -1, 1)))
        for side in sides:
            m = s.R if side == 'right' else s.L; rest = np.array(SH[side], float); pre = unit((.42, -.72, .55) if side == 'right' else (-.30, -.75, .55)); H = np.array([c.W.pose(t).apply(m, c.W.grip) for t in ts]); C = []
            for h in H: want = unit(rest - h) * .5 + pre * .5; e = h + dirs * 10; deep = np.maximum(-e[:, 2], .3); o = np.maximum(np.abs(e[:, 1]) - deep * F, np.abs(e[:, 0]) - deep * F * 16 / 9); o = np.where(e[:, 2] > 1.5, 9, o); C.append((np.degrees(np.arccos(np.clip(dirs @ unit(want), -1, 1))) / 30) ** 2 + 80 * np.maximum(0, 4.4 - o))
            C = np.array(C); first = 50 * (np.degrees(np.arccos(np.clip(dirs @ unit(rest - H[0]), -1, 1))) / 30) ** 2 * (c.name.startswith('hold')); best = C[0] + first; back = []
            for k in range(1, len(ts)): q = best[:, None] + (near / 14) ** 2; j = q.argmin(0); back.append(j); best = q[j, np.arange(len(dirs))] + C[k]
            j = int(best.argmin()); path = [j]
            for b in back[::-1]: j = int(b[j]); path.append(j)
            path = np.array([dirs[j] for j in path[::-1]]); path = np.array([unit(np.average(path[max(0, k - 1):k + 2], axis=0)) for k in range(len(ts))]); end = unit(rest - H[-1]); w = np.clip((ts - c.seconds + .4) / .4, 0, 1)[:, None]; path = path * (1 - w) + end * w if not c.name.startswith('hold') else np.repeat(end[None], len(ts), 0)
            for t, h, d in zip(ts, H, path): getattr(c, side).hold(t, c.W, m, shoulder=tuple(h + unit(d) * 24))
    def hold(s, body):
        at, point, edge = s.C['HOLD']['body' if body else 'eye']; at = np.array(at, float); R = aim(point, edge); T = 5.6; w = lambda t, *q: sum(a * math.sin(2 * math.pi * n * t / T + p) for a, n, p in q); S = STAND[s.hands]; lp = lambda x, amp: (lambda t: np.array(x, float) + np.array(amp, float) * math.sin(4 * math.pi * t / T)); c = s.clip('hold', T, body, (lp(S[0], (.05, .16, 0, .6, .3, 0)), lp(S[1], (1, 1, .2)), lp(S[2], (0,) * 4), lp(S[3], (0,) * 4)))
        s.lead(c, lambda t: (at + np.array((w(t, (.14, 1, .3), (.05, 3, 1)), w(t, (.24, 2, 0), (.08, 1, 2)), w(t, (.12, 1, 1.7)))), about((1, 0, 0), w(t, (1.4, 2, .8), (.4, 3, 0))) @ about((0, 0, 1), w(t, (1.3, 1, .5), (.5, 2, 2.2))) @ R), body); return c
    def cut(s, i, body, lift=0.):
        V = 'body' if body else 'eye'; X = s.C['CUTS']; x = X[i]; k = s.tempo * x.get('tempo', 1.); nx = X[(i + 1) % len(X)] if i + 1 < len(X) else None; pl = plane(*x['plane']); a = x.get('start', 0); way = 1 if x['sweep'] > 0 else -1; fr, to, *bulge = [np.array(q, float) for q in x[V]]; T = 1.1 * k; N = .36 * k; h = s.C['HOLD'][V]; H = (np.array(h[0], float), aim(h[1], h[2]))
        if x['move'] != 'thrust': in_plane = lambda d: d - pl[2] * (d @ pl[2]) * (1 - x.get('drift', .35)); to = fr + in_plane(to - fr); bulge = [in_plane(bulge[0])] if bulge else []          # the hand runs along with the cut, so the edge stays ahead
        w = Way(fr, on(pl, a, way)); sweep = x['sweep'] * (1 if not body else x.get('body_sweep', 1))
        if x['move'] == 'thrust': w = Way(fr, aim(x['plane'][0], x['plane'][1])); w.to(-.04, .30 * k, to, a=2.8, b=4.6)
        else: w.to(-.03, .37 * k, to, turn=(pl[2], sweep), a=2.8, b=5.0, bulge=bulge[0] if bulge else (0, 0, 0))
        if nx: p2 = plane(*nx['plane']); w.to(.18 * k, .50 * k, np.array(nx[V][0], float), on(p2, nx.get('start', 0), 1 if nx['sweep'] > 0 else -1) if nx['move'] != 'thrust' else aim(*nx['plane'][:2]), a=2.8, b=3.6, bulge=x.get('over', (0, 0, 0)) if not body else np.array(x.get('over', (0, 0, 0)), float) * .4)
        w.to(.52 * k, T, *H, a=3, b=4, bulge=(0, lift - .8, 0)); S = STAND[s.hands]; E0 = BODY[X[i - 1]['move']][1] if i else (None,) * 4; A, B = BODY[x['move']]; L = []
        for j in range(4):
            l = Line(E0[j] or S[j]); feet = j > 1
            if A[j]: l.to(-.05, .24 * k, A[j], 2.6, 4, lift=1.3 if feet else 0)
            if B[j] and not feet: l.to(.22 * k, .58 * k, B[j])
            L.append(l.to(.52 * k, T * .98, S[j], lift=.6 if feet else 0))
        c = s.clip(f'combo_{i + 1}', T, body, L, N); stop_ = .15 * k if x['move'] == 'over' else None
        f = (lambda t: (w(t)[0] + np.array((0, spring(t, stop_, -.7, 4.5, 9), 0)), about((1, 0, 0), spring(t, stop_, 5., 4.5, 9)) @ w(t)[1])) if stop_ else w
        s.lead(c, f, body); far = max((b['quads'][q + 1] for b in s.st.data['bones'] for q in range(0, len(b['quads']), 26)), default=100)
        if x['move'] != 'thrust':
            z = s.size[body]; P = lambda t: f(t)[0] + z * (f(t)[1] @ (np.array((s.G[0], far, 0)) - s.G)); ts = np.arange(0, .19 * k, .01); v = np.array([P(t + .004) - P(t) for t in ts]); sp = np.linalg.norm(v, axis=1); fast = sp > sp.max() * .45; off = [math.degrees(math.acos(np.clip(unit(q) @ (f(t + .002)[1] @ np.array((-1., 0, 0))), -1, 1))) for q, t in zip(v[fast], ts[fast])]
            if max(off) > 32: s.notes.append(f'combo_{i + 1} ({V}): the edge looks up to {max(off):.0f} degrees away from where the blade goes. Move the hand less, or more along the cut')
            if body:
                low, when = min((P(t)[1] + c.hipway(t)[1], t) for t in np.arange(0, T, .02))
                if low < -23 and when > .5 * k and not lift: return s.cut(i, body, min(7., (-21 - low) * .9))
                if low < -24: s.notes.append(f'combo_{i + 1} (outside): the tip goes {-22 - low:.0f} pixels into the ground at {when:.2f} s. ' + ('Shorter sweep or body_sweep=.8' if when < .3 * k else 'That is the way to the next cut: start of the next one higher, or over=(0, 3, 0)'))
            else:
                seen = np.mean([(lambda q: q[2] < -2 and abs(q[1]) < -q[2] * .72 and abs(q[0]) < -q[2] * 1.28)(f(t)[0] + z * (f(t)[1] @ (np.array((s.G[0], s.R[1] + (far - s.R[1]) * .6, 0)) - s.G))) for t in np.arange(.02, N, .01)])
                if seen < .45: s.notes.append(f'combo_{i + 1} (eye): the blade is in the picture only {seen:.0%} of the time')
    def parts(s):
        """what the parts of the weapon do in swing() they also do in every cut, timed to its blow"""
        from kit import motion; sw = s.st.data['animations'].get('swing'); hit = motion.HIT[0]
        if not sw or not hit: return
        root = s.st.names[next(iter(s.st.names))]; loose = {s.st.names[b] for c in s.loose for b in c}; own = [t for t in sw['tracks'] if t['bone'] != root and t['bone'] not in loose]
        for n, c in [*s.st.data['stance']['eyes'].items(), *s.st.data['stance']['body'].items()]:
            if not n.startswith('combo_') or s.C['CUTS'][int(n[6:]) - 1].get('parts') is False: continue
            at = .16 * s.tempo * s.C['CUTS'][int(n[6:]) - 1].get('tempo', 1.); after = min(1., (c['length'] - at) / max(.01, sw['length'] - hit)); there = {(t['bone'], t['channel']) for t in c['tracks']}
            c['tracks'] += [dict(t, times=[round(x * at / hit if x < hit else at + (x - hit) * after, 4) for x in t['times']]) for t in own if (t['bone'], t['channel']) not in there]
    def all(s):
        known = {'move', 'plane', 'start', 'sweep', 'eye', 'body', 'tempo', 'over', 'body_sweep', 'drift', 'parts'}
        for i, x in enumerate(s.C['CUTS']):
            if set(x) - known: raise ValueError(f'cut {i + 1} has words that mean nothing here: {", ".join(sorted(set(x) - known))}. There are: {", ".join(sorted(known))}')
            if x.get('move') not in BODY: raise ValueError(f'cut {i + 1}: move is one of {", ".join(BODY)}')
        for body in (0, 1):
            s.hold(body)
            for i in range(len(s.C['CUTS'])): s.cut(i, body)
        s.st.set(wait=s.C.get('WAIT', 1.6)); s.st.write(None); s.parts(); s.st.base.save(s.out); return s.notes
# ------------------------------------------------------------------ usual chains
ONE = '''HANDS, TEMPO = 1, {tempo}
HOLD = dict(eye=((8.2, -6.6, -15.0), (-.14, .62, -.77), (-.40, -.80, -.45)), body=((6.0, -4.9, -5.8), (-.14, .62, -.77), (-.40, -.80, -.45)))
CUTS = [
    # out of the right, falling a little, across to the left
    dict(move='round', plane=((.58, .80, .14), (-.66, .10, -.74)), start=-8, sweep=138, eye=((10.6, -4.4, -14.2), (4.6, -6.8, -15.8), (-.2, 1.0, -2.0)), body=((8.6, 1.2, -2.8), (-1.0, -4.0, -6.6), (.8, 1.2, -3.0))),
    # up again from the left hip, over the right shoulder
    dict(move='rising', plane=((-.84, -.42, -.24), (.12, .74, -.66)), start=14, sweep=128, eye=((4.6, -7.0, -15.4), (8.8, -4.0, -16.2), (-.4, .4, -2.0)), body=((-.6, -5.2, -6.2), (7.8, .2, -5.0), (.4, .4, -1.8)), over=(.8, 1.6, .8)),
    # and straight down
    dict(move='over', plane=((.20, .97, .14), (-.12, -.04, -1)), start=-14, sweep=112, eye=((6.8, -1.6, -14.6), (4.6, -6.4, -15.6), (.2, .6, -1.4)), body=((6.6, 6.0, -3.6), (2.4, -4.0, -8.6), (.6, 1.0, -3.8)), tempo=1.08),
]
'''
TWO = '''HANDS, TEMPO = 2, {tempo}
HOLD = dict(eye=((9.8, -8.2, -14.6), (-.50, .58, -.64), (-.52, -.78, -.34)), body=((3.0, -5.0, -4.0), (-.34, .56, -.76), (-.50, -.80, -.34)))
CUTS = [
    # from the right shoulder down to the left
    dict(move='diagonal', plane=((.42, .88, .20), (-.74, .06, -.67)), start=-10, sweep=136, eye=((9.6, -3.4, -14.6), (4.6, -8.0, -15.6), (-.2, 1.2, -1.8)), body=((3.6, 2.4, -3.2), (-2.2, -5.4, -4.6), (.8, .8, -2.8))),
    # back out of the left, level
    dict(move='level', plane=((-.92, -.12, -.26), (.04, .62, -.78)), start=8, sweep=136, eye=((2.4, -7.6, -15.4), (9.4, -6.2, -15.8), (.2, .6, -2.4)), body=((-2.8, -4.4, -4.4), (3.2, -2.6, -4.0), (.2, .2, -2.6)), over=(1.6, 4.4, 1.4), body_sweep=.9),
    # round over the head and down
    dict(move='over', plane=((.30, .93, .20), (-.24, .04, -.97)), start=-16, sweep=122, body_sweep=.92, eye=((7.4, .8, -14.4), (5.6, -8.0, -15.4), (.4, 1.0, -1.8)), body=((1.0, 5.2, -4.4), (.2, -5.8, -5.4), (.2, 1.0, -2.8)), tempo=1.14),
]
'''
STAB = '''HANDS, TEMPO = 1, {tempo}
HOLD = dict(eye=((8.0, -6.8, -13.6), (-.24, .50, -.83), (-.40, -.80, -.45)), body=((5.2, -5.0, -6.4), (-.16, .38, -.91), (-.40, -.80, -.45)))
CUTS = [
    # in
    dict(move='thrust', plane=((-.20, .12, -1), (-.3, -.9, -.2)), start=0, sweep=1, eye=((9.0, -7.0, -8.6), (4.8, -5.2, -17.0)), body=((5.8, -4.6, -1.8), (2.2, -3.0, -9.0))),
    # across to the left
    dict(move='diagonal', plane=((.66, .74, .0), (-.72, .08, -.69)), start=10, sweep=112, eye=((9.8, -4.2, -12.8), (4.8, -7.4, -14.4), (-.2, .6, -2.2)), body=((7.8, -.2, -3.4), (-.6, -4.6, -7.0), (.6, .8, -2.4))),
    # and back, rising
    dict(move='rising', plane=((-.74, -.50, -.22), (.06, .46, -.89)), start=20, sweep=112, eye=((4.0, -7.6, -14.0), (8.4, -3.8, -14.8), (0, 0, -2.6)), body=((-1.4, -5.0, -6.2), (8.0, -.6, -5.0), (.2, .2, -2.2)), over=(.6, .6, 1.2)),
]
'''
KIND = dict(dagger=(STAB, .78), sword=(ONE, .95), katana=(ONE, 1.0), greatsword=(TWO, 1.15), axe=(ONE, 1.12), hammer=(TWO, 1.25), scythe=(TWO, 1.15), staff=(TWO, .95), spear=(TWO, 1.0))
def starter():
    """attacks.py for the weapon that is loaded"""
    from kit import core; k = core.CFG['kind']; t, tempo = KIND.get(k, KIND['sword']); g = core.CFG['grip']; return f'# Hold and cuts for the left click.\nGRIP = ({g[0]}, {g[1]})          # middle of the right fist (u, v), as in weapon.py\n' + t.format(tempo=tempo)
