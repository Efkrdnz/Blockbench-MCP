"""Clips with the player's arms and body for a finished weapon.

Space: what the player's eye sees, in 1/16 block. x right, y up, z towards the player, 0,0,0 is the eye. At depth z=-16 the picture (16:9) is about 40 wide and 22 high.
Everything is written for a right-handed player; the game mirrors it for a left-handed one.
"""
import json, math, os, sys
import numpy as np
import figure as FG

RATE = 60
FIST = 8.0            # from the shoulder joint of the player's arm to the middle of the fist; the arm ends 2 above the joint, the hand 2 below the fist
SHOULDER = dict(right=(10.0, -15.0, 3.0), left=(-10.0, -15.0, 3.0))   # where an arm comes from when nothing else is said


# ---------------------------------------------------------------- small mathematics

def unit(v):
    v = np.asarray(v, float); n = np.linalg.norm(v, axis=-1, keepdims=True); return v / np.where(n < 1e-12, 1, n)

def turn_of(point, face):
    """rotation matrix that lays the model's +Y along 'point' and its +Z towards 'face' (as far as that is square to 'point')"""
    y = unit(point); z = np.asarray(face, float); z = z - y * (z * y).sum(-1, keepdims=True); z = unit(z); return np.stack([np.cross(y, z), y, z], -1)

def quat(m):
    """rotation matrix -> x y z w"""
    m = np.asarray(m, float); t = np.trace(m)
    if t > 0: s = math.sqrt(t + 1) * 2; q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, s / 4]
    else:
        i = int(np.argmax(np.diag(m))); j, k = (i + 1) % 3, (i + 2) % 3; s = math.sqrt(max(1e-12, 1 + m[i, i] - m[j, j] - m[k, k])) * 2; q = [0] * 4
        q[i] = s / 4; q[j] = (m[j, i] + m[i, j]) / s; q[k] = (m[k, i] + m[i, k]) / s; q[3] = (m[k, j] - m[j, k]) / s
    return unit(q)

def matrix(q):
    x, y, z, w = unit(q); return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])

def slerp(a, b, k):
    a, b = unit(a), unit(b); d = float(a @ b)
    if d < 0: b, d = -b, -d
    if d > .9995: return unit(a + (b - a) * k)
    w = math.acos(min(1, d)); return (math.sin((1 - k) * w) * a + math.sin(k * w) * b) / math.sin(w)

def about(axis, degrees):
    """rotation matrix about an axis"""
    x, y, z = unit(axis); a = math.radians(degrees); c, s = math.cos(a), math.sin(a); t = 1 - c
    return np.array([[t * x * x + c, t * x * y - s * z, t * x * z + s * y], [t * x * y + s * z, t * y * y + c, t * y * z - s * x], [t * x * z - s * y, t * y * z + s * x, t * z * z + c]])

def smooth(k): k = min(1., max(0., k)); return k * k * (3 - 2 * k)

def euler(r):
    """degrees x y z -> matrix, the way bones turn (z y x)"""
    x, y, z = np.radians(r); cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    return np.array([[cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx], [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx], [-sy, cy * sx, cy * cx]])

def curve(ts, vs, t, flow=None):
    """a soft line through the keys that never runs past a key by itself: at a turning point it comes to rest. flow[i]=True: run through that key at full speed"""
    ts = np.asarray(ts, float); vs = np.asarray(vs, float); n = len(ts)
    if t <= ts[0]: return vs[0]
    if t >= ts[-1]: return vs[-1]
    i = int(np.searchsorted(ts, t, side='right')) - 1
    def slope(j):
        if j == 0 or j == n - 1: return np.zeros_like(vs[0])
        h0, h1 = ts[j] - ts[j - 1], ts[j + 1] - ts[j]; a, b = (vs[j] - vs[j - 1]) / h0, (vs[j + 1] - vs[j]) / h1
        if flow is not None and flow[j]: return (a * h1 + b * h0) / (h0 + h1)
        w1, w2 = 2 * h1 + h0, h1 + 2 * h0
        with np.errstate(all='ignore'): m = np.where(a * b > 0, (w1 + w2) / (w1 / a + w2 / b), 0.)
        return np.nan_to_num(m)
    h = ts[i + 1] - ts[i]; k = (t - ts[i]) / h; k2, k3 = k * k, k ** 3
    return (2 * k3 - 3 * k2 + 1) * vs[i] + (k3 - 2 * k2 + k) * h * slope(i) + (3 * k2 - 2 * k3) * vs[i + 1] + (k3 - k2) * h * slope(i + 1)


