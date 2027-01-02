"""The weapon as the game draws it in first person, with both arms."""
import json, math, os
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from kit import fast
from inspect_kit import quat, matrix, slerp, euler, about, smooth, Pose
INTO, OUT, NEAR = .15, .18, .8
NEARZ = NEAR

# ---------------------------------------------------------------- the weapon, posed as AnimatedWeapons.java does it

def key(track, t):
    ts = track['t']; v = track['v']; i = int(np.searchsorted(ts, t, side='right'))
    if i == 0: return v[0]
    if i == len(ts): return v[-1]
    a, b = v[i - 1], v[i]
    if ts[i] - ts[i - 1] < .002: return a          # a switch, nothing in between
    k = (t - ts[i - 1]) / (ts[i] - ts[i - 1])
    if not track['c'][i]: return a + (b - a) * k
    p = v[i - 2] if i > 1 else a; n = v[i + 1] if i + 1 < len(ts) else b
    return .5 * (2 * a + (b - p) * k + (2 * p - 5 * a + 4 * b - n) * k * k + (3 * a - p - 3 * b + n) * k ** 3)

class Weapon:
    def __init__(s, folder):
        if not os.path.exists(os.path.join(folder, 'weapon.json')):
            d = os.path.join(folder, 'java', 'animated_weapons'); folder = os.path.join(d, sorted(os.listdir(d))[0])
        s.set(json.load(open(os.path.join(folder, 'weapon.json'))), np.asarray(Image.open(os.path.join(folder, 'texture.png')).convert('RGBA')))
    def set(s, d, tex):
        s.d, s.tex = d, tex; B = d['bones']; s.n = len(B); s.parent = [b['parent'] for b in B]; s.pivot = np.array([b['pivot'] for b in B], float); s.names = [b['name'] for b in B]; s.hidden = [bool(b.get('hidden')) for b in B]; s.snap = np.array([bool(b.get('snap')) for b in B])
        s.rest = np.zeros((s.n, 9)); s.rest[:, :3] = [b['rotation'] for b in B]; s.rest[:, 6:] = [[0 if b.get('hidden') else 1] * 3 for b in B]
        q = [np.array(b['quads'], float).reshape(-1, 26) for b in B]; s.bone = np.concatenate([np.full(len(x), i) for i, x in enumerate(q)]).astype(int); q = np.concatenate(q)
        s.P, s.N, s.uv, s.base, s.glow, s.side = q[:, :12].reshape(-1, 4, 3), q[:, 12:15], q[:, 15:23].reshape(-1, 4, 2), q[:, 23].astype(int), q[:, 24].astype(int), q[:, 25].astype(int)
        lo, hi = s.uv.min(1, keepdims=True), s.uv.max(1, keepdims=True); s.uv = s.uv + np.where(s.uv == lo, .02, -.02)
        s.line = d['timeline']; s.sprites = np.array([[sp if len(sp) == 2 else sp[2 * f:2 * f + 2] for sp in d['sprites']] for f in sorted(set(s.line))]); s.frames = {f: i for i, f in enumerate(sorted(set(s.line)))}
        s.clips = {k: dict(c, tracks=s.tracks(c)) for k, c in d['animations'].items()}
        for c in s.clips.values(): s.paths(c)
        s.stance = d.get('stance') and dict(d['stance'], **{k: {n: s.paths(dict(c, tracks=s.tracks(c))) for n, c in d['stance'][k].items()} for k in ('eyes', 'body')})
    def tracks(s, c): return [dict(b=t['bone'], ch=t['channel'], t=np.array(t['times'], float), v=np.array(t['values'], float).reshape(-1, 3), c=t['curved']) for t in c['tracks']]
    def paths(s, c):
        for w in ('frames', 'right', 'left'): c[w] = [dict(p, v=np.array(p['poses'], float).reshape(-1, 8)) for p in c.get(w, [])]
        return c
    def move(s, clip, t, out):
        for k in clip['tracks']:
            v = key(k, t); a = k['ch'] * 3
            if k['ch'] == 0: out[k['b'], :3] += v
            else: out[k['b'], a:a + 3] = v
    def idle(s, now):
        out = s.rest.copy(); c = s.clips.get('idle')
        if c: s.move(c, now % c['length'], out)
        return out
    def over(s, clip, t, idling):
        out = idling.copy(); own = {k['b'] for k in clip['tracks']} | set(clip.get('still', []))
        for b in own: out[b] = s.rest[b]
        s.move(clip, t, out); return out
    def resting(s):
        d = s.d['display']['firstperson_righthand']; x, y, z = d['rotation']; m = np.eye(4); m[:3, :3] = about((1, 0, 0), x) @ about((0, 1, 0), y) @ about((0, 0, 1), z) @ np.diag(d['scale']); m[:3, 3] = np.array([8.96, -8.32, -11.52]) + d['translation'] + m[:3, :3] @ [0, .16, 0]; return m
    def place(s, pose, root, frames=(), t=0, w=0):
        """a 4x4 matrix for every bone, model -> eye"""
        out = [None] * s.n; whole = now(frames, -1, t)
        if whole: root = mix(root, whole, t, w)
        for b in range(s.n):
            r, p, z = pose[b, :3], pose[b, 3:6], pose[b, 6:]; m = np.eye(4); m[:3, :3] = euler(r) * z; m[:3, 3] = s.pivot[b] + p - m[:3, :3] @ s.pivot[b]
            up = root if s.parent[b] < 0 else out[s.parent[b]]; f = now(frames, b, t)
            if f: up = mix(up, f, t, 1 if s.hidden[b] else w)
            out[b] = up @ m
        return np.array(out)

