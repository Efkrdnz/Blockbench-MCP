"""An animated item as the game draws it: inventory, in the hand, from outside. It poses the bones as AnimatedWeapons.java does."""
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from . import convert, fast

SKY, GROUND, PAGE, INK = (150, 176, 206), (112, 128, 98), (30, 31, 36), (214, 214, 220)
ARM_TICKS = 6                                                     # how long the arm swings in the game
LIGHTS = [np.array(v) / np.linalg.norm(v) for v in ((0.2, 1.0, 0.7), (-0.2, 1.0, -0.7))]


def m4(rows):
    return np.vstack([np.array(rows, float), [0, 0, 0, 1]])


def move(x, y, z):
    m = np.eye(4)
    m[:3, 3] = x, y, z
    return m


def rot(axis, radians):
    return m4(convert.axis_turn(axis, math.degrees(radians)))


class Item:
    def __init__(self, data, image):
        self.data, self.sheet = data, np.asarray(image.convert("RGBA"))
        self.bones = [np.array(b["quads"], float).reshape(-1, 26) for b in data["bones"]]

    def faces(self, clip, second, now):
        """[(origin, u edge, v edge, picture, glows, side)] in model units. side 0: seen from both sides, 1 or -1: only from one."""
        out, frame = [], self.data["timeline"][int(now * 20) % len(self.data["timeline"])]
        for q, m in zip(self.bones, convert.pose(self.data, self.data["animations"].get(clip), second)):
            m = np.array(m)
            if abs(np.linalg.det(m[:, :3])) < 3e-6:
                continue
            for f in q:
                p = f[:12].reshape(4, 3) @ m[:, :3].T + m[:, 3]
                uv, side = f[15:23].reshape(4, 2), 0
                if int(f[25]) in (6, 7):                          # a plane with another picture on its back
                    q0 = f[:12].reshape(4, 3)
                    side = 1 if np.cross(q0[0] - q0[1], q0[2] - q0[1]) @ f[12:15] > 0 else -1
                for sprite, glows in ((int(f[23]), False), (int(f[24]), True)):
                    if sprite < 0:
                        continue
                    at = self.data["sprites"][sprite]
                    x, y = at if len(at) == 2 else at[frame * 2:frame * 2 + 2]
                    if x >= 0:
                        out.append((p[1], p[0] - p[1], p[2] - p[1], (uv + (x, y))[[1, 0, 2]], glows, side))
        return out

    def place(self, slot):
        d = self.data["display"].get(slot) or dict(rotation=[0, 0, 0], translation=[0, 0, 0], scale=[1, 1, 1])
        m = move(*[v / 16 for v in d["translation"]]) @ m4(convert.turn_display(d["rotation"])) @ np.diag([*d["scale"], 1])
        return m @ move(0, 0.01, 0) @ np.diag([1 / 16, 1 / 16, 1 / 16, 1])


def first_person(swing):
    """The hand in front of the camera, swing 0..1 is the arm's own movement."""
    r = math.sqrt(swing)
    m = move(-0.4 * math.sin(r * math.pi), 0.2 * math.sin(r * 2 * math.pi), -0.2 * math.sin(swing * math.pi)) @ move(0.56, -0.52, -0.72)
    a, b = math.sin(swing * swing * math.pi), math.sin(r * math.pi)
    turns = ((1, 45 - 20 * a), (2, -20 * b), (0, -80 * b), (1, -45))
    for axis, degrees in turns:
        m = m @ rot(axis, math.radians(degrees))
    return m


