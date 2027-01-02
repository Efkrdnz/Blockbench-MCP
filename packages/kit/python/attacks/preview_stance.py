"""A hold and its cuts as the game plays them: clicks at given times, both arms, first person or from outside."""
import math, os, sys
import numpy as np
from PIL import Image
import preview_inspect as P
import figure as FG
from preview_inspect import now, at, matrix, slerp, about, smooth

HANDS = ('right', 'left')
def sample(c, paths, bone, sec): p = now(paths, bone, sec); return None if p is None else (lambda x: np.array([*x[0], *x[1], x[2]]))(at(p, sec)), p
def row(v, n, sec):
    """a channel of the figure at a moment: n numbers for every 1/60 s, or once for the whole clip"""
    a = np.asarray(v, float).reshape(-1, n); k = min(sec * 60, len(a) - 1); i = min(int(k), max(0, len(a) - 2)); j = min(i + 1, len(a) - 1); k -= i
    return a[i] + (a[j] - a[i]) * k
def held(a, b): return a is not None and b is not None and np.linalg.norm(a[:3] - b[:3]) < 3.2
def logq(q): q = q if q[3] >= 0 else -q; n = np.linalg.norm(q[:3]); return q[:3] * (2 * math.atan2(n, q[3]) / n if n > 1e-7 else 2.)
def expq(v): a = np.linalg.norm(v); return np.array([*(v / a * math.sin(a / 2)), math.cos(a / 2)]) if a > 1e-7 else np.array([*(v / 2), 1.])
def mul(a, b): (x, y, z, w), (p, q, r, s) = a, b; return np.array([w * p + x * s + y * r - z * q, w * q - x * r + y * s + z * p, w * r + x * q - y * p + z * s, w * s - x * p - y * q - z * r])
def inv(q): return np.array([-q[0], -q[1], -q[2], q[3]])
def against(v, o): r = matrix(o[3:7]).T; return np.array([*(r @ (v[:3] - o[:3]) / o[7]), *mul(inv(o[3:7]), v[3:7]), v[7]])      # v as o sees it
def back(v, o): return np.array([*(o[:3] + o[7] * (matrix(o[3:7]) @ v[:3])), *mul(o[3:7], v[3:7]), v[7]])