def thin(ks, near):
    """leaves out the keys that a straight line through the others hits anyway"""
    t = np.array([k[0] for k in ks]); v = np.array([k[1] for k in ks], float); keep = {0, len(ks) - 1}; todo = [(0, len(ks) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2: continue
        k = ((t[a + 1:b] - t[a]) / (t[b] - t[a]))[:, None]; d = np.abs(v[a] + (v[b] - v[a]) * k - v[a + 1:b]).max(1); i = int(d.argmax())
        if d[i] > near: i += a + 1; keep.add(i); todo += [(a, i), (i, b)]
    return [(t[i], tuple(v[i])) for i in sorted(keep)]


class Pose:
    """p_eye = at + turn * size * (p_model - grip)"""
    def __init__(s, at, turn, size): s.at, s.turn, s.size = np.asarray(at, float), np.asarray(turn, float), float(size)
    def apply(s, p, grip): return s.at + s.size * (s.turn @ (np.asarray(p, float) - grip))


# ---------------------------------------------------------------- things that move

class Frame:
    """the whole weapon, or one of its bones, with a way of its own through the space before the eye"""
    def __init__(s, clip, bone, grip, size): s.clip, s.bone, s.grip, s.size, s.keys, s.spins, s.hits, s.window, s.drives, s.auto = clip, bone, np.asarray(grip, float), size, [], [], [], None, [], None
    def key(s, t, at=None, point=None, face=None, size=1.0, flow=False, turn=None):
        """at: where the grip is. point: where the weapon's long axis (+Y) points. face: where its front (+Z) looks. turn: a matrix instead of point and face"""
        if turn is None: turn = turn_of(point, face)
        s._add(dict(t=t, on=None, at=np.asarray(at, float), q=quat(turn), size=size, flow=flow)); return s
    def rest(s, t):
        """as the weapon lies in the hand when nothing happens"""
        p = s.clip.rest_pose(s.grip); s._add(dict(t=t, on=None, at=p.at, q=quat(p.turn), size=p.size / s.size, flow=False)); return s
    def ride(s, t, on, x=0.0, via=None, flow=False):
        """fixed to another frame as in the model. via(x) -> (3x3 turn, shift) in model units moves it in there, x runs softly from key to key"""
        s._add(dict(t=t, on=on, x=float(x), via=via, flow=flow)); return s
    def in_hand(s, t, arm, at=None, roll=0.0, tilt=0.0, flow=False):
        """hangs in a fist (arm: c.right or c.left): 'at' is the point of the model that lies in the middle of the fist. The long axis comes out on the thumb's side, the edge (-X) looks away from the elbow.
        roll: turned about its long axis, tilt: 0 square to the arm, 90 in line with it, the point away from the elbow"""
        s._add(dict(t=t, on=arm, at=np.asarray(s.grip if at is None else at, float), roll=float(roll), tilt=float(tilt), flow=flow)); return s
    def _add(s, k): s.keys.append(k); s.keys.sort(key=lambda k: k['t'])
    def spin(s, axis, keys, about_point=None):
        """whole turns: degrees at each time, about an axis of the model through the grip"""
        s.spins.append((np.asarray(axis, float), keys)); return s
    def hit(s, t, turn=(0, 0, 0), move=(0, 0, 0), hz=5.0, damp=8.0):
        """a knock that rings out: degrees about the axes of the eye, and a shift"""
        s.hits.append((t, np.asarray(turn, float), np.asarray(move, float), hz, damp)); return s
    def drive(s, a, b, f):
        """from second a to b the place comes from f(t) -> Pose instead of the keys"""
        s.drives.append((a, b, f)); return s
    def only(s, a, b):
        """this way holds only from second a to b; before and after the bone follows its parent"""
        s.window = (a, b); return s

    def _own(s, group, t):
        if group[0]['on'] is None:
            ts = [k['t'] for k in group]; fl = [k['flow'] for k in group]; qs = [group[0]['q']]
            for k in group[1:]: qs.append(k['q'] if qs[-1] @ k['q'] >= 0 else -k['q'])
            return Pose(curve(ts, [k['at'] for k in group], t, fl), matrix(curve(ts, qs, t, fl)), s.size * float(curve(ts, [[k['size']] for k in group], t, fl)[0]))
        o = group[0]['on']; p = o.pose(t)
        if isinstance(o, Arm):
            ts = [k['t'] for k in group]; fl = [k['flow'] for k in group]; at, roll, tilt = curve(ts, [k['at'] for k in group], t, fl), *curve(ts, [[k['roll'], k['tilt']] for k in group], t, fl)
            m = p.turn @ about((1, 0, 0), tilt) @ np.array([[0, 0, 1.], [-1, 0, 0], [0, -1, 0]]) @ about((0, 1, 0), roll); return Pose(p.at + s.size * (m @ (s.grip - at)), m, s.size)
        via = group[0]['via']
        if via is None: return Pose(p.apply(s.grip, o.grip), p.turn, p.size)
        x = float(curve([k['t'] for k in group], [[k['x']] for k in group], t, [k['flow'] for k in group])[0]); r, d = via(x); g = np.asarray(r) @ s.grip + np.asarray(d)
        return Pose(p.apply(g, o.grip), p.turn @ r, p.size)

    def _groups(s):
        groups = []
        for k in s.keys:
            if groups and groups[-1][-1]['on'] is k['on'] and groups[-1][-1].get('via') is k.get('via'): groups[-1].append(k)
            else: groups.append([k])
        return groups
    def _free_of(s, arm, t):
        """where it is for a hand that reaches for it: while it still hangs in that same hand, the place where it goes next"""
        if any(a <= t < b for a, b, f in s.drives) or not any(k['on'] is arm for k in s.keys): return s.pose(t)
        g = s._groups(); i = 0
        while i + 1 < len(g) and t >= g[i + 1][0]['t']: i += 1
        near = g[i:i + 2] if i + 1 < len(g) and t > g[i][-1]['t'] else g[i:i + 1]
        if not any(x[0]['on'] is arm for x in near): return s.pose(t)
        later = [x for x in g[i:] if x[0]['on'] is not arm] or [x for x in g if x[0]['on'] is not arm]
        if not later: raise SystemExit(f'{s.clip.name}: the {arm.side} hand holds {s.bone}, and {s.bone} hangs in the {arm.side} hand')
        return s._own(later[0], t)
    def inside(s, t):
        """the frame it rides on at this moment, None while it is on its own or on the way"""
        for a, b, f in s.drives:
            if a <= t < b: return None
        if not s.keys and s.auto: return s.auto_inside(t)
        k = [k for k in s.keys if k['t'] <= t + 1e-9]; n = [k for k in s.keys if k['t'] > t + 1e-9]
        if not k or not isinstance(k[-1]['on'], Frame) or n and n[0]['on'] is not k[-1]['on']: return None
        return k[-1]['on']
    def pose(s, t):
        t = round(t, 6)
        if t in s.clip._cache.get(id(s), {}): return s.clip._cache[id(s)][t]
        for a, b, f in s.drives:
            if a <= t < b: p = f(t); s.clip._cache.setdefault(id(s), {})[t] = p; return p
        if not s.keys and s.auto: p = s.auto(t); s.clip._cache.setdefault(id(s), {})[t] = p; return p
        groups = s._groups(); i = 0
        while i + 1 < len(groups) and t >= groups[i + 1][0]['t']: i += 1
        g = groups[i]
        if i + 1 < len(groups) and t > g[-1]['t']:
            h = groups[i + 1]; k = smooth((t - g[-1]['t']) / (h[0]['t'] - g[-1]['t'])); a, b = s._own(g, t), s._own(h, t)
            p = Pose(a.at + (b.at - a.at) * k, matrix(slerp(quat(a.turn), quat(b.turn), k)), a.size + (b.size - a.size) * k)
        else: p = s._own(g, t)
        for axis, keys in s.spins: p.turn = p.turn @ about(axis, float(curve([k[0] for k in keys], [[k[1]] for k in keys], t, [len(k) > 2 and k[2] for k in keys])[0]))
        for t0, turn, move, hz, damp in s.hits:
            if t > t0:
                w = math.exp(-damp * (t - t0)) * math.sin(2 * math.pi * hz * (t - t0)); p.at = p.at + move * w; a = np.linalg.norm(turn)
                if a: p.turn = about(turn, a * w) @ p.turn
        d, r = s.clip._breath(t); p.at = p.at + d
        s.clip._cache.setdefault(id(s), {})[t] = p; return p


class Arm:
    """one arm of the player. Its place is the middle of the fist"""
    def __init__(s, clip, side): s.clip, s.side, s.keys, s.auto, s.far = clip, side, [], None, {}
    def hold(s, t, on, at, along=(0, 1, 0), shoulder=None, loose=None):
        """closed round a point of a frame. along: the direction of the handle in the model, it comes out on the thumb's side. shoulder: where the arm comes from, in the eye's space.
        loose: a direction in the eye's space in place of along: the weapon turns within the hand (a twirl), the hand keeps its own way"""
        s._add(dict(loose=None if loose is None else unit(loose), t=t, on=on, at=np.asarray(at, float), along=unit(along), shoulder=np.asarray(shoulder if shoulder is not None else SHOULDER[s.side], float))); return s
    def key(s, t, at, along=(0, 1, 0), shoulder=None, flow=False):
        """free, in the eye's space"""
        s._add(dict(t=t, on=None, at=np.asarray(at, float), along=unit(along), shoulder=np.asarray(shoulder if shoulder is not None else SHOULDER[s.side], float), flow=flow)); return s
    def away(s, t, along=(0, 1, 0)):
        """out of the picture, below"""
        x = 1 if s.side == 'right' else -1; return s.key(t, (13 * x, -21, -9), along, shoulder=(16 * x, -30, 6))
    def _add(s, k): k.setdefault('flow', False); s.keys.append(k); s.keys.sort(key=lambda k: k['t'])

    def _holds(s, t):
        """[(frame, share)] of what the hand holds at t"""
        ks = s.keys; i = 0
        while i + 1 < len(ks) and t >= ks[i + 1]['t']: i += 1
        a = ks[i]; b = ks[i + 1] if i + 1 < len(ks) and t > a['t'] else a
        if a['on'] is b['on']: return [(a['on'], 1.)] if a['on'] is not None else []
        k = smooth((t - a['t']) / (b['t'] - a['t'])); return [(x['on'], w) for x, w in ((a, 1 - k), (b, k)) if x['on'] is not None]
    def _raw_on(s, t):
        """the frame the hand holds firmly and the point of it, or None"""
        h = s._holds(t)
        if len(h) != 1 or h[0][1] < .999: return None
        g = h[0][0]; ks = [k for k in s.keys if k['on'] is g]; k = min(ks, key=lambda k: abs(k['t'] - t)); return g, k['at']
    @staticmethod
    def _handle(k, p): return p.turn.T @ k['loose'] if k.get('loose') is not None else k['along']
    def _raw(s, t):
        """fist, direction of the handle, shoulder"""
        ks = s.keys; i = 0
        while i + 1 < len(ks) and t >= ks[i + 1]['t']: i += 1
        a = ks[i]; b = ks[i + 1] if i + 1 < len(ks) and t > a['t'] else None
        def world(k):
            if k['on'] is None: d, _ = s.clip._breath(t); return k['at'] + d, k['along'], k['shoulder']
            p = k['on']._free_of(s, t); return p.apply(k['at'], k['on'].grip), p.turn @ s._handle(k, p), k['shoulder']
        if b is None: return world(a)
        group = lambda j: ks[j]['on'] if 0 <= j < len(ks) else 0
        if a['on'] is b['on']:       # the same thing: a soft line through all keys of this stretch, in its own space
            lo = i
            while lo > 0 and ks[lo - 1]['on'] is a['on']: lo -= 1
            hi = i + 1
            while hi + 1 < len(ks) and ks[hi + 1]['on'] is a['on']: hi += 1
            g = ks[lo:hi + 1]; ts = [k['t'] for k in g]; f = [k['flow'] for k in g]; at, sh = (curve(ts, [k[n] for k in g], t, f) for n in ('at', 'shoulder'))
            if a['on'] is None: d, _ = s.clip._breath(t); return at + d, unit(curve(ts, [k['along'] for k in g], t, f)), sh
            p = a['on']._free_of(s, t); al = curve(ts, [s._handle(k, p) for k in g], t, f); return p.apply(at, a['on'].grip), p.turn @ unit(al), sh
        k = smooth((t - a['t']) / (b['t'] - a['t'])); return s._between(world(a), world(b), k)
    def _between(s, x, y, k): return x[0] + (y[0] - x[0]) * k, matrix(slerp(quat(s._turn(*x)), quat(s._turn(*y)), k)), None
    def _turn(s, at, along, shoulder):
        """arm: x to the side, y down to the fist, z back; the handle comes out in front (-z)"""
        y = -unit(shoulder - at); z = -(along - y * (along @ y)); z = unit(z); return np.stack([np.cross(y, z), y, z], -1)
    def pose(s, t):
        at, along, shoulder = s._raw(t); return Pose(at, along if shoulder is None else s._turn(at, along, shoulder), 1)


class BodyArm(Arm):
    """seen from outside: the arm hangs at the shoulder of the chest and reaches with its elbow, everything up to 8 (10 with the shoulder pulled along)"""
    def key(s, t, at, along=(0, 0, -1), flow=False, shoulder=None, elbow=None): return Arm.key(s, t, at, along, s._pole(elbow), flow)
    def hold(s, t, on, at, along=(0, 1, 0), loose=None, shoulder=None, elbow=None): return Arm.hold(s, t, on, at, along, s._pole(elbow), loose)
    def _pole(s, e): return unit(e) if e is not None else unit(FG.ELBOW[s.side])      # where the elbow points, against the chest
    def joint(s, t): return s.clip._body(t).shoulder(s.side)
    def _turn(s, at, along, pole): return None
    def _between(s, x, y, k): return x[0] + (y[0] - x[0]) * k, unit(x[1] + (y[1] - x[1]) * k + 1e-7), x[2] + (y[2] - x[2]) * k
    def bones(s, t):
        """shoulder, elbow, fist, and the turns of the upper and the lower half"""
        b = s.clip._body(t)
        if s.auto and not s.keys: at, along, pole = s.auto(t)
        else: at, along, pole = s._raw(t)
        far = np.linalg.norm(at - b.shoulder(s.side)) - 2 * FG.ARM - FG.PULL
        if far > .6: s.far[round(t, 2)] = far
        root, joint, end = FG.limb(b.shoulder(s.side), at, b.C @ pole, FG.ARM, FG.ARM, FG.PULL); return (root, joint, end, *FG.frames(root, joint, end, -along), unit(pole))
    def pose(s, t): b = s.bones(t); return Pose(b[2], b[4], 1)


class Limb:
    """hips, chest, head or a foot of the body, with keys of its own"""
    def __init__(s, clip, names): s.clip, s.names, s.keys = clip, names, []
    def key(s, t, at=(0, 0, 0), flow=False, **degrees):
        """at: shift (hips and feet). degrees: twist (hips also turn), bend, side; feet: toe"""
        if 'turn' in degrees: degrees['twist'] = degrees.pop('turn')
        for k in degrees:
            if k not in s.names: raise SystemExit(f'{s.clip.name}: {k} is not one of {s.names}')
        s.keys = [k for k in s.keys if abs(k[0] - t) > 1e-6]; s.keys.append((float(t), np.array([*at, *[float(degrees.get(n, 0)) for n in s.names]], float), flow)); s.keys.sort(key=lambda k: k[0]); return s
    def at(s, t): return curve([k[0] for k in s.keys], [k[1] for k in s.keys], t, [k[2] for k in s.keys]) if s.keys else np.zeros(3 + len(s.names))


# ---------------------------------------------------------------- the clip

class Clip:
    def __init__(s, folder, seconds, share=None, body=False, loop=False, name='inspect'):
        """folder: animated_weapons/<name> with weapon.json and texture.png, or the weapon's folder that holds java/animated_weapons/<name>"""
        if share: s.folder, s.seconds, s.data, s.new, s.first, s.names, s.size = share.folder, float(seconds), share.data, share.new, share.first, share.names, share.size
        else:
            if not os.path.exists(os.path.join(folder, 'weapon.json')):
                d = os.path.join(folder, 'java', 'animated_weapons'); folder = os.path.join(d, sorted(os.listdir(d))[0])
            s.folder, s.seconds = folder, float(seconds); s.data = json.load(open(os.path.join(folder, 'weapon.json'))); s.data['animations'].pop('inspect', None)
            s.data['bones'] = [b for b in s.data['bones'] if not b.get('hidden')]                        # what an earlier run of the kit added
            s.new, s.first = [], s.data.pop('own', None) or dict(texture=s.data['texture'], sprites=len(s.data['sprites'])); s.data['texture'] = list(s.first['texture']); del s.data['sprites'][s.first['sprites']:]
            s.names = {b['name']: i for i, b in enumerate(s.data['bones'])}; d = s.data['display']['firstperson_righthand']
            s._own(d)
        s.held = {}; s.is_body, s.loop, s.name, s.next, s.home, s.leaves, s.twists = body, loop, name, None, None, None, []
        A = BodyArm if body else Arm; s.frames, s.right, s.left, s.tracks, s.stills, s._cache, s._amount = [], A(s, 'right'), A(s, 'left'), [], set(), {}, 0
        s.hips, s.chest, s.head, s.right_foot, s.left_foot = (Limb(s, n) for n in (('twist', 'bend', 'side'), ('twist', 'bend', 'side'), ('twist', 'bend', 'side'), ('toe',), ('toe',)))
        s.sway = None
        if body: s.size = float(s.data['display']['thirdperson_righthand']['scale'][0])
    def _own(s, d): s.size = float(d['scale'][0])
    def _body(s, t):
        t = round(t, 6); c = s._cache.setdefault('body', {})
        if t not in c:
            h, k = s.hips.at(t), s.chest.at(t)
            if s.sway and not s.chest.keys and not s.twists: k[3] = s.sway(t)
            c[t] = FG.Body(h[:3], FG.lean(*h[3:]), FG.lean(k[3] + s._twist(t), k[4], k[5]))
        return c[t]
    def follow(s, c, at=(0, 0, 0), size=1.0):
        """seen from outside, after the clip c that the player's eyes see: blade, sheath and hands do the same, brought into the reach of the arms. What has keys of its own here goes its own way"""
        mine = {f.bone: f for f in s.frames}; shift = np.asarray(at, float) + [0, 5.0, 0]; wide = np.array([.62, .95, .45]) * size; pairs = {}
        for g in c.frames:
            if g.bone and s.data['bones'][s.names[g.bone]].get('hidden'): continue
            f = mine.get(g.bone) or s.frame(g.bone, g.grip); pairs[g] = f; mine[g.bone] = f
        if c.right.keys:
            xs = [(i / 30, float(np.clip(2.6 * (c.right.pose(min(i / 30, c.seconds)).at[0] - 7.5), -28, 28))) for i in range(int(c.seconds * 30) + 2)]; ts, v = (np.array(q) for q in zip(*xs)); w = np.exp(-.5 * ((ts[:, None] - ts[None]) / .05) ** 2); v = (w @ v) / w.sum(1); s.sway = lambda t: float(np.interp(t, ts, v))
        def near(g, t):                    # how much it belongs to what it lies in: 1 inside, soft on the way
            for i in range(9):
                for x in (t - i * .01, t + i * .01):
                    if 0 <= x <= c.seconds and g.inside(x) is not None: return g.inside(x), 1 - smooth(i / 8)
            return None, 0
        def place(g, f):
            def go(t):
                t = min(t, c.seconds); p = g.pose(t); spot = p.at + p.size * (p.turn @ (f.grip - g.grip)); q = Pose(shift + wide * spot, p.turn, f.size * p.size / g.size); o, w = near(g, t)
                if w > 0:
                    a, b = o.pose(t), pairs[o].pose(t); d = b.turn @ a.turn.T; k = b.size / a.size; v = Pose(b.apply(o.grip, pairs[o].grip) + k * (d @ (spot - a.at)), d @ p.turn, q.size); q = Pose(q.at + (v.at - q.at) * w, matrix(slerp(quat(q.turn), quat(v.turn), w)), q.size)
                for a in (c.right, c.left):       # what a hand holds comes no further than the arm goes
                    h = a._raw_on(t)
                    if h is not None and h[0] is g and w < 1:
                        e = q.apply(h[1], f.grip) - s._body(t).shoulder(a.side); n = np.linalg.norm(e); m = 8.4 + 1.2 * (1 - math.exp(-max(0, n - 8.4) / 1.2)) if n > 8.4 else n; q.at = q.at - e * (1 - m / n) * (1 - w)
                return q
            return go
        for g, f in pairs.items(): f.auto = place(g, f); f.auto_inside = lambda t, g=g: pairs.get(g.inside(min(t, c.seconds)))
        for a, b in ((c.right, s.right), (c.left, s.left)):
            if not a.keys: continue
            def go(t, a=a, b=b):
                t = min(t, c.seconds); p = a.pose(t); al = -p.turn[:, 2]; h = [(g, w) for g, w in a._holds(t) if g in pairs]; free = shift + wide * p.at; w = sum(x for _, x in h)
                spot = free * (1 - w)
                for g, x in h: q, r = g.pose(t), pairs[g].pose(t); spot = spot + x * (r.at + r.size / q.size * (r.turn @ (q.turn.T @ (p.at - q.at)))) if g.grip is pairs[g].grip or np.allclose(g.grip, pairs[g].grip) else spot + x * r.apply(g.grip + q.turn.T @ (p.at - q.at) / q.size, pairs[g].grip)
                return spot, unit(al), b._pole(None)
            b.auto = go
        return s
    def twist(s, keys):
        """clips from outside: the chest turns, degrees, to the player's right positive"""
        s.twists = keys; return s
    def _twist(s, t): return float(curve([k[0] for k in s.twists], [[k[1]] for k in s.twists], t)[0]) if s.twists else 0.
    def _like(s, t, other):
        """keys at t for all frames and both hands, as they are at the beginning of another clip"""
        mine = {f.bone: f for f in s.frames}; arm = lambda a: s.right if a.side == 'right' else s.left
        for g in other.frames:
            f = mine.get(g.bone)
            if f is None: continue
            if not g.keys: p = g.pose(0); f.key(t, p.at + p.size * (p.turn @ (f.grip - g.grip)), turn=p.turn); continue
            k = [k for k in g.keys if k['t'] <= 1e-9][-1]; o = k['on']
            if o is None: p = g.pose(0); f.key(t, p.at + p.size * (p.turn @ (f.grip - g.grip)), turn=p.turn)
            elif isinstance(o, Arm): f.in_hand(t, arm(o), k['at'], k['roll'], k['tilt'])
            else: f.ride(t, mine[o.bone], k['x'], k['via'])
        for a in (other.right, other.left):
            if not a.keys: continue
            k = dict([k for k in a.keys if k['t'] <= 1e-9][-1]); k['t'] = t; k['on'] = mine[k['on'].bone] if k['on'] is not None else None; arm(a)._add(k)
        for n in ('hips', 'chest', 'head', 'right_foot', 'left_foot'):
            if getattr(other, n).keys: getattr(s, n).keys.append((float(t), getattr(other, n).at(0), False)); getattr(s, n).keys.sort(key=lambda k: k[0])
        return s
    def start(s, other): return s._like(0, other)
    def end(s, other): return s._like(s.seconds, other)
    def rest_pose(s, grip):
        d = s.data['display']['firstperson_righthand']; x, y, z = d['rotation']; r = about((1, 0, 0), x) @ about((0, 1, 0), y) @ about((0, 0, 1), z)
        return Pose(np.array([8.96, -8.32, -11.52]) + d['translation'] + r @ (s.size * (np.asarray(grip, float) + [0, .16, 0])) , r, s.size)
    def frame(s, bone=None, grip=(0, 0, 0)):
        """None: the whole weapon"""
        f = Frame(s, bone, grip, s.size); s.frames.append(f)
        s.stills.update([bone] if bone else [b['name'] for b in s.data['bones'] if b['parent'] < 0]); return f
    def breathe(s, amount=1.0): s._amount = amount; return s
    def _breath(s, t):
        """hands are never quite still"""
        w = s._amount * smooth(t / .6) * smooth((s.seconds - t) / .6); return w * np.array([.10 * math.sin(2.1 * t + .4) + .05 * math.sin(4.7 * t), .13 * math.sin(2.9 * t + 1.3) + .05 * math.sin(5.9 * t + 2), .08 * math.sin(1.7 * t)]), None
    def still(s, *bones):
        """leaves the idle clip and stands as modelled"""
        s.stills.update(bones); return s
    def track(s, bone, rotation=None, position=None, scale=None, linear=False):
        """keys of a bone inside the weapon: [(second, (x, y, z)), ...] in degrees, model units, sizes. A bone named here leaves the idle clip altogether.
        Between the keys it runs softly and never past a key. linear=True: straight lines, for jumps (two keys 0.001 apart)"""
        for c, ks in enumerate((rotation, position, scale)):
            if ks: s.tracks.append((bone, c, sorted(((float(t), (v,) * 3 if np.isscalar(v) else tuple(v)) for t, v in ks), key=lambda k: k[0]), linear))
        return s
    def extra(s, name, of, parent=None, pivot=None, pick=None, shape=None, snap=False):
        """a bone that is seen only in this clip, with the painted faces of a bone the weapon has (nothing new on the texture). Give it a size with track() or it stays hidden.
        pick(corners 4x3) -> bool chooses faces. shape(face: 26 numbers) -> list of faces to put in its place (12 corners, 3 normal, 8 u v, paint, light, side). snap: gone at once when the clip is broken off (stand-ins for a real part), instead of shrinking. Returns the name"""
        faces = []; piv = None
        for b in ([of] if isinstance(of, str) else of):
            b = s.data['bones'][s.names[b]]; piv = piv or b['pivot']
            for i in range(0, len(b['quads']), 26):
                q = b['quads'][i:i + 26]
                if pick is None or pick(np.array(q[:12], float).reshape(4, 3)):
                    for f in shape(q) if shape else [q]: faces += [round(float(v), 4) for v in f[:23]] + [int(v) for v in f[23:26]]
        if name in s.names: raise SystemExit(f'the bone {name} is there already, take another name')
        s.names[name] = len(s.data['bones']); s.data['bones'].append(dict(name=name, parent=s.names[parent] if parent else -1, pivot=list(pivot if pivot is not None else piv), rotation=[0, 0, 0], quads=faces, hidden=True, **(dict(snap=True) if snap else {}))); return name
    def paint(s, picture):
        """a picture of your own (PIL, RGBA) is put under the weapon's texture. Returns its number for plane()"""
        import numpy as np
        a = np.asarray(picture.convert('RGBA')); s.new.append(a); s.data['sprites'].append([0, 0]); return len(s.data['sprites']) - 1
    def plane(s, name, size, paint=None, light=None, parent=None, pivot=(0, 0, 0), at=(0, 0, 0)):
        """a hidden flat bone, seen from both sides, that looks along +Z: size (wide, high) in model units, middle at 'at'. paint: solid picture, light: picture that shines (may be see-through)"""
        (h, w) = s.new[(paint if paint is not None else light) - s.first['sprites']].shape[:2]; x, y, z = at; a, b = size[0] / 2, size[1] / 2
        q = [x - a, y + b, z, x + a, y + b, z, x + a, y - b, z, x - a, y - b, z, 0, 0, 1, 0, 0, w, 0, w, h, 0, h, -1 if paint is None else paint, -1 if light is None else light, 5]
        if name in s.names: raise SystemExit(f'the bone {name} is there already, take another name')
        s.names[name] = len(s.data['bones']); s.data['bones'].append(dict(name=name, parent=s.names[parent] if parent else -1, pivot=list(pivot), rotation=[0, 0, 0], quads=q, hidden=True)); return name
    def trail(s, bones, frame, stiff=220., damp=9., gravity=0., loose=.75, most=70.):
        """a cord, chain or ribbon: a row of bones, each the child of the one before. It follows the frame late, swings out and settles.
        stiff: how hard it wants back to its modelled shape, loose: how much less towards the end (0..1), gravity: eye units per second squared, downwards"""
        B = s.data['bones']; at = np.array([B[s.names[b]]['pivot'] for b in bones], float); d = at[-1] - at[-2]; at = np.vstack([at, at[-1] + d]); n = len(at); h = 1 / 240
        ln = np.linalg.norm(np.diff(at, axis=0), axis=1); k = stiff * (1 - loose * np.arange(n) / (n - 1)) ** 1.5; goal = lambda t: np.array([frame.pose(t).apply(p, frame.grip) for p in at]); p = goal(0); v = np.zeros_like(p); out = [[] for _ in bones]; last = p.copy()
        for i in range(int(round(s.seconds / h)) + 1):
            t = min(i * h, s.seconds); g = goal(t); vg = (g[0] - last[0]) / h if i else np.zeros(3); last = g
            v += (k[:, None] * (g - p) - damp * (v - vg * .35) + [0, -gravity, 0]) * h; p2 = p + v * h; p2[0] = g[0]; size = frame.pose(t).size
            for j in range(1, n): e = p2[j] - p2[j - 1]; p2[j] = p2[j - 1] + e / max(np.linalg.norm(e), 1e-9) * ln[j - 1] * size
            v = (p2 - p) / h; p = p2
            if i % 8 == 0:
                R = frame.pose(t).turn; 
                for j in range(len(bones)):
                    a, b = unit(at[j + 1] - at[j]), unit(R.T @ (p[j + 1] - p[j])); x = np.cross(a, b); w = math.degrees(math.atan2(np.linalg.norm(x), a @ b)); r = about(x, min(w, most)) if w > .01 else np.eye(3); y = math.asin(max(-1, min(1, -r[2, 0]))); out[j].append((t, tuple(np.degrees([math.atan2(r[2, 1], r[2, 2]), y, math.atan2(r[1, 0], r[0, 0])])))); R = R @ r
        for b, ks in zip(bones, out): s.tracks.append((b, 0, thin(ks, .25), True))
        return s
    def keep_in_swing(s, *bones):
        """these go on with the idle clip while the weapon strikes, instead of standing still or jumping afterwards"""
        for k in ('swing', 'swing_left'):
            if k in s.data['animations']:
                c = s.data['animations'][k]; c['keep'] = sorted(set(c.get('keep', [])) | {s.names[b] for b in bones})
        return s

    def bake(s):
        s._cache = {}; n = math.ceil(s.seconds * RATE - 1e-6) + 1; num = lambda v, k: (lambda x: int(x) if x == int(x) else x)(round(float(v), k))
        def path(thing, a=0, b=None, room=False, **more):
            i0 = math.ceil(a * RATE - 1e-6); i1 = n - 1 if b is None else math.ceil(b * RATE - 1e-6) - 1; out = []; last = None
            for i in range(i0, max(i0, i1) + 1):
                p = thing.pose(min(i / RATE, s.seconds))
                if s.is_body and not room: b = s._body(min(i / RATE, s.seconds)); p = Pose(b.out(p.at), b.C.T @ p.turn, p.size)
                q = quat(p.turn)
                if 'grip' in more: p = Pose(p.at + p.size * (p.turn @ (np.array(more['grip'], float) - thing.grip)), p.turn, p.size)
                if last is not None and q @ last < 0: q = -q
                last = q; out += [num(v, 3) for v in p.at] + [num(v, 5) for v in q] + [num(p.size, 5)]
            return dict(**{'from': num(i0 / RATE, 5)}, rate=RATE, poses=out, **more)
        c = dict(length=s.seconds, still=sorted(s.names[b] for b in s.stills), tracks=[], frames=[], right=[path(s.right)] if s.right.keys or s.right.auto else [], left=[path(s.left)] if s.left.keys or s.left.auto else [])
        for f in s.frames:
            b = s.names[f.bone] if f.bone else -1; c['frames'].append(path(f, *(f.window or (0, None)), room=bool(f.bone and s.data['bones'][b].get('hidden')), bone=b, grip=[num(v, 4) for v in s.held.get(f.bone, f.grip)]))
            if f.bone and s.name != 'inspect' or s.loop is None:
                on = [f.inside(min(i / RATE, s.seconds)) for i in range(n)]; w = []
                for i, o in enumerate(on):
                    if o is None: continue
                    if w and w[-1][1] == i - 1: w[-1][1] = i
                    else: w.append([i, i])
                if w: c['frames'][-1]['inside'] = [[num(a / RATE, 4), num(b / RATE, 4)] for a, b in w]
        if s.loop: c['loop'] = True
        for k in ('next', 'home', 'leaves'):
            if getattr(s, k) is not None: c[k] = getattr(s, k)
        if s.is_body:
            fig = dict(hips=[], chest=[], head=[], right_foot=[], left_foot=[], right_elbow=[], left_elbow=[]); s.right.far, s.left.far = {}, {}; last = {}
            def turn(n, m): q = quat(m); q = -q if n in last and q @ last[n] < 0 else q; last[n] = q; return q
            for i in range(n):
                t = min(i / RATE, s.seconds); b = s._body(t); h = s.head.at(t)
                fig['hips'].append([*b.shift, *turn('hips', b.H)]); fig['chest'].append(turn('chest', b.H.T @ b.C)); fig['head'].append(turn('head', FG.lean(*h[3:])))
                for a in ('right', 'left'): fig[a + '_foot'].append(getattr(s, a + '_foot').at(t)); arm = getattr(s, a); fig[a + '_elbow'].append(arm.bones(t)[5] if arm.keys or arm.auto else FG.ELBOW[a])
            for a in (s.right, s.left):
                if a.far: print(f'- {s.name}, outside: the {a.side} arm is too short by up to {max(a.far.values()):.1f} pixels, {min(a.far):.2f} to {max(a.far):.2f} s. Bring the places in body=(..) of this cut closer to the chest, which is at (0, 0, 0)')
            for k, v in fig.items(): v = np.round(np.array(v, float), 4); fig[k] = [num(x, 4) for x in (v[:1] if np.ptp(v, axis=0).max() < 1e-4 else v).ravel()]
            c['figure'] = fig
        for bone, ch, ks, linear in s.tracks:
            if not linear: ks = thin([(i / RATE, curve([k[0] for k in ks], [k[1] for k in ks], i / RATE)) for i in range(n)], (.04, .015, .004)[ch])
            c['tracks'].append(dict(bone=s.names[bone], channel=ch, times=[num(t, 4) for t, _ in ks], values=[num(x, 4) for _, v in ks for x in v], curved=[0] * len(ks)))
        return c
    def write(s, folder=None):
        """into weapon.json, or as a copy into another folder. The .bbmodel stays as it is"""
        s.data['animations']['inspect'] = s.bake(); s.save(folder); return folder or s.folder
    def save(s, folder=None):
        from PIL import Image
        to = folder or s.folder; os.makedirs(to, exist_ok=True); W, H = s.first['texture']; tex = np.asarray(Image.open(os.path.join(s.folder, 'texture.png')).convert('RGBA'))[:H, :W]
        if s.new:
            x = y = row = 0; W2 = max(W, max(a.shape[1] for a in s.new))
            for i, a in enumerate(s.new):
                h, w = a.shape[:2]
                if x + w > W2: x, y, row = 0, y + row, 0
                s.data['sprites'][s.first['sprites'] + i] = [x, H + y]; x += w; row = max(row, h)
            big = np.zeros((H + y + row, W2, 4), np.uint8); big[:H, :W] = tex
            for i, a in enumerate(s.new): x, y = s.data['sprites'][s.first['sprites'] + i]; big[y:y + a.shape[0], x:x + a.shape[1]] = a
            tex = big; s.data['own'] = s.first; s.data['texture'] = [tex.shape[1], tex.shape[0]]
        with open(os.path.join(to, 'weapon.json'), 'w') as f: json.dump(s.data, f, separators=(',', ':'))
        if folder or s.new or os.path.getsize(os.path.join(to, 'texture.png')) and Image.open(os.path.join(to, 'texture.png')).size != (tex.shape[1], tex.shape[0]): Image.fromarray(tex, 'RGBA').save(os.path.join(to, 'texture.png'), optimize=True)
        a = s.data['animations'].get('inspect'); inspect = f"inspect {a['length']} s, " if a else ''; print(f"{os.path.basename(s.folder)}: {inspect}{os.path.getsize(os.path.join(to, 'weapon.json')) // 1024} KB, written to {to}"); return to


class Stance:
    """a hold and its cuts, with or without a sheath"""
    NAMES = ('hold_sheathed', 'iai', 'hold_drawn', 'sheathe', 'inspect')
    ALIAS = dict(hold='hold_sheathed', ready='hold_drawn', draw='iai', back='sheathe')
    def __init__(s, folder, blade=None, sheath=None):
        s.base = Clip(folder, 1); s.base.data.pop('stance', None)
        s.blade, s.sheath, s.eyes, s.bodies, s.wait, s.hanging = blade, sheath, {}, {}, 2.0, None; s.data, s.names = s.base.data, s.base.names
    def clip(s, name, seconds, loop=None): name = s.ALIAS.get(name, name); c = s.eyes[name] = Clip(None, seconds, s.base, False, name.startswith('hold_') if loop is None else loop, name + ''); c.name = name if name != 'inspect' else 'inspect_'; return c
    def body(s, name, seconds=None, loop=None): name = s.ALIAS.get(name, name); seconds = seconds or s.eyes[name].seconds; c = s.bodies[name] = Clip(None, seconds, s.base, True, name.startswith('hold_') if loop is None else loop, name); c.name = name if name != 'inspect' else 'inspect_'; return c
    def set(s, wait=None): s.wait = wait if wait is not None else s.wait; return s
    def hip(s, at, point, face, grip=(0, 0, 0)):
        """the sheath at the left hip, in the body's space, when the left hand holds something else"""
        s.hanging = (at, turn_of(point, face), np.asarray(grip, float)); return s
    def write(s, folder=None):
        num = lambda v: round(float(v), 5); led = [b for b in (s.blade, s.sheath) if b or b is s.blade]; o = dict(blade=s.names[s.blade] if s.blade else -1, sheath=s.names[s.sheath] if s.sheath else -2, wait=s.wait, combo=sorted((n for n in s.eyes if n.startswith('combo_')), key=lambda n: int(n[6:])), eyes={}, body={})
        first = s.eyes.get('hold_sheathed') or next(iter(s.eyes.values())); held = {f.bone: f.grip for f in first.frames if f.bone in led}   # the same point of the model in all clips: between two clips the game goes straight from one to the other there
        for kind, clips in (('eyes', s.eyes), ('body', s.bodies)):
            for n, c in clips.items():
                c.held = held
                have = {f.bone for f in c.frames}
                for b in led:
                    if b not in have: raise SystemExit(f'{kind} {n}: no way for {b}')
                if not (c.right.keys or c.right.auto): raise SystemExit(f'{kind} {n}: the right hand needs keys')
                o[kind][n] = c.bake()
        if 'hold_sheathed' not in o['eyes']: raise SystemExit('a stance needs the clip hold')
        if not o['combo'] and 'iai' not in o['eyes']: print('no cut yet: combo_1')
        if s.hanging:
            a, m, g = s.hanging; z = float(s.data['display']['thirdperson_righthand']['scale'][0]); a = np.asarray(a, float) + z * (m @ (held[s.sheath] - g)); o['hip'] = [num(v) for v in (*a, *quat(m), z)]
        s.data['stance'] = o; return s.base.save(folder)