def now(paths, bone, t):
    for p in paths:
        if p.get('bone', -1) == bone and p['from'] - 1e-4 <= t < p['from'] + len(p['v']) / p['rate']: return p
def at(path, t):
    v = path['v']; k = min(len(v) - 1, max(0, (t - path['from']) * path['rate'])); i = min(int(k), max(0, len(v) - 2)); j = min(i + 1, len(v) - 1); k -= i; a, b = v[i], v[j]
    return a[:3] + (b[:3] - a[:3]) * k, slerp(a[3:7], b[3:7], k), a[7] + (b[7] - a[7]) * k
def mix(up, path, t, w):
    spot, q, size = at(path, t); g = np.array(path['grip'], float)
    if w < 1:
        old = np.linalg.norm(up[:3, 0])
        if old > 1e-5: q = slerp(quat(up[:3, :3] / old), q, w); size = old + (size - old) * w; a = up[:3, :3] @ g + up[:3, 3]; spot = a + (spot - a) * w
    m = np.eye(4); m[:3, :3] = matrix(q) * size; m[:3, 3] = spot - m[:3, :3] @ g; return m

# ---------------------------------------------------------------- the arm of the player

def skin():
    """a plain figure of our own: bare hand, cuff, dark sleeve. Placed as Minecraft's skins are"""
    t = np.zeros((64, 64, 4), np.uint8); rng = np.random.default_rng(4)
    def side(x, y, w, h, light):
        for j in range(h):
            for i in range(w):
                c = np.array((74, 82, 98) if j < 7 else (196, 190, 178) if j == 7 else (201, 153, 121), float); c = c * light * (1 + .05 * rng.integers(-1, 2)) * (.93 if i in (0, w - 1) else 1) * (.95 if j == h - 1 else 1); t[y + j, x + i] = (*c.clip(0, 255), 255)
    for u, v, w in ((40, 16, 4), (32, 48, 4)):
        for i, l in enumerate((.94, 1, .94, .97)): side(u + 4 * i, v + 4, 4, 12, l)
        t[v:v + 4, u + 4:u + 8] = (74, 82, 98, 255); t[v:v + 4, u + 8:u + 12] = (186, 140, 110, 255)
    def plain(x, y, w, h, c):
        for j in range(h):
            for i in range(w): t[y + j, x + i] = (*(np.array(c, float) * (1 + .04 * rng.integers(-1, 2))).clip(0, 255), 255)
    plain(8, 0, 16, 8, (70, 50, 38)); plain(0, 8, 32, 8, (201, 153, 121)); plain(0, 8, 32, 2, (70, 50, 38)); plain(24, 8, 8, 8, (70, 50, 38)); plain(0, 8, 3, 6, (70, 50, 38)); plain(21, 8, 3, 6, (70, 50, 38)); plain(9, 12, 2, 1, (240, 240, 240)); plain(13, 12, 2, 1, (240, 240, 240)); plain(10, 12, 1, 1, (50, 70, 110)); plain(13, 12, 1, 1, (50, 70, 110))
    plain(16, 16, 24, 16, (82, 90, 106)); plain(16, 30, 24, 2, (52, 44, 40)); plain(0, 16, 16, 16, (56, 58, 74)); plain(16, 48, 16, 16, (56, 58, 74)); plain(0, 29, 16, 3, (44, 38, 36)); plain(16, 61, 16, 3, (44, 38, 36))
    return t