FIG = dict(hips=(3, 4), chest=(0, 4), head=(0, 4), right_foot=(4, 0), left_foot=(4, 0), right_elbow=(3, 0), left_elbow=(3, 0))
class Eyes:
    """Play.View in the renderer: what is on the screen, and the change from one clip to the next. What moves goes on moving and turns into the new way within the time of the change"""
    name = ''
    def __init__(s, w, outside): s.w, s.outside, s.known, s.soft, s.inside, s.was, s.past, s.gap, s.v0, s.clip, s.last = w, outside, False, False, False, False, None, {}, {}, None, None
    def read(s, c, sec):
        """one flat dict of places; what lies in the sheath and the fists that hold something are given against the thing"""
        st = s.w.stance; v = {}; v['blade'], p = sample(c, c['frames'], st['blade'], sec); s.inside = any(a - 1e-3 <= sec <= b + 1e-3 for a, b in p.get('inside', [])); s.grips = dict(blade=p.get('grip'))
        v['sheath'], q = sample(c, c['frames'], st['sheath'], sec) if st['sheath'] >= -1 else (None, None); s.grips['sheath'] = q and q.get('grip'); v['right'], _ = sample(c, c['right'], -1, sec); v['left'], _ = sample(c, c['left'], -1, sec)
        if s.outside: v.update({k: row(c['figure'][k], sum(n), sec) for k, n in FIG.items()})
        on = dict(blade='sheath' if s.inside else None, right='blade' if held(v['right'], v['blade']) else None, left='sheath' if held(v['left'], v['sheath']) else 'blade' if held(v['left'], v['blade']) else None)
        return v, on
    def split(s, v, on):
        """places against what they hang on"""
        o = dict(v)
        for k, h in on.items():
            if h and v[k] is not None: o[k] = against(v[k], v[h])
        return o
    def step(s, a, b, dt):
        """speed from a to b: (shift, turn) per second"""
        out = {}
        for k in a:
            if a[k] is None or b[k] is None: continue
            x, y = a[k], b[k]; q = 4 if len(x) in (4, 7, 8) and k not in ('right_foot', 'left_foot') else 0; n = 0 if len(x) == 4 and q else 3 if q else len(x); lin = (y[:n] - x[:n]) / dt; out[k] = (lin, logq(mul(y[n:n + 4], inv(x[n:n + 4]))) / dt if q else None)
        return out
    def keep(s): s.soft, s.was = s.known, s.inside; s.past = (s.clip, s.second) if s.known and not s.clip.get('loop') and s.name != 'inspect' else None; s.fresh = s.known; s.old = s.pose.copy() if s.known else None
    def show(s, play, t, idle):
        w, st = s.w, s.w.stance; c = clip(st, 'body' if s.outside else 'eyes', play.name); sec = t - play.start; sec = sec % c['length'] if c.get('loop') else min(sec, c['length']); before = s.clip; s.clip, s.second = c, sec
        rest = w.idle(idle + t); pose = w.over(c, sec, rest); v, on = s.read(c, sec); T = play.soft; k = (t - play.changed) / T
        if s.soft and getattr(s, 'fresh', False):            # the first picture of a new clip: how far it is from what was seen, and how fast that was going
            s.fresh = False; new, _ = s.read(c, 0.); new2, _ = s.read(c, 1 / 60); s.read(c, sec); a, b = s.split(s.shown, on), s.split(new, on); s.gap, s.v0 = {}, {}; dt = s.dt
            va = s.step(s.split(s.shown0, on), a, dt) if s.shown0 is not None and 0 < dt < .1 else {}; vb = s.step(b, s.split(new2, on), 1 / 60)
            for key in b:
                if a.get(key) is None or b[key] is None: continue
                lin, ang = s.step({key: b[key]}, {key: a[key]}, 1.)[key]; l0, a0 = va.get(key, (0 * lin, None if ang is None else 0 * ang)); l1, a1 = vb[key]; on_ = min(.1, t - s.last); s.gap[key] = (lin + l0 * on_, None if ang is None else ang + a0 * on_); s.v0[key] = (l0 - l1, None if ang is None else a0 - a1)
        if s.soft and k < 1:
            x, y = (1 - k) ** 2 * (1 + 2 * k), T * k * (1 - k) ** 2; m = s.split(v, on)
            for key, (lin, ang) in s.gap.items():
                if m.get(key) is None: continue
                q = m[key] = m[key].copy(); l0, a0 = s.v0[key]; n = len(lin); q[:n] += lin * x + l0 * y
                if ang is not None: q[n:n + 4] = mul(expq(ang * x + a0 * y), q[n:n + 4])
            for key in ('sheath', 'blade', 'right', 'left'):
                if on.get(key) and m[key] is not None: m[key] = back(m[key], m[on[key]])
            v = m; z = smooth(k); step = pose - s.old; step[:, :3] -= 360 * np.round(step[:, :3] / 360); o = s.old + step * z; hid = np.array(w.hidden); o[hid] = pose[hid]; ret = (s.old < .01) & (pose > .01); ret[:, :6] = False; o[ret] = pose[ret]; pose = o
        s.shown0, s.dt = (getattr(s, 'shown', None), t - s.last) if s.last is not None else (None, 0)
        s.shown, s.last = v, t
        s.ghost, s.name = None, play.name
        if s.past:                                   # what the cut before has left in the air fades by itself
            old, x = s.past; x += t - play.start; own = {q['b'] for q in c['tracks']} | set(c.get('still', []))
            if old is c or x >= old['length']: s.past = None
            else:
                p2 = w.over(old, x, rest); bs = [b for b in {q['b'] for q in old['tracks']} | set(old.get('still', [])) if w.hidden[b] and b not in own]; pose[bs] = p2[bs]; s.ghost = (old, x, set(bs))
        s.pose, s.spots, s.known = pose, v, True
    def body(s, **more):
        """from outside: the body, and blade, sheath and hands in the room"""
        v = s.spots; q = v['hips']; b = FG.Body(q[:3], matrix(q[3:7]), matrix(v['chest'])); return b
    def bones(s, hip=None):
        w, st = s.w, s.w.stance; v = {k: x.copy() for k, x in s.spots.items() if k in ('blade', 'sheath', 'right', 'left') and x is not None}
        if s.outside: b = s.body(); v = {k: np.array([*b.up(x[:3]), *P.quat(b.C @ matrix(x[3:7])), x[7]]) for k, x in v.items()}
        if hip is not None:
            h = np.array(hip, float); h = np.array([*b.low(h[:3]), *P.quat(b.H @ matrix(h[3:7])), h[7]])
            if s.inside: v['blade'] = follow(v['blade'], v['sheath'], h)
            v['sheath'] = h
        out = [None] * w.n
        for b in range(w.n):
            r, p, z = s.pose[b, :3], s.pose[b, 3:6], s.pose[b, 6:]; m = np.eye(4); m[:3, :3] = P.euler(r) * z; m[:3, 3] = w.pivot[b] + p - m[:3, :3] @ w.pivot[b]; up = (lay(v['blade'], s.grips['blade']) if st['blade'] < 0 else np.eye(4)) if w.parent[b] < 0 else out[w.parent[b]]
            ghost = s.ghost and b in s.ghost[2]; fs, sec = (s.ghost[0]['frames'], s.ghost[1]) if ghost else (s.clip['frames'], s.second); f = now(fs, b, sec) if w.hidden[b] else None
            if b in (st['blade'], st['sheath']): k = 'blade' if b == st['blade'] else 'sheath'; up = lay(v[k], s.grips[k])
            elif f: a, q, z = at(f, sec); up = lay(np.array([*a, *q, z]), f['grip'])
            out[b] = up @ m
        return np.array(out), v

