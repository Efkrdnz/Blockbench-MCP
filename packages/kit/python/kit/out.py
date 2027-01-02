"""Packs the texture, writes the .bbmodel (Blockbench 5, generic model) and the game files."""
import numpy as np, math, json, io, base64, uuid, random, os, re
from PIL import Image
from .core import *
from .core import FACES, CFG
from . import motion, convert
KEEP = {}                   # what stays the same while only the motion changes. Emptied with every new weapon
def _pack(items, W):
    r = random.Random(3); best = None
    for t in range(24):
        sky, pos, top = [(0, 0, W)], {}, 0
        for key, w, h in sorted(items, key=(lambda i: (-i[2], -i[1])) if t == 0 else (lambda i: (-i[2] * r.uniform(.8, 1.2), -i[1]))):
            b = None
            for i, (x, _, _) in enumerate(sky):
                if x + w > W: continue
                y, j, need = 0, i, w
                while need > 0: y = max(y, sky[j][1]); need -= sky[j][2]; j += 1
                if b is None or (y + h, x) < b[:2]: b = (y + h, x, y)
            yh, x, y = b; pos[key] = (x, y); top = max(top, yh); new = []
            for sx, sy, sw in sky:
                if sx + sw <= x or sx >= x + w: new.append((sx, sy, sw)); continue
                if sx < x: new.append((sx, sy, x - sx))
                if sx + sw > x + w: new.append((x + w, sy, sx + sw - x - w))
            new = sorted(new + [(x, yh, w)]); m = []
            for q in new:
                if m and m[-1][1] == q[1] and m[-1][0] + m[-1][2] == q[0]: m[-1] = (m[-1][0], q[1], m[-1][2] + q[2])
                else: m.append(q)
            sky = m
        if best is None or top < best[1]: best = pos, top
    return best
def pictures():
    """every face, every frame; faces that are equal (also mirrored) share one picture, sides of one colour shrink to a pixel"""
    from .view import CACHE
    FR = CFG['frames'] if any(b.live for b in BOXES) and not CFG['still'] else 1; items, art, same, sq = [], {}, {}, {}
    def one(b, f, i):
        if (b.id, f, i) not in CACHE: CACHE[b.id, f, i] = b.picture(f, i / FR)
        return CACHE[b.id, f, i]
    for b in BOXES:
        for f in b.visible():
            a = np.stack([one(b, f, i) for i in range(FR if b.live else 1)])
            if len(a) > 1 and (a == a[:1]).all(): a = a[:1]
            a[a[..., 3] < 26] = 0
            if not a[..., 3].any(): continue
            s = [a.shape[1] > 1 and (a == a[:, :1]).all(), a.shape[2] > 1 and (a == a[:, :, :1]).all()]; a = a[:, :1] if s[0] else a; a = a[:, :, :1] if s[1] else a; a = np.ascontiguousarray(a); sq[b.id, f] = s
            for fl, (fx, fy) in enumerate(((1, 1), (-1, 1), (1, -1), (-1, -1))):
                key = (a.shape, np.ascontiguousarray(a[:, ::fy, ::fx]).tobytes())
                if key in same: art[b.id, f] = (same[key], fl); break
            else: same[a.shape, a.tobytes()] = (b.id, f); art[b.id, f] = ((b.id, f), 0); items.append(((b.id, f), a))
    return FR, items, art, sq
def sheet():
    FR, items, art, sq = pictures(); area = sum((a.shape[2] + 2) * (a.shape[1] + 2) for _, a in items); W = max(max(a.shape[2] + 2 for _, a in items), 256, int(math.sqrt(area * max(1, FR / 2.5)) / 64 + 1) * 64); W = min(W, 4096)
    pos, top = _pack([(k, a.shape[2] + 2 * (not sq[k][1]), a.shape[1] + 2 * (not sq[k][0])) for k, a in items], W); H = top + top % 2; img = np.zeros((H * FR, W, 5), np.uint8)
    for k, a in items:
        x, y = pos[k]; px_, py_ = [0 if q else 1 for q in sq[k][::-1]]; h, w = a.shape[1:3]; pos[k] = (x + px_, y + py_)
        for i in range(FR): img[i * H + y:i * H + y + h + 2 * py_, x:x + w + 2 * px_] = np.pad(a[i % len(a)], ((py_, py_), (px_, px_), (0, 0)), mode='edge')
    rgba = img[..., :4].copy(); glow = rgba.copy(); glow[img[..., 4] == 0] = 0
    def png(a): s = io.BytesIO(); Image.fromarray(a, 'RGBA').save(s, 'PNG', compress_level=4); return 'data:image/png;base64,' + base64.b64encode(s.getvalue()).decode()
    return FR, art, sq, pos, W, H, png(rgba), png(glow)