def body(swing):
    """The player: boxes in blocks, and the place of the hand."""
    base = move(0, 1.501 * 0.9375, 0) @ np.diag([-0.9375, -0.9375, 0.9375, 1])
    px = lambda x, y, z: move(x / 16, y / 16, z / 16)
    twist = math.sin(math.sqrt(swing) * 2 * math.pi) * 0.2
    f = 1 - (1 - swing) ** 4
    lift = -math.pi / 10 - (math.sin(f * math.pi) * 1.2 + math.sin(swing * math.pi) * 0.7 * 0.75)
    right = base @ px(-5 * math.cos(twist), 2, 5 * math.sin(twist)) @ rot(2, -0.4 * math.sin(swing * math.pi)) @ rot(1, 3 * twist) @ rot(0, lift)
    left = base @ px(5 * math.cos(twist), 2, -5 * math.sin(twist)) @ rot(1, twist) @ rot(0, twist)
    boxes = [(base, (-4, -8, -4), (4, 0, 4), (150, 122, 104)), (base @ rot(1, twist), (-4, 0, -2), (4, 12, 2), (92, 110, 124)), (right, (-3, -2, -2), (1, 10, 2), (150, 122, 104)),
             (left, (-1, -2, -2), (3, 10, 2), (150, 122, 104)), (base @ px(-1.9, 12, 0), (-2, 0, -2), (2, 12, 2), (70, 76, 98)), (base @ px(1.9, 12, 0), (-2, 0, -2), (2, 12, 2), (70, 76, 98))]
    faces = []
    for m, lo, hi, color in boxes:
        lo, hi = np.array(lo) / 16, np.array(hi) / 16
        for i in range(3):
            for end in (0, 1):
                o, a, b = lo.copy(), np.zeros(3), np.zeros(3)
                o[i] = hi[i] if end else lo[i]
                a[(i + 1) % 3], b[(i + 2) % 3] = (hi - lo)[(i + 1) % 3], (hi - lo)[(i + 2) % 3]
                faces.append((m[:3, :3] @ o + m[:3, 3], m[:3, :3] @ a, m[:3, :3] @ b, color, False, 0))
    hand = right @ rot(0, -math.pi / 2) @ rot(1, math.pi) @ move(1 / 16, 0.125, -0.625)
    return faces, hand