def lay(v, grip): m = np.eye(4); m[:3, :3] = matrix(v[3:7]) * v[7]; m[:3, 3] = v[:3] - m[:3, :3] @ np.array(grip, float); return m
def follow(v, a, b): d = matrix(b[3:7]) @ matrix(a[3:7]).T; return np.array([*(b[:3] + d @ (v[:3] - a[:3])), *P.quat(d @ matrix(v[3:7])), v[7]])
def clip(st, kind, name): c = st[kind]; return c.get(name) or (c.get('hold_drawn') if name not in ('hold_sheathed', 'sheathe', 'inspect') else None) or c['hold_sheathed']

class Play:
    """Play in the renderer"""
    def __init__(s, w): s.w, s.name, s.start, s.changed, s.soft, s.out, s.queued, s.step, s.views = w, 'hold_sheathed', 0., -9., 1., False, False, 0, [Eyes(w, False), Eyes(w, True)]
    def go(s, name, soft, t): [v.keep() for v in s.views]; s.name, s.start, s.changed, s.soft, s.queued = name, t, t, soft, False
    def cut(s, t):
        st = s.w.stance; have = st['eyes']
        if s.name == 'sheathe' and t - s.start >= clip(st, 'eyes', s.name).get('home', 1e9): s.out = False
        if not s.out or not st['combo']: draw = 'iai' in have; s.out, s.step = True, 0 if draw else 1; s.go('iai' if draw else st['combo'][0], .07, t)
        else: s.go(st['combo'][s.step % len(st['combo'])], .07, t); s.step += 1
    def rest(s, drawn, t): out = drawn and 'hold_drawn' in s.w.stance['eyes']; s.out = out; s.go('hold_drawn' if out else 'hold_sheathed', .22 if out == drawn else .38, t)
    def update(s, t, hit, mining=False):
        st = s.w.stance; c = clip(st, 'eyes', s.name); age = t - s.start; cutting = not c.get('loop') and s.name not in ('sheathe', 'inspect'); free = 0 if not cutting else c['length'] * .75 if mining else min(c.get('next', .18), c['length'])
        if hit:
            if age >= free: s.cut(t)
            else: s.queued = True
        elif s.queued and age >= free: s.cut(t)
        elif c.get('loop'):
            if s.out and age >= st['wait']:
                if 'sheathe' in st['eyes']: s.go('sheathe', .22, t)
                else: s.rest(False, t)
        elif age >= c['length']: s.rest(s.name not in ('sheathe', 'inspect') and (s.out if c.get('leaves', -1) < 0 else c['leaves'] == 1), t)

