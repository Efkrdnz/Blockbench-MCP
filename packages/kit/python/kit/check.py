"""Finds what the eye misses. Says only what is wrong, where, and what helps."""
import numpy as np, math, re
from .core import *
from .core import FACES, CFG
from . import view, motion, fast, gameview
LENGTH = dict(dagger=(45, 75), sword=(100, 130), katana=(105, 145), greatsword=(135, 180), axe=(110, 155), hammer=(110, 155), scythe=(140, 190), staff=(150, 210), spear=(150, 220))
def _isfx(n): return BONES[n].get('fx') or (BONES[n]['parent'] and _isfx(BONES[n]['parent']))
def _comp(m):
    """connected areas of a mask, without scipy"""
    lab = np.zeros(m.shape, int); n = 0; sizes = []
    for y, x in zip(*np.nonzero(m)):
        if lab[y, x]: continue
        n += 1; lab[y, x] = n; st = [(y, x)]; c = 0
        while st:
            a, b = st.pop(); c += 1
            for d, e in ((a + 1, b), (a - 1, b), (a, b + 1), (a, b - 1), (a + 1, b + 1), (a - 1, b - 1), (a + 1, b - 1), (a - 1, b + 1)):
                if 0 <= d < m.shape[0] and 0 <= e < m.shape[1] and m[d, e] and not lab[d, e]: lab[d, e] = n; st.append((d, e))
        sizes.append(c)
    return lab, sizes
def heavy(most=5):
    """the pieces with the most cubes"""
    n = {}
    for b in BOXES: k = re.sub(r'\d+$', '', re.sub(r'_(ridge|top|rim|bevel|flat|back|edge)$|(?<=\d)[fb]$|[fb]?_c$|[fb]$', '', re.split(r'(?<!c)_c?\d', b.name)[0])); n[k] = n.get(k, 0) + 1
    return sorted(n.items(), key=lambda x: -x[1])[:most]
def model_notes():
    out = []; solid = [b for b in BOXES if not _isfx(b.bone)]; C = np.array([(b.c + s * b.a * b.size[0] / 2 + t * b.b * b.size[1] / 2) for b in solid for s in (-1, 1) for t in (-1, 1)]); u0, u1 = C[:, 0].min(), C[:, 0].max(); L = u1 - u0; lo, hi = LENGTH.get(CFG['kind'], (100, 150))
    if not lo * .9 <= L <= hi * 1.1: out.append(f'length {L:.0f}: a {CFG["kind"]} is {lo} to {hi} units long. Shorter means fewer texels, so less detail')
    if len(BOXES) > 1100: out.append(f'{len(BOXES)} cubes: over 1100 it gets slow. Most are in ' + ', '.join(f'{n} ({k})' for n, k in heavy()) + '. Fewer cuts on long curves, fewer sides on small parts')
    g = CFG['grip']
    for b in solid:
        if abs(b.c[0] - g[0]) < 4.5 and b.size[0] < 30 and np.hypot(b.c[1] - g[1], b.c[2]) > 4.2 and np.hypot(b.c[1] - g[1], b.c[2]) < 6.5: out.append(f'{b.name} is in the way of the fist (keep 7 units round the grip free, 6 units to either side along it)'); break
    size = (1300, 700)
    # pieces that touch nothing
    m = None
    for k in (dict(), dict(yaw=90), dict(yaw=35, pitch=25)):
        a = np.asarray(view.shot(size=size, ss=1, fx=False, flat=(255, 255, 255), bg=(0, 0, 0), **k))[..., 0] > 0; lab, s = _comp(a); s = sorted(s, reverse=True); m = min(m, len(s)) if m else len(s)
        if k == {}: a0, lab0 = a, lab
    if m > 1: big = np.bincount(lab0.ravel())[1:].argmax() + 1; v = view.shot(size=size, ss=1, fx=False, flat=(255, 255, 255), bg=(0, 0, 0)).info['view']; sc = min(size[0] / (v[2] - v[0]), size[1] / (v[3] - v[1])); loose = [(float((np.nonzero(lab0 == i)[1].mean() - size[0] / 2) / sc + (v[0] + v[2]) / 2), float((size[1] / 2 - np.nonzero(lab0 == i)[0].mean()) / sc + (v[1] + v[3]) / 2)) for i in range(1, lab0.max() + 1) if i != big and (lab0 == i).sum() > 6][:3]; loose and out.append('pieces hang in the air near (u, v) ' + ', '.join(f'({x:.0f}, {y:.0f})' for x, y in loose) + ': join them, or hold them with something seen')
    # cracks: thin lines of background inside the shape
    for nm, k in (('front', {}), ('angle', dict(yaw=32, pitch=14)), ('below', dict(yaw=-50, pitch=-10))):
        im = view.shot(size=size, ss=1, fx=False, flat=(255, 255, 255), bg=(0, 0, 0), **k); a = np.asarray(im)[..., 0] > 0; p = np.pad(a, 2); thin = ~a & ((p[2:-2, 1:-3] & p[2:-2, 3:-1]) | (p[1:-3, 2:-2] & p[3:-1, 2:-2])); n = int(thin.sum())
        if n > 110: v = im.info['view']; sc = min(size[0] / (v[2] - v[0]), size[1] / (v[3] - v[1])); ys, xs = np.nonzero(thin); xs = (xs - size[0] / 2) / sc + (v[0] + v[2]) / 2; ys = np.median((size[1] / 2 - ys) / sc + (v[1] + v[3]) / 2); out.append(f'cracks seen from {nm}, mostly {"" if nm == "front" else "about "}u {np.percentile(xs, 25):.0f} to {np.percentile(xs, 75):.0f}, v {ys:.0f} ({n} pixels; look --zoom there, --views {nm if nm != "below" else "under"}): cover the joint with a bar, or let the faces share their corners. Nothing to see there? Then leave it'); break
    # faces in one plane flicker
    bad = {}
    for k in (dict(), dict(yaw=35, pitch=20), dict(yaw=90)):
        a = np.asarray(view.shot(size=size, ss=1, fx=False, **k)).astype(int); BOXES.reverse(); b = np.asarray(view.shot(size=size, ss=1, fx=False, **k)).astype(int); BOXES.reverse(); d = np.abs(a - b).max(-1) > 24
        if d.sum() > 60:
            v = view.shot(size=(65, 35), ss=1, fx=False, **k).info['view']; sc = min(size[0] / (v[2] - v[0]), size[1] / (v[3] - v[1])); y, x = np.nonzero(d); bad[int(d.sum())] = (np.median((x - size[0] / 2) / sc + (v[0] + v[2]) / 2), np.median((size[1] / 2 - y) / sc + (v[1] + v[3]) / 2))
    if bad: n = max(bad); out.append(f'two faces lie in the same plane and will flicker, near u {bad[n][0]:.0f}, v {bad[n][1]:.0f} ({n} pixels): move one by .06')
    return out