def draw(faces, sheet, size, view=None, fov=70, flat=None, back=None, sharp=2):
    """view: world to eye. flat: the width in units of a picture without perspective."""
    w, h = size[0] * sharp, size[1] * sharp
    color, depth = np.zeros((h, w, 4), np.float32), np.full((h, w), 1e9, np.float32)
    if back is not None:
        color[:] = back
    r = np.eye(4) if view is None else view
    focus, late = h / 2 / math.tan(math.radians(fov) / 2), []

    def paint(o, a, b, uv, glows, side, blend):
        n = np.cross(a, b)
        area = n @ n
        if area < 1e-16:
            return False
        eye = lambda p: r[:3, :3] @ p + r[:3, 3]
        face, seen_from = n / math.sqrt(area), np.array([0, 0, 1.0]) if flat else -eye(o + (a + b) / 2)
        towards = (r[:3, :3] @ face) @ seen_from
        if side * towards < 0:
            return False
        lit = 1.0
        if not glows:
            face = face if towards > 0 else -face
            lit = min(1, 0.4 + 0.6 * sum(max(0, light @ face) for light in LIGHTS))
        o, a, b = eye(o), r[:3, :3] @ a, r[:3, :3] @ b
        n = np.cross(a, b)
        c = np.array([o, o + a, o + b, o + a + b])
        if flat:
            k = w / flat
            sx, sy = c[:, 0] * k + w / 2, h / 2 - c[:, 1] * k
        else:
            if (c[:, 2] > -0.05).all():
                return False
            z = np.maximum(-c[:, 2], 0.05)
            sx, sy = c[:, 0] / z * focus + w / 2, h / 2 - c[:, 1] / z * focus
        x0, x1 = max(0, int(sx.min())), min(w, int(math.ceil(sx.max())) + 1)
        y0, y1 = max(0, int(sy.min())), min(h, int(math.ceil(sy.max())) + 1)
        if x0 >= x1 or y0 >= y1:
            return False
        gx, gy = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        if flat:
            start, way = np.stack([(gx - w / 2) / k, (h / 2 - gy) / k, np.full(gx.shape, 500.0)], -1), np.broadcast_to([0, 0, -1.0], (*gx.shape, 3))
        else:
            start, way = np.zeros((*gx.shape, 3)), np.stack([(gx - w / 2) / focus, (h / 2 - gy) / focus, np.full(gx.shape, -1.0)], -1)
        with np.errstate(all="ignore"):
            far = ((o - start) @ n) / (way @ n)
            p = start + far[..., None] * way - o
            s, t = np.cross(p, b) @ n / area, np.cross(a, p) @ n / area
            hit = (s >= 0) & (s < 1) & (t >= 0) & (t < 1) & (far > 0.02) & (far < depth[y0:y1, x0:x1] - (-1e-5 if glows else 1e-5))
        if not hit.any():
            return False
        ys, xs = np.nonzero(hit)
        s, t = s[hit], t[hit]
        if len(uv) == 3 and not np.isscalar(uv[0]):
            at = uv[0] + s[:, None] * (uv[1] - uv[0]) + t[:, None] * (uv[2] - uv[0])
            lo, hi = uv.min(0), np.array(uv[1]) + uv[2] - uv[0]
            hi = np.maximum(hi, uv.max(0))
            at = np.clip(at, lo + 0.01, hi - 0.01).astype(int)
            texel = sheet[np.clip(at[:, 1], 0, sheet.shape[0] - 1), np.clip(at[:, 0], 0, sheet.shape[1] - 1)].astype(np.float32)
        else:
            texel = np.tile(np.array([*uv, 255], np.float32), (len(s), 1))
        seen = texel[:, 3] > 25
        if not blend and (texel[seen, 3] < 250).any():
            return True
        ys, xs, texel, z = ys[seen] + y0, xs[seen] + x0, texel[seen], far[hit][seen]
        share = texel[:, 3:] / 255
        color[ys, xs, :3] = color[ys, xs, :3] * (1 - share) + texel[:, :3] * lit * share
        color[ys, xs, 3] = np.maximum(color[ys, xs, 3], texel[:, 3])
        if not glows:
            depth[ys, xs] = z
        return False

    def quick(faces, blend):
        if not faces:
            return []
        O, A, B = (np.array([f[i] for f in faces], float) for i in range(3))
        uv = [f[3] for f in faces]
        picture = np.array([len(u) == 3 and not np.isscalar(u[0]) for u in uv])
        tri = np.array([u if y else np.zeros((3, 2)) for u, y in zip(uv, picture)], float)
        rgb = np.array([np.zeros(4) if y else [*u, 255] for u, y in zip(uv, picture)], float)
        glows, side = np.array([bool(f[4]) for f in faces]), np.array([f[5] for f in faces])
        n = np.cross(A, B)
        area = (n * n).sum(1)
        m, late = r[:3, :3], np.zeros(len(faces), bool)
        eye = O @ m.T + r[:3, 3]
        face = n / np.sqrt(np.maximum(area, 1e-30))[:, None]
        towards = (face @ m.T)[:, 2] if flat else -((face @ m.T) * (eye + (A + B) @ m.T / 2)).sum(1)
        front = np.where(towards > 0, 1.0, -1.0)[:, None] * face
        lit = np.where(glows, 1.0, np.minimum(1, 0.4 + 0.6 * sum(np.maximum(0, front @ light) for light in LIGHTS)))
        a_, b_ = A @ m.T, B @ m.T
        c = np.stack([eye, eye + a_, eye + b_, eye + a_ + b_], 1)
        k = w / flat if flat else 0.0
        z = np.ones(c.shape[:2]) if flat else np.maximum(-c[..., 2], 0.05)
        size_ = k if flat else focus
        sx, sy = c[..., 0] / z * size_ + w / 2, h / 2 - c[..., 1] / z * size_
        box = np.stack([np.maximum(0, np.trunc(sx.min(1))), np.minimum(w, np.ceil(sx.max(1)) + 1), np.maximum(0, np.trunc(sy.min(1))), np.minimum(h, np.ceil(sy.max(1)) + 1)], 1).clip(-1, 1e6).astype(np.int64)
        ok = (area >= 1e-16) & (side * towards >= 0) & (box[:, 0] < box[:, 1]) & (box[:, 2] < box[:, 3])
        if not flat:
            ok &= ~(c[..., 2] > -0.05).all(1)
        j = np.nonzero(ok)[0]
        part = np.zeros(len(j), bool)
        fast.faces(color, depth, sheet, eye[j], a_[j], b_[j], np.cross(a_, b_)[j], area[j], box[j], (float(w), float(h), float(focus), float(k)), tri[j], tri[j].min(1) + 0.01, np.maximum(tri[j, 1] + tri[j, 2] - tri[j, 0], tri[j].max(1)) - 0.01, rgb[j], lit[j], glows[j], blend, part)
        late[j] = part
        return [f for f, y in zip(faces, late) if y]

    order, back_to_front = sorted(faces, key=lambda f: f[4]), lambda f: (r[:3, :3] @ (f[0] + (f[1] + f[2]) / 2) + r[:3, 3])[2]
    if fast.faces:
        quick(sorted(quick(order, False), key=back_to_front), True)
        order = []
    for f in order:                    # glow comes after the solid paint, see-through paint last
        if paint(*f, False):
            late.append(f)
    for f in sorted(late, key=lambda f: (r[:3, :3] @ (f[0] + (f[1] + f[2]) / 2) + r[:3, 3])[2]):
        paint(*f, True)
    # the plain mean of the small pixels, colours weighted by how much is there
    c = color.reshape(size[1], sharp, size[0], sharp, 4)
    a = c[..., 3:] / 255
    out = np.concatenate([(c[..., :3] * a).sum((1, 3)) / np.maximum(a.sum((1, 3)), 1e-6), c[..., 3:].mean((1, 3))], -1)
    return Image.fromarray(out.clip(0, 255).astype(np.uint8), "RGBA")