def bbmodel(path):
    if 'sheet' not in KEEP: KEEP['sheet'] = sheet()
    FR, art, sq, pos, W, H, *shown = KEEP['sheet']; name = CFG['name']; rnd_ = random.Random(7); uid = lambda: str(uuid.UUID(int=rnd_.getrandbits(128), version=4))
    gid = {n: uid() for n in BONES}; kids = {n: [] for n in BONES}; els = []; r = lambda v: [round(float(x), 4) + 0 for x in v]
    for b in BOXES:
        faces = {f: {'uv': [0, 0, 0, 0], 'texture': None} for f in FACES}
        for f in b.visible():
            if (b.id, f) not in art: continue
            src, m = art[b.id, f]; x, y = pos[src]; Wd, Hd, pu, pv, w, h = b.layout(f)
            if sq[b.id, f][1]: Wd, pu, w = .5, .25, 1
            if sq[b.id, f][0]: Hd, pv, h = .5, .25, 1
            x0, x1 = (x + w - pu, x + w - pu - Wd) if m & 1 else (x + pu, x + pu + Wd); y0, y1 = (y + h - pv, y + h - pv - Hd) if m & 2 else (y + pv, y + pv + Hd); faces[f] = {'uv': r((x0, y0, x1, y1)), 'texture': 0}
        c = model(b.c); u = uid(); kids[b.bone].append(u); els.append({'name': b.name, 'box_uv': False, 'locked': False, 'from': r(c - b.dim / 2), 'to': r(c + b.dim / 2), 'autouv': 0, 'color': 2, 'rotation': r(b.euler()), 'origin': r(c), 'faces': faces, 'type': 'cube', 'uuid': u})
    groups = [dict(name=n, uuid=gid[n], export=True, locked=False, visibility=True, origin=r(model(b['pivot'])), rotation=[0, 0, 0], color=2, children=[], autouv=0, isOpen=False) for n, b in BONES.items()]; node = lambda n: dict(uuid=gid[n], isOpen=n == name, children=[node(m) for m, b in BONES.items() if b['parent'] == n] + kids[n]); ft = max(1, round(CFG['loop'] / FR)); an = []
    tex = lambda nm, a, i, mode: dict(name=nm, id=str(i), width=W, height=H * FR, uv_width=W, uv_height=H, render_mode=mode, render_sides='auto', fps=20 / ft, frame_time=ft, frame_order_type='loop', frame_order='', frame_interpolate=False, visible=True, internal=True, saved=False, uuid=uid(), source=a)
    for nm, (T, loop, tracks) in motion.ANIMS.items():
        A = {gid[bn]: dict(name=bn, type='bone', rotation_global=False, quaternion_interpolation=False, keyframes=[dict(channel=ch.replace('_linear', ''), data_points=[dict(zip('xyz', [f'{round(float(x), 4) + 0:g}' for x in v]))], uuid=uid(), time=round(t, 4), color=-1, interpolation='linear' if 'linear' in ch else 'catmullrom') for ch, keys in chs.items() for t, v in keys]) for bn, chs in tracks.items() if chs}; an.append(dict(uuid=uid(), name=nm, loop=loop, override=False, length=T, snapping=20, animators=A))
    m = dict(meta=dict(format_version='5.0', model_format='free', box_uv=False), name=name, model_identifier=name, resolution=dict(width=W, height=H), elements=els, groups=groups, outliner=[node(n) for n, b in BONES.items() if not b['parent']], textures=[tex(name + '.png', shown[0], 0, 'default'), tex(name + '_glowmask.png', shown[1], 1, 'emissive')], animations=an)
    with open(path, 'w', encoding='utf-8') as f: json.dump(m, f, separators=(',', ':'))
    return dict(cubes=len(BOXES), sheet=(W, H), frames=FR)
SIZE = dict(dagger=.34, sword=.40, katana=.36, greatsword=.38, axe=.38, hammer=.38, scythe=.32, staff=.30, spear=.30)
def game(model_path, folder):
    """weapon.json and texture.png. Hand, inventory, frame and ground places are worked out from the grip"""
    u, v = CFG['grip']; skip = tuple(n for n in BONES if any(BONES[m].get('fx') for m in _up(n))); _, data, image, said = convert.convert(model_path, CFG['name'], keep=KEEP, grip=[v, u, 0], edge='west', size=SIZE.get(CFG['kind'], .38) * CFG['size'], skip=skip); d = data['display']
    for slot, x in DATA.get('display', {}).items(): d[slot] = {**d[slot], **x}
    from pathlib import Path; convert.write(Path(folder), data, image); return data, image, said
def _up(n): return [n] + (_up(BONES[n]['parent']) if BONES[n]['parent'] else [])