FROM = dict(front=0, side=-90, right=-90, left=90, back=180)
DOWN = np.diag([-1, -1, 1.])                       # the game's model has y down
STAND = dict(right_foot=np.array([1.9, -22, 0]), left_foot=np.array([-1.9, -22, 0]))
def figure(view, slim=False, spare=True):
    """the player in the body's space: [(faces, uv, normals)]"""
    b, v = view.body(), view.spots; parts = []
    def add(PUN, m, o): p, u, n = PUN; parts.append((p @ m.T + o, u, n @ m.T))
    add(P.box(0, 0, (-4, -8, -4), (4, 0, 4), 8, 8, 8), matrix(v['head']) @ DOWN, b.up((0, 2, 0)))
    add(FG.bent(*P.box(16, 16, (-4, 0, -2), (4, 12, 2), 8, 12, 4), 7, DOWN @ b.C.T @ b.H @ DOWN, 12), b.C @ DOWN, b.up((0, 2, 0)))
    for side, uv in (('right', (0, 16)), ('left', (16, 48))):
        f = v[side + '_foot']; toe = FG.lean(f[3] if side == 'right' else -f[3]); goal = STAND[side + '_foot'] + f[:3]; root, knee, sole = FG.limb(b.hip(side), goal, toe @ [0, .15, -1.], FG.LEG, FG.LEG); up, low = FG.frames(root, knee, sole, toe @ [0, 0, 1.])
        add(FG.bent(*P.box(*uv, (-2, 0, -2), (2, 12, 2), 4, 12, 4), 6, up.T @ low, 12), up, root)
    w = 3 if slim else 4
    for side, uv in (('right', (40, 16)), ('left', (32, 48))):
        x0 = (-2 if slim else -3) if side == 'right' else -1; c = (-.5 if slim else -1) * (1 if side == 'right' else -1); box = P.box(*uv, (x0, -2, -2), (x0 + w, 10, 2), w); box = (box[0] - [c, 0, 0], *box[1:])
        if v.get(side) is None or side == 'left' and not spare: add(box, b.C @ DOWN, b.shoulder(side)); continue
        a = v[side]; root, elbow, fist = FG.limb(b.shoulder(side), b.up(a[:3]), b.C @ v[side + '_elbow'], FG.ARM, FG.ARM, FG.PULL); up, low = FG.frames(root, elbow, fist, b.C @ matrix(a[3:7])[:, 2]); add(FG.bent(*box, 4, up.T @ low, 12), up, root)
    return parts

class Look(P.View):
    def film(s, view, outside, idle_now, angle=0, offhand=False, far=34., hud=True, tilt=6):
        M, v = view.bones(s.w.stance.get('hip') if outside and offhand else None)
        if not outside: return s.draw((M, {k: (v[k][:3], matrix(v[k][3:7])) for k in HANDS if k in v}), idle_now, hud)
        a = angle if not s.left else -angle; cam = np.eye(4); cam[:3, :3] = about((1, 0, 0), tilt) @ about((0, 1, 0), 180 - a); cam[:3, 3] = cam[:3, :3] @ [0, 8, 0] + [0, 0, -far]; r = cam[:3, :3]; o = cam[:3, 3]
        parts = [(p @ r.T + o, u, n @ r.T) for p, u, n in figure(view, s.slim, not offhand)]
        if s.left: parts = [(p * [-1, 1, 1], u, n * [-1, 1, 1]) for p, u, n in parts]
        return s.draw((cam @ M, {}), idle_now, False, parts)