def placed(faces, m):
    return [(m[:3, :3] @ o + m[:3, 3], m[:3, :3] @ a, m[:3, :3] @ b, *rest) for o, a, b, *rest in faces]


def scenery(size):
    back = np.zeros((size[1], size[0], 4), np.float32)
    back[:] = (*SKY, 255)
    back[int(size[1] * 0.56):] = (*GROUND, 255)
    return back


OUTSIDE = (0.45, 0.05, -3.3)                                      # where the player stands before the camera


def shot(item, where, since=None, now=0.0, size=(256, 160), sharp=2, at=OUTSIDE):
    """One picture. since: seconds since the swing began, None while idle."""
    swing = item.data["animations"].get("swing")
    if since is not None and swing and since < swing["length"]:
        faces = item.faces("swing", min(swing["length"], since + (swing.get("head", 0) if where == "third" else 0)), now)
    else:
        idle = item.data["animations"].get("idle")
        faces = item.faces("idle", now % idle["length"] if idle else 0, now)
    arm = min(1, since * 20 / ARM_TICKS) if since is not None else 0
    arm = 0 if arm >= 1 else arm
    if where == "gui":
        return draw(placed(faces, item.place("gui")), item.sheet, size, flat=1, sharp=sharp)
    big = (size[0] * sharp, size[1] * sharp)
    if where == "first":
        # the renderer keeps the arm still while the weapon has a swing of its own
        return draw(placed(faces, first_person(0 if swing else arm) @ item.place("firstperson_righthand")), item.sheet, size, back=scenery(big), sharp=sharp)
    person, hand = body(arm)
    # from the front and the right of the player, who looks to the lower left
    eye = move(*at) @ rot(0, math.radians(12)) @ rot(1, math.radians(118)) @ move(0, -1.12, 0)
    return draw(person + placed(faces, hand @ item.place("thirdperson_righthand")), item.sheet, size, view=eye, fov=50, back=scenery(big), sharp=sharp)