def paint_notes():
    out = []; im = np.asarray(view.shot(size=(1300, 600), ss=1, fx=False, bg=(1, 2, 3))).astype(float); on_ = ~(im == (1, 2, 3)).all(-1); c = im[on_]; lum = c @ (.3, .59, .11); dark, light = (lum < 42).mean(), (lum > 170).mean()
    if dark > .5: out.append(f'{dark:.0%} of the front is nearly black: at night only a shadow is seen. Lift the ramps by one or two steps, light the borders')
    if light < .02: out.append('nothing on it is light: give the cutting edge and a few borders the top steps of their ramps')
    if lum.std() < 26: out.append('light and dark are too close: parts run into each other. Neighbours need different brightness, not only another colour')
    flat, loud, where = {}, {}, {}
    def side(nm): n = np.abs(np.mean([np.abs(x) for x in where[nm]], 0)); return ('at the ends', 'above or below', 'in front or behind')[int(n.argmax())]
    for b in BOXES:
        if _isfx(b.bone): continue
        for f in b.visible():
            a = view.CACHE.get((b.id, f, 0)); a = b.picture(f) if a is None else a; s = a[..., 3] > 0
            if s.sum() < 260: continue
            col = a[..., 0].astype(int) * 65536 + a[..., 1].astype(int) * 256 + a[..., 2]; n = len(np.unique(col[s])); nm = re.sub(r'_(?=\d)', ' ', b.name).split(' ')[0]; fc = f; ar = int(s.sum())
            if n < 3 and not nm.endswith('_rim'): flat[nm] = flat.get(nm, 0) + ar; where.setdefault(nm, []).append(b.normal(fc))
            l = a[..., :3].astype(float) @ (.3, .59, .11); i = l[1:-1, 1:-1]; e = np.minimum.reduce([np.abs(i - l[:-2, 1:-1]), np.abs(i - l[2:, 1:-1]), np.abs(i - l[1:-1, :-2]), np.abs(i - l[1:-1, 2:])]); q = ((e > 12) & s[1:-1, 1:-1]).sum() / max(1, s.sum())
            if q > .17: loud[nm] = max(loud.get(nm, 0), q)
    if flat: k = sorted(flat, key=flat.get, reverse=True)[:3]; out.append('bare faces (one or two colours on a large area): ' + ', '.join(f'{x} ({side(x)})' for x in k) + '. Give them a material, or a line, a wear mark')
    if loud: k = sorted(loud, key=loud.get, reverse=True)[:3]; out.append('noisy paint (single texels): ' + ', '.join(k) + '. Larger patches, fewer levels')
    g = [b for b in BOXES if not _isfx(b.bone)]; gl = tot = 0
    for b in g:
        for f in b.visible(): a = view.CACHE.get((b.id, f, 0)); a = b.picture(f) if a is None else a; s = a[..., 3] > 0; tot += s.sum(); gl += (s & (a[..., 4] > 0)).sum()
    if gl / max(1, tot) > .2: out.append(f'{gl / tot:.0%} of the surface glows: it loses its shading. One thing glows, the rest catches its light (tint)')
    return out