def box(u, v, lo, hi, w, h=12, d=4):
    (x0, y0, z0), (x1, y1, z1) = lo, hi
    a, b, c, e, f, g, i, j = (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1); k, l, m = u + d, u + d + w, v + d; P, U, N = [], [], []
    for q, u0, v0, u1, v1, n in (((g, f, a, b), k, v, l, m, (0, -1, 0)), ((c, e, j, i), l, m, l + w, v, (0, 1, 0)), ((a, f, j, e), u, m, k, m + h, (-1, 0, 0)), ((b, a, e, c), k, m, l, m + h, (0, 0, -1)), ((g, b, c, i), l, m, l + d, m + h, (1, 0, 0)), ((f, g, i, j), l + d, m, l + d + w, m + h, (0, 0, 1))):
        P.append(q); U.append(((u1, v0), (u0, v0), (u0, v1), (u1, v1))); N.append(n)
    return np.array(P, float), np.array(U, float), np.array(N, float)

def arm(right, slim):
    """faces around the middle of the fist: x to the side, y towards the fist, z back"""
    w = 3 if slim else 4; x0 = (-2 if slim else -3) if right else -1; c = (-.5 if slim else -1) * (1 if right else -1); P, U, N = box(*((40, 16) if right else (32, 48)), (x0, -2, -2), (x0 + w, 10, 2), w); return P - [c, 8, 0], U, N
SKIN = skin()

# ---------------------------------------------------------------- drawing

def fill(img, zb, P, UV, NR, S, TEX, focus, glow, blend): fast.fill(img, zb, P, UV, NR, S, TEX, focus, NEARZ, glow, blend)

L0, L1 = np.array([.2, 1, -.7]) / np.linalg.norm([.2, 1, -.7]), np.array([-.2, 1, .7]) / np.linalg.norm([-.2, 1, .7])
def lit(n): n = n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-9); return np.minimum(1, .4 + .6 * (np.maximum(0, n @ L0) + np.maximum(0, n @ L1)))

def scenery(W, H):
    y = (np.arange(H) + .5) / H; img = np.zeros((H, W, 3), np.float32); k = np.clip(y / .5, 0, 1)[:, None]; img[:] = (np.array([120, 160, 226]) * (1 - k) + np.array([186, 210, 240]) * k)[:, None]
    g = y > .5; d = .5 / np.maximum(y - .5, 1e-3); xs = (np.arange(W) + .5 - W / 2) / H; X = xs[None] * d[:, None] * 2; Z = d[:, None] * np.ones((1, W)); c = ((np.floor(X * 2.2) + np.floor(Z * 2.2)) % 2); f = np.exp(-d / 14)[:, None]
    ground = np.array([106, 140, 74]) + (c * f)[..., None] * 7; far = np.clip((d - 6) / 30, 0, 1)[:, None, None]; img[g] = (ground * (1 - far) + np.array([170, 198, 214]) * far)[g]; return img