def label(text, width, size=13):
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", size)
    except OSError:
        font = ImageFont.load_default()
    out = Image.new("RGB", (width, size + 7), PAGE)
    ImageDraw.Draw(out).text((2, 2), text, INK, font=font)
    return out


def stack(rows, gap=6):
    """rows of (text, picture) lists -> one page"""
    lines = []
    for row in rows:
        cells = []
        for text, pic in row:
            cell = Image.new("RGB", (pic.width, pic.height + 20), PAGE)
            cell.paste(label(text, pic.width), (0, 0))
            cell.paste(pic, (0, 20), pic if pic.mode == "RGBA" else None)
            cells.append(cell)
        line = Image.new("RGB", (sum(c.width + gap for c in cells) - gap, max(c.height for c in cells)), PAGE)
        x = 0
        for c in cells:
            line.paste(c, (x, 0))
            x += c.width + gap
        lines.append(line)
    page = Image.new("RGB", (max(i.width for i in lines) + 2 * gap, sum(i.height + gap for i in lines) + gap), PAGE)
    y = gap
    for i in lines:
        page.paste(i, (gap, y))
        y += i.height + gap
    return page


def on_slot(pic):
    slot = Image.new("RGBA", (pic.width + 16, pic.height + 16), (139, 139, 139, 255))
    d = ImageDraw.Draw(slot)
    d.rectangle((0, 0, slot.width - 9, 7), fill=(55, 55, 55))
    d.rectangle((0, 0, 7, slot.height - 9), fill=(55, 55, 55))
    d.rectangle((8, slot.height - 8, slot.width, slot.height), fill=(255, 255, 255))
    d.rectangle((slot.width - 8, 8, slot.width, slot.height), fill=(255, 255, 255))
    slot.alpha_composite(pic, (8, 8))
    return slot


def sheet(item):
    idle = item.data["animations"].get("idle", {}).get("length", 1)
    icon = shot(item, "gui", size=(16, 16), sharp=8).resize((128, 128), Image.NEAREST)
    top = [("inventory, 16 px", on_slot(icon)), ("in a large slot", on_slot(shot(item, "gui", size=(192, 192), sharp=2)))]
    top += [(f"first person, idle {t:.1f} s", shot(item, "first", now=t, size=(320, 200))) for t in (0, idle / 2)]
    top.append(("from outside", shot(item, "third", size=(256, 200))))
    rows = [top]
    swing = item.data["animations"].get("swing")
    ticks = range(0, max(ARM_TICKS, math.ceil(swing["length"] * 20) if swing else 0) + 1)
    for where, size in (("first", (224, 140)), ("third", (160, 140))):
        cells = [(f"tick {t}", shot(item, where, t / 20, t / 20, size)) for t in ticks]
        step = 5 if where == "first" else 7
        rows += [cells[i:i + step] for i in range(0, len(cells), step)]
    return stack(rows)


def film(item, where, size=(400, 250), fps=25):
    """Idle, two swings, idle again, so that the seams show too."""
    swing = item.data["animations"].get("swing")
    length = max(swing["length"] if swing else 0, ARM_TICKS / 20)
    out, blows = [], (0.8, 0.8 + length + 0.35)
    for i in range(round((blows[1] + length + 0.6) * fps)):
        now = i / fps
        since = next((now - b for b in reversed(blows) if now >= b), None)
        out.append(shot(item, where, since if since is not None and since < length else None, now, size, 1 if size[0] > 480 else 2).convert("RGB"))
    return out


def load(path, **options):
    """A folder with weapon.json and texture.png, or a .bbmodel."""
    path = Path(path)
    if path.is_dir():
        return Item(json.loads((path / "weapon.json").read_text(encoding="utf-8")), Image.open(path / "texture.png")), []
    _, data, image, said = convert.convert(path, **options)
    return Item(data, image), said