def motion_notes(item):
    out = []; A = motion.ANIMS
    if 'misc.idle' not in A: out.append('no idle')
    if 'attack.swing' not in A: out.append('no swing')
    moved = {b for a in A.values() for b in a[2]}; still = [n for n in BONES if n != CFG['name'] and n not in moved and not _isfx(n) and n not in ('blade', 'head', 'guard', 'grip', 'pommel', 'haft', 'shaft')]
    if still: out.append('bones that never move: ' + ', '.join(still[:6]) + '. Right for rigid parts; whatever hangs or lives needs a motion')
    sw = item.data['animations'].get('swing')
    if sw and not item.data.get('stance'):
        low = depth(item, sw)
        if low[0] < -5: out.append(f'seen from outside the strike goes {-low[0]:.0f} pixels into the ground at tick {low[1]}, although build has shortened it already: a smaller head, or weapon(size=.9). Only matters without attacks.py')
    return out
def depth(item, sw):
    """how far the solid parts go below the ground from outside, and when"""
    low = (0, 0); fx = [bool(BONES.get(b['name'], {}).get('fx') or (b['name'] in BONES and _isfx(b['name']))) for b in item.data['bones']]; place = item.place('thirdperson_righthand')
    for t in range(0, int(sw['length'] * 20) + 1):
        arm = t / 6 if t < 6 else 0; _, hand = gameview.body(arm); M = hand @ place
        for q, m, f in zip(item.bones, gameview.convert.pose(item.data, sw, t / 20), fx):
            if f or not len(q): continue
            m = np.array(m); p = q[:, :12].reshape(-1, 3) @ m[:, :3].T + m[:, 3]; y = (p @ M[1, :3] + M[1, 3]).min() * 16
            if y < low[0]: low = (y, t)
    return low
def lift(item):
    """keeps the strike above the ground: a little less turn, and the weapon lifted while it is down. Changes the swing, says what it did, None when nothing was needed"""
    sw = item.data['animations'].get('swing'); tr = motion.ANIMS.get('attack.swing', (0, 0, {}))[2].get(CFG['name'], {})
    if not sw or 'rotation' not in tr or depth(item, sw)[0] >= -3: return None
    R = [(t, np.array(v, float)) for t, v in tr['rotation']]; P = tr.get('position', [(0, (0, 0, 0))]); z = np.array([v[2] for _, v in R]); g = np.clip(z / z.max(), 0, 1); root = [i for i, b in enumerate(item.data['bones']) if b['name'] == CFG['name']][0]; long_ = CFG['kind'] in ('axe', 'hammer', 'scythe', 'staff'); best = None
    def made(f, pull): rot = [(t, tuple(v * f)) for t, v in R]; pos = [(t, tuple(np.array([np.interp(t, [q[0] for q in P], [q[1][i] for q in P]) for i in range(3)]) - np.array([-pull * k, 0, 0]))) for (t, _), k in zip(R, g)]; return rot, pos
    for f, pull in [(f, p) for f in (1, .9, .8, .7) for p in ((0, 4, 8, 12, 16) if long_ else (0, 3, 6, 9))]:
        rot, pos = made(f, pull); new = dict(sw, tracks=[q for q in sw['tracks'] if not (q['bone'] == root and q['channel'] in (0, 1))] + [dict(bone=root, channel=c, times=[t for t, _ in k], values=[float(x) for _, v in k for x in v], curved=[0] + [1] * (len(k) - 1)) for c, k in ((0, rot), (1, pos))]); d = depth(item, new)[0]; cost = (1 - f) * 4 + pull / 12 + max(0, -3 - d) * .6
        if best is None or cost < best[0]: best = (cost, f, pull, d)
    _, f, pull, d = best; tr['rotation'], tr['position'] = made(f, pull); return f'the swing went into the ground: turned {1 - f:.0%} less, lifted {pull} units' + (f', still {-d:.0f} pixels deep' if d < -3 else '')