class View:
    def __init__(s, weapon, size=960, wide=False, slim=False, left=False, sharp=2, plain=False):
        s.w, s.W, s.H, s.slim, s.left, s.ss = weapon, size, round(size * (9 / 21 if wide else 9 / 16) / 2) * 2, slim, left, sharp; s.focus = s.H * sharp / 2 / math.tan(math.radians(35)); s.back = scenery(s.W * sharp, s.H * sharp)
        if plain: s.back[:] = (24, 27, 36)
    def state(s, t, now_, cancel=None):
        """bones and arms t seconds after the start; now_: the clock of the idle clip. t None: at rest"""
        w = s.w; pose = w.idle(now_); root = w.resting(); c = w.clips.get('inspect')
        if t is None or c is None or t < 0: return w.place(pose, root), {}
        end = min(c['length'], cancel if cancel is not None else 1e9); k = smooth(t / INTO); sec = t
        if t > end:
            g = 1 - (t - end) / OUT
            if g <= 0: return w.place(pose, root), {}
            k *= g * g * (3 - 2 * g); sec = min(c['length'], end + min(.06, (t - end) * .5))
        o = w.over(c, sec, pose); step = o - pose
        if k < 1: step[:, :3] -= 360 * np.round(step[:, :3] / 360)
        if t > end: step[:, 6:][w.snap | (o[:, 6:].max(1) < .01) & (pose[:, 6:].min(1) > .01)] = 0
        m = w.place(pose + step * k, root, c['frames'], sec, k); arms = {}
        for side in ('right', 'left'):
            p = now(c[side], -1, sec)
            if p:
                a, q, _ = at(p, sec); r = matrix(q)
                if t > end: a = a + r @ [0, -12 * (1 - k), 0] + [0, -5 * (1 - k), 0]
                arms[side] = (a, r)
        return m, arms
    def draw(s, state, now_, hud=True, parts=()):
        w = s.w; M, arms = state; W, H = s.W * s.ss, s.H * s.ss; img = s.back.copy(); zb = np.zeros((H, W)); mir = np.diag([-1, 1, 1.]) if s.left else np.eye(3)
        for side, (a, r) in arms.items():
            right = (side == 'right') != s.left; r2 = mir @ r @ mir; a2 = mir @ a; P, U, N = arm(right, s.slim); fill(img, zb, P @ r2.T + a2, U, lit(N @ r2.T), np.zeros((6, 2)), SKIN, s.focus, False, False)
        for P, U, N in parts: fill(img, zb, P, U, lit(N), np.zeros((len(P), 2)), SKIN, s.focus, False, False)
        A, T = M[:, :3, :3], M[:, :3, 3]; seen = (A ** 2).sum((1, 2)) > 1e-5; f = seen[w.bone]; b = w.bone[f]; P = (np.einsum('nij,nkj->nki', A[b], w.P[f]) + T[b][:, None]) @ mir.T
        det = np.linalg.det(A); inv = np.array([np.linalg.pinv(a).T if d else a for a, d in zip(A, seen)]); N = np.einsum('nij,nj->ni', inv[b], w.N[f]) @ mir.T; side = w.side[f]; n = np.cross(P[:, 1] - P[:, 0], P[:, 3] - P[:, 0]); sg = np.where(det[b] < 0, -1, 1) * (-1 if s.left else 1)
        toward = -(n * P[:, 0]).sum(1) * sg >= 0; show = (side < 6) | toward; N = np.where(((side >= 4) & ~toward & (side > 1))[:, None], -N, N); spr = w.sprites[w.frames[w.line[int(now_ * 20) % len(w.line)]]]; order = np.arange(len(P))
        for which, glow in ((w.base[f], False), (w.glow[f], True)):
            ok = show & (which >= 0); S = spr[np.maximum(which, 0)]; ok &= S[:, 0] >= 0; fill(img, zb, P[ok], w.uv[f][ok], lit(N[ok]), S[ok].astype(float), w.tex, s.focus, glow, bool(w.d['translucent']))
        out = Image.fromarray(img.reshape(s.H, s.ss, s.W, s.ss, 3).mean((1, 3)).clip(0, 255).astype(np.uint8))
        if hud:
            d = ImageDraw.Draw(out, 'RGBA'); u = max(1, round(s.H / 270)); x, y = s.W // 2, s.H // 2; d.rectangle((x - 4.5 * u, y - u / 2, x + 4.5 * u, y + u / 2), fill=(255, 255, 255, 150)); d.rectangle((x - u / 2, y - 4.5 * u, x + u / 2, y + 4.5 * u), fill=(255, 255, 255, 150))
            for i in range(9): d.rectangle((x - 91 * u + i * 20 * u, s.H - 22 * u, x - 91 * u + (i + 1) * 20 * u, s.H - 1), fill=(20, 20, 20, 60), outline=(160, 160, 160, 110), width=u)
        return out
    def shot(s, t, idle=0., cancel=None, hud=True): n = idle + (t or 0); return s.draw(s.state(t, n, cancel), n, hud)

def label(im, text):
    d = ImageDraw.Draw(im); 
    try: f = ImageFont.truetype('DejaVuSans.ttf', 15)
    except OSError: f = ImageFont.load_default()
    d.rectangle((0, 0, d.textlength(text, font=f) + 8, 20), fill=(18, 20, 28)); d.text((4, 1), text, (235, 235, 240), font=f); return im
def sheet(ims, cols):
    w, h = ims[0].size; o = Image.new('RGB', (cols * (w + 4) - 4, -(-len(ims) // cols) * (h + 4) - 4), (18, 20, 28))
    for i, m in enumerate(ims): o.paste(m, (i % cols * (w + 4), i // cols * (h + 4)))
    return o
