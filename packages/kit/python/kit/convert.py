"""A Blockbench model with animations -> the two files AnimatedWeapons.java draws. It refuses what it cannot carry over exactly and says why."""
import base64
import hashlib
import io
import json
import math
import re
from pathlib import Path

import numpy as np

from PIL import Image, ImageChops

Image.MAX_IMAGE_PIXELS = None
FOLDER = "animated_weapons"
CHANNELS = ("rotation", "position", "scale")
SLOTS = ("thirdperson_righthand", "firstperson_righthand", "gui", "ground", "fixed", "head")
ARM = 0.3                                                         # seconds the player's own arm swing takes
JUMP = 0.001                                                      # seconds: a hard cut is two keys this far apart
# The corners of a face in the order top left, top right, bottom right, bottom left of its picture; 0 = from, 1 = to.
# Seen on the top face, right is +x and down is +z. On the bottom face right is +x and down is -z.
CORNERS = dict(north=((1, 1, 0), (0, 1, 0), (0, 0, 0), (1, 0, 0)), south=((0, 1, 1), (1, 1, 1), (1, 0, 1), (0, 0, 1)),
               east=((1, 1, 1), (1, 1, 0), (1, 0, 0), (1, 0, 1)), west=((0, 1, 0), (0, 1, 1), (0, 0, 1), (0, 0, 0)),
               up=((0, 1, 0), (1, 1, 0), (1, 1, 1), (0, 1, 1)), down=((0, 0, 1), (1, 0, 1), (1, 0, 0), (0, 0, 0)))
OUTWARD = dict(north=(0, 0, -1), south=(0, 0, 1), east=(1, 0, 0), west=(-1, 0, 0), up=(0, 1, 0), down=(0, -1, 0))


class Refused(Exception):
    pass


def tidy(value, digits=4):
    value = round(float(value), digits)
    return int(value) if value == int(value) else value


# ---------------------------------------------------------------- small matrices, three rows of four

def mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(3)) + (a[i][3] if j == 3 else 0) for j in range(4)] for i in range(3)]


def app(m, p):
    return [m[i][0] * p[0] + m[i][1] * p[1] + m[i][2] * p[2] + m[i][3] for i in range(3)]


def axis_turn(axis, degrees):
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return [[[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0]], [[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0]], [[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0]]][axis]


def turn(r):
    """Bones and cubes turn about x first, then y, then z."""
    return mul(mul(axis_turn(2, r[2]), axis_turn(1, r[1])), axis_turn(0, r[0]))


def turn_display(r):
    """Display values turn the other way round: z first."""
    return mul(mul(axis_turn(0, r[0]), axis_turn(1, r[1])), axis_turn(2, r[2]))


def about(pivot, m):
    q = app(m, pivot)
    return [m[i][:3] + [m[i][3] + pivot[i] - q[i]] for i in range(3)]


# ---------------------------------------------------------------- the model

class Model:
    """The parts of a .bbmodel that matter here, in one form for every version of the file."""

    def __init__(self, path):
        self.path = Path(path)
        try:
            self.raw = m = json.loads(self.path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as ex:
            raise Refused(f"cannot read {path}: {ex}")
        if not isinstance(m, dict) or "elements" not in m or "outliner" not in m:
            raise Refused("this is not a Blockbench project. Save it with File > Save Project, not as an export")
        meta = m.get("meta", {})
        self.notes, self.kind = [], meta.get("model_format", "")
        version = [int(x) for x in re.findall(r"\d+", str(meta.get("format_version", "0")))[:2]]
        self.old_keys = version < [5, 0]                          # there x of positions, x and y of rotations are saved negated
        self.box = bool(meta.get("box_uv"))
        self.size = (m.get("resolution", {}).get("width", 16), m.get("resolution", {}).get("height", 16))
        # Java block/item models stand on a 0..16 grid, all others around 0,0,0. The renderer lifts a model by 0.51 blocks.
        self.shift = (-8, -8.16, -8) if self.kind == "java_block" else (0, 0, 0)
        self.bones, self.by_uuid, self.grip = [], {}, None
        self.read_outliner()
        self.read_textures()

    def note(self, text):
        if text not in self.notes:
            self.notes.append(text)

    def moved(self, p):
        return [a + b for a, b in zip(p, self.shift)]

    def read_outliner(self):
        groups = {g["uuid"]: g for g in self.raw.get("groups", []) if isinstance(g, dict)}
        elements = {e["uuid"]: e for e in self.raw["elements"]}
        meshes, others, negative = [], {}, []
        loose = dict(name="(no bone)", parent=-1, pivot=[0, 0, 0], rotation=[0, 0, 0], cubes=[])

        def element(uuid, cubes):
            e = elements.get(uuid)
            if e is None or e.get("export") is False:
                return
            kind = e.get("type", "cube")
            if kind == "cube":
                if any(e["to"][i] < e["from"][i] for i in range(3)):
                    negative.append(e.get("name", "cube"))
                cubes.append(e)
            elif kind == "mesh":
                meshes.append(e.get("name", "mesh"))
            elif kind == "locator":
                if e.get("name", "").lower() in ("grip", "hand"):
                    self.grip = e.get("position") or e.get("from")
            elif kind in ("null_object", "camera"):
                self.note(f"{kind} {e.get('name', '')} is not carried over")
            else:
                others.setdefault(kind, []).append(e.get("name", kind))

        def walk(node, parent):
            g = {**node, **groups.get(node["uuid"], {})}
            if g.get("export") is False:
                self.note(f"bone {g.get('name')} is switched off for export and left out")
                return
            at = len(self.bones)
            self.by_uuid[node["uuid"]] = at
            self.bones.append(dict(name=g.get("name", "bone"), parent=parent, pivot=self.moved(g.get("origin") or [0, 0, 0]),
                                   rotation=list(g.get("rotation") or [0, 0, 0]), cubes=[]))
            for child in node.get("children", []):
                if isinstance(child, dict):
                    walk(child, at)
                else:
                    element(child, self.bones[at]["cubes"])

        for node in self.raw["outliner"]:
            if isinstance(node, dict):
                walk(node, -1)
            else:
                element(node, loose["cubes"])
        if loose["cubes"]:
            self.bones.append(loose)
        some = lambda names: ", ".join(names[:5]) + (f" and {len(names) - 5} more" if len(names) > 5 else "")
        if meshes:
            raise Refused(f"{len(meshes)} meshes ({some(meshes)}). Only cubes can be drawn. Rebuild these parts from cubes, thin turned planes work well")
        for kind, names in others.items():
            raise Refused(f"{len(names)} elements of the type {kind} ({some(names)}). Only cubes can be drawn")
        if negative:
            raise Refused(f"cubes with a negative size: {some(negative)}. Make the size positive in Blockbench")
        if not any(b["cubes"] for b in self.bones):
            raise Refused("the model has no cubes")

    def read_textures(self):
        """Each texture as (lit by the world, glowing) with its flipbook."""
        found = self.raw.get("textures") or []
        if not found:
            raise Refused("the model has no texture")
        pics = []
        for t in found:
            source = t.get("source") or ""
            if source.startswith("data:"):
                data = base64.b64decode(source.split(",", 1)[1])
            else:
                near = [self.path.parent / (t.get(k) or "?") for k in ("relative_path", "name")]
                near = next((p for p in near if p.is_file()), None)
                if near is None:
                    raise Refused(f"the picture of texture {t.get('name')} is not in the file. Put {t.get('name')} beside the .bbmodel, or save the project with embedded textures")
                data = near.read_bytes()
            pics.append(Image.open(io.BytesIO(data)).convert("RGBA"))
        used, default = set(), next((i for i, t in enumerate(found) if t.get("use_as_default")), 0)
        for b in self.bones:
            for c in b["cubes"]:
                for f in c.get("faces", {}).values():
                    # null: no paint on this face. Not there at all: the default texture (since Blockbench 4.10)
                    i = f.get("texture", default)
                    if isinstance(i, str):                        # very old files name the texture by uuid
                        i = next((n for n, t in enumerate(found) if i in (t.get("uuid"), t.get("id"))), None)
                    f["texture"] = i if isinstance(i, int) and not isinstance(i, bool) and i < len(found) else None
                    used.add(f["texture"])
        masks, self.textures = {}, {}
        for i, t in enumerate(found):
            if i in used:
                continue
            stem = re.sub(r"\.png$", "", t.get("name", ""))
            named = re.sub(r"_(glowmask|glow|emissive|e)$", "", stem)
            if named == stem and t.get("render_mode") != "emissive":
                continue
            fits = [n for n in used if n is not None and pics[n].size == pics[i].size]
            goal = [n for n in fits if re.sub(r"\.png$", "", found[n].get("name", "")) == named] or fits
            if len(goal) != 1:
                raise Refused(f"cannot tell which texture the glow mask {t.get('name')} belongs to. It needs the size of that texture and its name plus _glowmask")
            masks[goal[0]] = pics[i]
        for i in used - {None}:
            t, pic = found[i], pics[i]
            uv = (t.get("uv_width") or self.size[0], t.get("uv_height") or self.size[1])
            one = pic.width * uv[1] / uv[0]                       # height of one frame
            frames = pic.height / one
            frames = int(round(frames)) if frames > 1.5 and abs(frames - round(frames)) < 1e-6 else 1
            ticks = [n for n in frame_order(t, frames) for _ in range(max(1, int(t.get("frame_time") or 1)))]
            if t.get("frame_interpolate") and frames > 1:
                self.note(f"texture {t.get('name')}: its frames are shown one after the other, without blending")
            self.textures[i] = dict(layers=split(pic, masks.get(i), t.get("render_mode") == "emissive"), ticks=ticks,
                                    frame=pic.height // frames, name=t.get("name"),
                                    scale=(pic.width / uv[0], pic.height / frames / uv[1]))

    def glow_from(self, path):
        """A glow mask given on the command line."""
        mask = Image.open(path).convert("RGBA")
        fits = [t for t in self.textures.values() if t["layers"][0].size == mask.size]
        if len(fits) != 1:
            raise Refused(f"{path} is {mask.width}x{mask.height}, the texture is " + ", ".join("%dx%d" % t["layers"][0].size for t in self.textures.values()))
        whole = Image.alpha_composite(fits[0]["layers"][0], fits[0]["layers"][1])
        fits[0]["layers"] = split(whole, mask, False)


def frame_order(texture, frames):
    kind = texture.get("frame_order_type") or "loop"
    if kind == "backwards":
        return list(range(frames))[::-1]
    if kind == "back_and_forth":
        return list(range(frames)) + list(range(frames - 2, 0, -1))
    if kind == "custom" and str(texture.get("frame_order") or "").strip():
        order = [int(x) for x in re.findall(r"\d+", str(texture["frame_order"]))]
        if max(order) >= frames:
            raise Refused(f"texture {texture.get('name')}: its frame order names frame {max(order)}, the last one is {frames - 1}")
        return order
    return list(range(frames))


def split(pic, mask, all_glows):
    """(paint lit by the world, paint that glows). See-through glowing paint is drawn once, as glow."""
    empty = Image.new("RGBA", pic.size)
    alpha = pic.getchannel("A")
    pic = Image.composite(pic, empty, alpha.point(lambda a: 255 if a > 2 else 0))
    if all_glows:
        return empty, pic
    if mask is None:
        return pic, empty
    alpha, lit = pic.getchannel("A"), mask.getchannel("A")
    glow = pic.copy()
    glow.putalpha(ImageChops.darker(alpha, lit))
    glow = Image.composite(glow, empty, glow.getchannel("A").point(lambda a: 255 if a else 0))
    only_glow = ImageChops.multiply(lit.point(lambda a: 255 if a else 0), alpha.point(lambda a: 255 if a < 255 else 0))
    return Image.composite(empty, pic, only_glow), glow


def box_faces(cube):
    """The faces of a cube with box UV: where Blockbench folds them out from uv_offset."""
    sx, sy, sz = [math.floor(cube["to"][i] - cube["from"][i] + 1e-6) for i in range(3)]
    u, v = cube.get("uv_offset") or [0, 0]
    box = dict(east=[0, sz, sz, sy], west=[sz + sx, sz, sz, sy], up=[sz + sx, sz, -sx, -sz], down=[sz + 2 * sx, 0, -sx, sz],
               south=[2 * sz + sx, sz, sx, sy], north=[sz, sz, sx, sy])
    if cube.get("mirror_uv"):
        box = {f: [x + w, y, -w, h] for f, (x, y, w, h) in box.items()}
        box["east"], box["west"] = box["west"], box["east"]
    return {f: [u + x, v + y, u + x + w, v + y + h] for f, (x, y, w, h) in box.items()}


class Sheet:
    """Packs every painted patch once. A patch that moves gets one place for each different picture."""

    def __init__(self):
        self.pics, self.sprites, self.known = {}, [], {}

    def add(self, pictures):
        """The number of the sprite, or -1 when nothing is painted there in any frame."""
        keys = []
        for p in pictures:
            if p.getchannel("A").getextrema()[1] == 0:
                keys.append(None)
                continue
            k = (*p.size, hashlib.sha1(p.tobytes()).digest())
            self.pics.setdefault(k, p)
            keys.append(k)
        if all(k is None for k in keys):
            return -1
        keys = (*pictures[0].size, tuple(keys[:1] if len(set(keys)) == 1 else keys))
        if keys not in self.known:
            self.known[keys] = len(self.sprites)
            self.sprites.append(keys[2])
        return self.known[keys]

    def pack(self):
        order = sorted(self.pics, key=lambda k: (-k[1], -k[0]))
        area, best = sum(k[0] * k[1] for k in order), None

        def rows(width):
            x = y = row = 0
            for k in order:
                if x + k[0] > width:
                    x, y, row = 0, y + row, 0
                yield k, x, y
                row, x = max(row, k[1]), x + k[0]

        start = max(16, max(k[0] for k in order))
        for width in range(start, 4097, 8 if start < 256 else 32):
            if best and width > 3 * math.sqrt(area):
                break
            height = max(y + k[1] for k, _, y in rows(width))
            if max(width, height) <= 8192 and (best is None or width * height < best[0] * best[1]):
                best = (width, height)
        if best is None:
            raise Refused("the painted parts do not fit on one sheet of 4096x8192. Use fewer frames or a smaller texture")
        sheet, places = Image.new("RGBA", best), {}
        for k, x, y in rows(best[0]):
            places[k] = (x, y)
            sheet.paste(self.pics[k], (x, y))
        return sheet, [[c for k in keys for c in (places[k] if k else (-1, -1))] for keys in self.sprites]


def build_faces(model):
    """The bones with their painted faces, the sheet, and the frame shown in each tick."""
    lengths = [len(t["ticks"]) for t in model.textures.values()]
    whole = 1
    for n in lengths:
        whole = whole * n // math.gcd(whole, n)
    if whole > 24000:
        raise Refused("the flipbooks of the textures only meet again after more than 20 minutes. Give them frame times that fit together")
    order, frames, timeline = {}, [], []
    names = list(model.textures)
    for tick in range(whole):
        shown = tuple(model.textures[i]["ticks"][tick % len(model.textures[i]["ticks"])] for i in names)
        if shown not in order:
            order[shown] = len(frames)
            frames.append(dict(zip(names, shown)))
        timeline.append(order[shown])
    sheet, crops, bones, soft, count, dropped = Sheet(), {}, [], False, 0, 0

    def pictures(i, layer, box):
        t = model.textures[i]
        if (i, layer, box) not in crops:
            crops[i, layer, box] = [t["layers"][layer].crop((box[0], box[1] + n * t["frame"], box[2], box[3] + n * t["frame"])) for n in range(max(t["ticks"]) + 1)]
        return [crops[i, layer, box][f[i]] for f in frames]

    for b in model.bones:
        faces = []
        for c in b["cubes"]:
            size, stretch, grow = [c["to"][i] - c["from"][i] for i in range(3)], c.get("stretch") or [1, 1, 1], c.get("inflate") or 0
            middle = [c["from"][i] + size[i] / 2 + model.shift[i] for i in range(3)]
            half = [(size[i] / 2 + grow) * stretch[i] for i in range(3)]
            lo, hi = [m - h for m, h in zip(middle, half)], [m + h for m, h in zip(middle, half)]
            r = c.get("rotation") or [0, 0, 0]
            m = turn(r)
            if c.get("rescale") and sum(1 for v in r if v) == 1:   # Java models may stretch a turned cube back to the grid
                axis = next(i for i in range(3) if r[i])
                k = 1 / math.cos(math.radians(abs(r[axis])))
                m = mul(m, [[(1 if i == axis else k) if i == j else 0 for j in range(4)] for i in range(3)])
            m = about(model.moved(c.get("origin") or [0, 0, 0]), m)
            boxed = box_faces(c) if c.get("box_uv", model.box) else None
            mine, solid = [], all(h > 5e-5 for h in half)
            for name, corners in CORNERS.items():
                f = c.get("faces", {}).get(name)
                if not f or f.get("texture") is None:
                    continue
                count += 1
                axis = next(i for i in range(3) if OUTWARD[name][i])
                t = model.textures[f["texture"]]
                uv = boxed[name] if boxed else f.get("uv") or [0, 0, 0, 0]
                u0, v0, u1, v1 = uv[0] * t["scale"][0], uv[1] * t["scale"][1], uv[2] * t["scale"][0], uv[3] * t["scale"][1]
                box = (math.floor(min(u0, u1) + 1e-4), math.floor(min(v0, v1) + 1e-4), math.ceil(max(u0, u1) - 1e-4), math.ceil(max(v0, v1) - 1e-4))
                if any(half[i] < 5e-5 for i in range(3) if i != axis) or box[2] <= box[0] or box[3] <= box[1]:
                    dropped += 1                                  # no area
                    continue
                if box[0] < 0 or box[1] < 0 or box[2] > t["layers"][0].width or box[3] > t["frame"]:
                    raise Refused(f"{b['name']} > {c.get('name', 'cube')}, {name} face: its UV reaches over the edge of texture {t['name']}")
                base, light = pictures(f["texture"], 0, box), pictures(f["texture"], 1, box)
                solid = solid and all(p.getchannel("A").getextrema()[0] == 255 for p in base)
                a, g = sheet.add(base), sheet.add(light)
                if a < 0 and g < 0:
                    dropped += 1
                    continue
                soft = soft or any(sum(p.getchannel("A").histogram()[26:230]) for p in base)
                k = int(f.get("rotation") or 0) // 90
                places = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
                points = [([(hi if e else lo)[i] for i, e in enumerate(x)], places[(n - k) % 4]) for n, x in enumerate(corners)]
                points = [points[n] for n in (1, 0, 3, 2)]         # the way round that the game expects
                normal = [sum(m[i][j] * OUTWARD[name][j] for j in range(3)) for i in range(3)]
                length = math.sqrt(sum(v * v for v in normal))
                mine.append(dict(axis=axis, points=[app(m, p) for p, _ in points], uv=[(u - box[0], v - box[1]) for _, (u, v) in points],
                                 normal=[v / length for v in normal], base=a, glow=g, flat=half[axis] < 5e-5))
            for n, f in enumerate(mine):
                side = 0 if solid else 1                          # 0: may be left out in the inventory when it looks away
                other = next((o for o in mine if o is not f and o["axis"] == f["axis"] and o["flat"]), None) if f["flat"] else None
                if f["flat"]:
                    side = 1
                if other:                                         # both sides of a plane are painted
                    if same_place(f, other):
                        if mine.index(other) < n:
                            dropped += 1
                            continue
                    else:
                        side = 2 if n < mine.index(other) else 3
                faces += [tidy(v) for p in f["points"] for v in p] + [tidy(v, 5) for v in f["normal"]] + [tidy(v, 3) for p in f["uv"] for v in p]
                faces += [f["base"], f["glow"], side + (4 if f["flat"] else 0)]
        bones.append(dict(name=b["name"], parent=b["parent"], pivot=[tidy(v) for v in b["pivot"]], rotation=[tidy(v) for v in b["rotation"]], quads=faces))
    if not sheet.pics:
        raise Refused("nothing is painted on the model")
    image, sprites = sheet.pack()
    return dict(bones=bones, sprites=sprites, timeline=timeline, translucent=soft, texture=list(image.size)), image, count, dropped


def same_place(a, b):
    """The two sides of a plane show the same paint at the same spots, so one of them is enough."""
    if (a["base"], a["glow"]) != (b["base"], b["glow"]):
        return False
    return all(any(max(abs(x - y) for x, y in zip((*p, *u), (*q, *w))) < 1e-3 for q, w in zip(b["points"], b["uv"])) for p, u in zip(a["points"], a["uv"]))


# ---------------------------------------------------------------- the animations

EASE = dict(Quad=lambda x, a: x * x, Cubic=lambda x, a: x ** 3, Quart=lambda x, a: x ** 4, Quint=lambda x, a: x ** 5,
            Sine=lambda x, a: 1 - math.cos(x * math.pi / 2), Expo=lambda x, a: 2 ** (10 * (x - 1)), Circ=lambda x, a: 1 - math.sqrt(max(0, 1 - x * x)),
            Back=lambda x, a: x * x * ((1.70158 * a + 1) * x - 1.70158 * a), Elastic=lambda x, a: 1 - math.cos(x * math.pi / 2) ** 3 * math.cos(x * a * math.pi),
            Bounce=lambda x, a: min(121 / 16 * x * x, 121 / 4 * a * (x - 6 / 11) ** 2 + 1 - a, 121 * a * a * (x - 9 / 11) ** 2 + 1 - a * a,
                                    484 * a ** 3 * (x - 10.5 / 11) ** 2 + 1 - a ** 3))


def eased(name, args, x):
    """GeckoLib's easings, as its Blockbench plugin saves them on a key."""
    if name == "step":
        n = max(2, int(args[0]) if args else 2)
        return min(math.floor(x * n), n - 1) / n
    way, kind = re.fullmatch(r"ease(InOut|In|Out)(\w+)", name).groups()
    f = EASE[kind]
    a = float(args[0]) if args and args[0] is not None else 0.5 if kind == "Bounce" else 1
    if way == "In":
        return f(x, a)
    if way == "Out":
        return 1 - f(1 - x, a)
    return f(2 * x, a) / 2 if x < 0.5 else 1 - f(2 - 2 * x, a) / 2


def spline(p0, p1, p2, p3, x):
    return 0.5 * (2 * p1 + (p2 - p0) * x + (2 * p0 - 5 * p1 + 4 * p2 - p3) * x * x + (3 * p1 - p0 - 3 * p2 + p3) * x ** 3)


def bezier(a, b, i, x):
    """Value of axis i between two keys with handles, x = share of the time."""
    gap = b["t"] - a["t"]
    t1, t2 = min(max(a["right"][0][i], 0), gap) / gap, 1 + min(max(b["left"][0][i], -gap), 0) / gap
    y0, y3 = a["post"][i], b["v"][i]
    y1, y2 = y0 + a["right"][1][i], y3 + b["left"][1][i]
    lo, hi = 0.0, 1.0
    for _ in range(40):
        s = (lo + hi) / 2
        if 3 * (1 - s) ** 2 * s * t1 + 3 * (1 - s) * s * s * t2 + s ** 3 < x:
            lo = s
        else:
            hi = s
    return (1 - s) ** 3 * y0 + 3 * (1 - s) ** 2 * s * y1 + 3 * (1 - s) * s * s * y2 + s ** 3 * y3


def read_keys(model, clip, bone, keyframes, channel):
    """The keys of one channel, in the directions of the model space."""
    sign = (1, 1, 1)
    if model.old_keys and channel != "scale":
        sign = (-1, 1, 1) if channel == "position" else (-1, -1, 1)
    where, out = f"animation {clip}, bone {bone}, {channel}", []

    def numbers(point):
        v = []
        for axis, s in zip("xyz", sign):
            x = point.get(axis, 1 if channel == "scale" else 0)
            try:
                v.append(s * float(str(x).strip() or 0))
            except ValueError:
                raise Refused(f"{where}: \"{str(x).strip()}\" is an expression. Only numbers can be played, so set keys instead")
        return v

    for k in sorted((k for k in keyframes if k.get("channel") == channel), key=lambda k: k["time"]):
        points = k.get("data_points") or [{}]
        easing = k.get("easing") if k.get("easing") not in (None, "", "linear") else None
        if easing and easing != "step" and not (re.fullmatch(r"ease(InOut|In|Out)(\w+)", easing) and re.sub(r"^ease(InOut|In|Out)", "", easing) in EASE):
            raise Refused(f"{where}: there is no easing called {easing}")
        kind = k.get("interpolation") or "linear"
        if kind not in ("linear", "catmullrom", "bezier", "step"):
            raise Refused(f"{where}: keys of the kind {kind} are not known. Use linear, smooth, bezier or step")
        handle = lambda side: ([float(x) for x in k.get(f"bezier_{side}_time") or [0.1 if side == "right" else -0.1] * 3],
                               [s * float(x) for s, x in zip(sign, k.get(f"bezier_{side}_value") or [0] * 3)])
        key = dict(t=float(k["time"]), v=numbers(points[0]), post=numbers(points[-1]), kind=kind, easing=easing, args=k.get("easingArgs") or [], left=handle("left"), right=handle("right"))
        if out and key["t"] - out[-1]["t"] < 1e-6:
            out.pop()
        out.append(key)
    return out


def segment(a, b):
    """How the value gets from key a to key b."""
    if a["kind"] == "step":
        return "step"
    if "catmullrom" in (a["kind"], b["kind"]):
        return "catmullrom"
    if "bezier" in (a["kind"], b["kind"]):
        return "bezier"
    return "eased" if b["easing"] else "linear"


def track(keys, loops, length, channel):
    """(times, values, curved): curved 1 = the stretch up to this key is a smooth curve through its neighbours."""
    ways = [segment(a, b) for a, b in zip(keys, keys[1:])]
    n, closed = len(keys), loops and len(keys) > 2 and abs(keys[0]["t"]) < 1e-6 and abs(keys[-1]["t"] - length) < 1e-6
    if set(ways) <= {"linear", "catmullrom"} and all(k["v"] == k["post"] for k in keys):
        rows = [(k["t"], k["v"], int(i > 0 and ways[i - 1] == "catmullrom")) for i, k in enumerate(keys)]
        if closed and ways[0] == "catmullrom":                    # the curve goes on over the seam of the loop
            rows.insert(0, (keys[-2]["t"] - length, keys[-2]["v"], 0))
        if closed and ways[-1] == "catmullrom":
            rows.append((length + keys[1]["t"], keys[1]["v"], 0))
        return rows
    rows, off = [(keys[0]["t"], keys[0]["post"], 0)], dict(rotation=0.05, position=0.004, scale=0.001)[channel]
    for i, way in enumerate(ways):
        a, b = keys[i], keys[i + 1]
        gap = b["t"] - a["t"]
        if rows[-1][1] != a["post"]:
            rows.append((a["t"] + JUMP / 2, a["post"], 0))
        if way == "step":
            rows += [(b["t"] - JUMP, a["post"], 0)] if gap > 2 * JUMP else []
            rows.append((b["t"], b["post"], 0))
            continue
        if way != "linear":
            before = keys[i - 1]["post"] if i else keys[-2]["v"] if closed else a["post"]
            after = keys[i + 2]["v"] if i + 2 < n else keys[1]["v"] if closed else b["v"]

            def value(x):
                if way == "catmullrom":
                    return [spline(before[j], a["post"][j], b["v"][j], after[j], x) for j in range(3)]
                if way == "bezier":
                    return [bezier(a, b, j, x) for j in range(3)]
                e = eased(b["easing"], b["args"], x)
                return [a["post"][j] + (b["v"][j] - a["post"][j]) * e for j in range(3)]

            steps = max(2, math.ceil(gap * 120))
            line = [(a["t"] + gap * s / steps, value(s / steps)) for s in range(steps + 1)]
            keep = {0, steps}

            def thin(lo, hi):                                     # only the points a straight line would miss
                worst, at = off, None
                for s in range(lo + 1, hi):
                    share = (s - lo) / (hi - lo)
                    miss = max(abs(line[s][1][j] - line[lo][1][j] - (line[hi][1][j] - line[lo][1][j]) * share) for j in range(3))
                    if miss > worst:
                        worst, at = miss, s
                if at is not None:
                    keep.add(at)
                    thin(lo, at)
                    thin(at, hi)

            thin(0, steps)
            rows += [(line[s][0], line[s][1], 0) for s in sorted(keep) if 0 < s < steps]
        rows.append((b["t"], b["v"], 0))
    if rows[-1][1] != keys[-1]["post"]:
        rows.append((keys[-1]["t"] + JUMP / 2, keys[-1]["post"], 0))
    return rows


def pick_clips(model, chosen):
    """Which animation is played when: {idle, swing, swing_left: animation}."""
    clips, out = {a["name"]: a for a in model.raw.get("animations") or []}, {}
    for slot, name in chosen.items():
        if name and name not in clips:
            raise Refused(f"there is no animation {name}. There is: {', '.join(clips) or 'none'}")
        if name:
            out[slot] = clips[name]
    rest = [n for n in clips if clips[n] not in out.values()]
    left = [n for n in rest if re.search(r"left(hand)?$", n, re.I)]
    attack = [n for n in rest if n not in left and re.search(r"attack|swing|slash|stab|strike|hit|chop", n, re.I)]
    idle = [n for n in rest if n not in attack + left and re.search(r"idle|hold|loop", n, re.I)]
    for slot, names in (("idle", idle), ("swing", attack), ("swing_left", [n for n in left if re.search(r"attack|swing|slash|stab|strike|hit|chop", n, re.I)])):
        if slot not in out and names:
            out[slot] = clips[sorted(names, key=lambda n: (len(n), n))[0]]
    for n in clips:
        if clips[n] not in out.values():
            model.note(f"animation {n} is never played: there is one idle and one swing. Choose with --idle and --swing")
    if "idle" not in out:
        model.note("no idle animation found: the item stands still in the hand")
    if "swing" not in out:
        model.note("no swing animation found: only the arm moves on a hit")
    return out


def build_clips(model, chosen):
    out, picked = {}, pick_clips(model, chosen)
    names = {b["name"]: i for i, b in enumerate(model.bones)}
    for slot, a in picked.items():
        length, loops, tracks = float(a.get("length") or 0), slot == "idle", []
        for uuid, animator in (a.get("animators") or {}).items():
            keys = animator.get("keyframes") or []
            if not keys:
                continue
            if animator.get("type") == "effect" or animator.get("name") in ("Effects", "effects"):
                model.note(f"animation {a['name']}: sound and particle keys are not played. Start them in the item's code")
                continue
            if animator.get("type") == "null_object":
                raise Refused(f"animation {a['name']} moves the null object {animator.get('name')}. Bake the IK into the bones in Blockbench first")
            bone = model.by_uuid.get(uuid, names.get(animator.get("name")))
            if bone is None:
                model.note(f"animation {a['name']}: keys of {animator.get('name')}, which is no bone of the model, are left out")
                continue
            if animator.get("rotation_global") or animator.get("quaternion_interpolation"):
                raise Refused(f"animation {a['name']}, bone {animator.get('name')}: global or quaternion rotation is on. Switch it off in Blockbench and check the motion")
            for channel in CHANNELS:
                ks = read_keys(model, a["name"], animator.get("name"), keys, channel)
                if ks:
                    length = length or ks[-1]["t"]
                    tracks.append((bone, channel, ks))
        length = max(length, 0.05)
        if slot == "idle" and (a.get("loop") or "once") != "loop":
            model.note(f"animation {a['name']} is played in a loop, though it is not set to loop in Blockbench")
        done = []
        for bone, channel, ks in tracks:
            rows = track(ks, loops, length, channel)
            done.append(dict(bone=bone, channel=CHANNELS.index(channel), times=[round(t, 4) for t, _, _ in rows],
                             values=[tidy(v) for _, vs, _ in rows for v in vs], curved=[c for _, _, c in rows]))
        out[slot] = dict(length=tidy(length), tracks=done)
    return out


def strike_with_arm(data):
    """Seen from outside, leave out the start of a late swing, so that the weapon is turned furthest when the arm is down."""
    for slot, clip in data["animations"].items():
        turns = [t for t in clip["tracks"] if t["channel"] == 0]
        top = [t for t in turns if data["bones"][t["bone"]]["parent"] < 0] or turns
        if slot == "idle" or not top:
            continue
        far = max(((max(abs(v) for v in t["values"][i * 3:i * 3 + 3]), t["times"][i]) for t in top for i in range(len(t["times"]))))[1]
        if far > ARM:
            clip["head"] = tidy(far - ARM)


# ---------------------------------------------------------------- how it lies in the hand and the inventory

SIDES = dict(west=(-1, 0, 0), east=(1, 0, 0), north=(0, 0, -1), south=(0, 0, 1), up=(0, 1, 0), down=(0, -1, 0))
HELD = dict(thirdperson_righthand=((0, -90, 55), (0, 4, 0.5), 0.85), firstperson_righthand=((0, -90, 25), (1.13, 3.2, 1.13), 0.68))
EYE = (0.56 * 16, -0.52 * 16, -0.72 * 16)


def angles(m):
    y = math.asin(max(-1, min(1, m[0][2])))
    if abs(m[0][2]) > 0.99999:
        x, z = 0, math.atan2(m[1][0], m[1][1])
    else:
        x, z = math.atan2(-m[1][2], m[2][2]), math.atan2(-m[0][1], m[0][0])
    one = [round(math.degrees(v), 1) for v in (x, y, z)]
    other = [round(one[0] - math.copysign(180, one[0] or 1), 1), round((-180 if one[1] < 0 else 180) - one[1], 1), round(one[2] - math.copysign(180, one[2] or 1), 1)]
    return other if abs(other[0]) + abs(other[2]) < abs(one[0]) + abs(one[2]) else one


def fit_display(data, grip, edge, size, skip):
    """Display values for something held like a sword: vanilla's own handheld angles, moved so that the fist closes around grip."""
    points = np.unique(np.array(rest_points(data, skip)), axis=0) + [0, 0.16, 0]
    every = lambda m: points @ np.array(m)[:3, :3].T + np.array(m)[:3, 3]
    fist = [grip[0], grip[1] + 0.16, grip[2]]
    dot = lambda a, b: sum(x * y for x, y in zip(a, b))
    reach = {s: float((points @ np.array(v)).max()) - dot(fist, v) for s, v in SIDES.items()}
    along = max(SIDES, key=lambda s: reach[s])
    along = "up" if reach["up"] >= 0.6 * reach[along] else along
    blade = list(SIDES[along])
    if abs(dot(SIDES[edge], blade)) > 0.5:
        raise Refused(f"the edge cannot look {edge}, the blade points {along}. Give another side with --edge")
    left = [-v for v in SIDES[edge]]
    back = [left[1] * blade[2] - left[2] * blade[1], left[2] * blade[0] - left[0] * blade[2], left[0] * blade[1] - left[1] * blade[0]]
    upright = [[*left, 0], [*blade, 0], [*back, 0]]               # blade up, edge to the left, as on vanilla's item pictures

    def held(slot, lean=0, twist=0, shift=0):
        (x, y, z), move, scale = HELD[slot]
        palm = app(turn_display((x, y, z)), [-4.5 * scale, -4.5 * scale, 0])
        palm = [palm[0] + move[0] - shift, palm[1] + move[1], palm[2] + move[2]]
        r = angles(mul(mul(turn_display((x, y, z - 45 + lean)), axis_turn(1, twist)), upright))
        own = round(scale * size, 3)
        at = app(turn_display(r), [v * own for v in fist])
        return dict(rotation=r, translation=[round(p - a, 2) for p, a in zip(palm, at)], scale=[own] * 3)

    def framed(m, room, most, up=0):
        q = every(m)
        lo, hi = [float(v) for v in q.min(0)], [float(v) for v in q.max(0)]
        s = math.floor(min(most, room / max(hi[0] - lo[0], hi[1] - lo[1], 1)) * 100) / 100
        return dict(rotation=angles(m), translation=[round((up if i == 1 else 0) - (lo[i] + hi[i]) / 2 * s, 2) for i in range(3)], scale=[s] * 3)

    best = None
    for shift in range(0, 12, 2):                                 # first person: lean it back until it is not cut off
        for lean in range(0, 70, 5):
            pose = held("firstperson_righthand", lean, 20, shift)
            m = turn_display(pose["rotation"])
            q = points * pose["scale"][0] @ np.array(m)[:3, :3].T + np.array(m)[:3, 3] + pose["translation"] + EYE
            depth = np.maximum(-q[:, 2], 0.8) * math.tan(math.radians(35))
            x, y = 0.5 + q[:, 0] / depth / (16 / 9) / 2, 0.5 - q[:, 1] / depth / 2
            wide = x[y <= 1] if (y <= 1).any() else x
            out = float(max(0, wide.max() - 0.95) + max(0, 0.06 - y.min()) + max(0, 0.55 - wide.min()))
            cost = out * 100 + lean / 20 + shift
            if best is None or cost < best[0]:
                best = (cost, pose)
    return dict(thirdperson_righthand=held("thirdperson_righthand"), firstperson_righthand=best[1], gui=framed(mul(axis_turn(2, -45), upright), 15.5, 1),
                fixed=framed(mul(turn_display((0, 180, -45)), upright), 15.5, 1), ground=framed([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], 16, round(0.5 * size, 2), 2))


def read_display(model):
    found, out = model.raw.get("display") or {}, {}
    for slot in SLOTS:
        d = found.get(slot)
        if d:
            out[slot] = {k: [tidy(v) for v in d.get(k) or default] for k, default in (("rotation", [0, 0, 0]), ("translation", [0, 0, 0]), ("scale", [1, 1, 1]))}
    if any(k in found for k in ("thirdperson_lefthand", "firstperson_lefthand")):
        model.note("own display values for the left hand are not used: the left hand shows the mirror image of the right one")
    return out


# ---------------------------------------------------------------- posing it, to check the motion

def value_at(t, second, axis):
    times, values = t["times"], t["values"]
    n = sum(1 for x in times if x <= second)
    if n == 0:
        return values[axis]
    if n == len(times):
        return values[(n - 1) * 3 + axis]
    a, b, x = values[(n - 1) * 3 + axis], values[n * 3 + axis], (second - times[n - 1]) / (times[n] - times[n - 1])
    if not t["curved"][n]:
        return a + (b - a) * x
    return spline(values[(n - 2) * 3 + axis] if n > 1 else a, a, b, values[(n + 1) * 3 + axis] if n + 1 < len(times) else b, x)


def pose(data, clip, second):
    """The place of every bone at this second, as AnimatedWeapons.java works it out."""
    state = [[list(b["rotation"]), [0, 0, 0], [1, 1, 1]] for b in data["bones"]]
    for t in clip["tracks"] if clip else ():
        for axis in range(3):
            v = value_at(t, second, axis)
            state[t["bone"]][t["channel"]][axis] = v + (data["bones"][t["bone"]]["rotation"][axis] if t["channel"] == 0 else 0)
    out = []
    for b, (r, p, s) in zip(data["bones"], state):
        m = mul(turn(r), [[s[0], 0, 0, 0], [0, s[1], 0, 0], [0, 0, s[2], 0]])
        q = app(m, b["pivot"])
        m = [m[i][:3] + [b["pivot"][i] + p[i] - q[i]] for i in range(3)]
        out.append(mul(out[b["parent"]], m) if b["parent"] >= 0 else m)
    return out


def rest_points(data, skip=()):
    out, left_out = [], set()
    for i, (b, m) in enumerate(zip(data["bones"], pose(data, None, 0))):
        if b["name"] in skip or b["parent"] in left_out:
            left_out.add(i)
            continue
        out += [app(m, b["quads"][q + c * 3:q + c * 3 + 3]) for q in range(0, len(b["quads"]), 26) for c in range(4)]
    return out


def motion_notes(data):
    """What usually gives a motion away as made by a machine. Leads to look at, not errors."""
    say, clips = [], data["animations"]
    limit = (2.0, 0.15, 0.03)                                     # degrees, units, factor: less is not seen
    idle = clips.get("idle")
    if idle:
        # what is hidden, a full turn or a part that looks the same after half a turn does not count as a jump
        first, last, jump = pose(data, idle, 0), pose(data, idle, idle["length"]), []
        for b, m, n in zip(data["bones"], first, last):
            q = b["quads"]
            spots = {tuple(q[i + c * 3:i + c * 3 + 3]) for i in range(0, len(q), 26) for c in range(4)}
            old = [app(m, p) for p in list(spots)[:200]]
            if any(min(math.dist(app(n, p), o) for o in old) > 0.4 for p in list(spots)[:8]):
                jump.append(b["name"])
        if jump:
            say.append(f"idle: {', '.join(jump[:4])} ends where it did not begin, so it jumps every {idle['length']} s. Make the last key equal the first")
        beats = {}
        for t in idle["tracks"]:
            for axis in range(3):
                line = [value_at(t, idle["length"] * i / 40, axis) for i in range(40)]
                if max(line) - min(line) > limit[t["channel"]] / 2:
                    beats.setdefault(t["bone"], set()).update((line.index(max(line)) % 20, line.index(min(line)) % 20))
        if len(beats) > 1 and all(b == next(iter(beats.values())) for b in beats.values()):
            say.append("idle: every bone turns round at the same moment. Shift the hanging parts a few ticks later than what they hang from")
    points = rest_points(data)
    for slot in ("swing", "swing_left"):
        clip = clips.get(slot)
        if not clip or not points:
            continue
        moving = sorted({t["bone"] for t in clip["tracks"]})
        if not moving:
            continue
        below = [[i] for i in range(len(data["bones"]))]          # each bone with all that hangs from it
        for i in reversed(range(len(below))):
            if data["bones"][i]["parent"] >= 0:
                below[data["bones"][i]["parent"]] += below[i]
        main = max(moving, key=lambda i: (sum(len(data["bones"][n]["quads"]) for n in below[i]), -i))
        root, spots = data["bones"][main], []
        for i in below[main]:
            q = data["bones"][i]["quads"]
            spots += [q[n:n + 3] for n in range(0, len(q), 26)]
        if not spots:
            continue
        d = data["display"].get("firstperson_righthand")
        r = d["rotation"] if d else [0, 0, 0]
        hand = turn_display(r if slot == "swing" else [r[0], -r[1], -r[2]])
        tip = max(spots, key=lambda p: app(hand, p)[1])           # what stands highest when it is held
        step = 1 / 120
        count = max(2, round(clip["length"] / step))
        path = [app(pose(data, clip, clip["length"] * i / count)[main], tip) for i in range(count + 1)]
        speed = [math.dist(a, b) for a, b in zip(path, path[1:])]
        top = max(speed)
        if top < 1e-3:
            say.append(f"{slot}: nothing moves")
            continue
        at = speed.index(top)
        way = [(b - a) / top for a, b in zip(path[at], path[at + 1])]
        along = [sum(w * (p[i] - path[0][i]) for i, w in enumerate(way)) for p in path]
        length = max(along[at:]) - min(along[:at + 1])
        back = along[0] - min(along[:at + 1])
        if back < 0.06 * length:
            say.append(f"{slot}: no wind-up. Hold it back 10 to 25 degrees in the first 2 ticks, against the blow")
        if top < 1.6 * sum(speed) / len(speed):
            say.append(f"{slot}: it moves at an even speed. Put most of the way into 2 or 3 ticks and let the rest settle")
        if at * clip["length"] / count > 0.25 and not clip.get("head"):
            say.append(f"{slot}: the blow is fastest at tick {round(at * clip['length'] / count * 20)}, but the player's arm swings in ticks 0 to 6. "
                       "Seen from outside it looks like two blows. Put it into ticks 2 to 4, or convert with --with-arm")
        rest = [i for i, s in enumerate(speed) if s > 0.04 * top]
        if (rest[-1] - at) * clip["length"] / count < 0.12:
            say.append(f"{slot}: it stops dead. Let it run past the end, come back a little less, and settle over 4 to 8 ticks")
        if len(moving) == 1 and len(data["bones"]) > 1:
            say.append(f"{slot}: only {root['name']} moves. Let something loose follow 1 to 3 ticks later")
        if d and length > 0.4 * math.dist(tip, root["pivot"]) and sum(hand[2][i] * way[i] for i in range(3)) > 0.35:   # a stab may do that
            say.append(f"{slot}: in the hand the blow goes towards the player instead of away. Turn the swing round: change the sign of its big rotation keys")
    return say


# ---------------------------------------------------------------- into the mod

def convert(path, item=None, grip=None, edge="west", size=1.0, skip=(), chosen=None, glow=None, with_arm=False, keep=None):
    """keep: a dict that remembers the painted faces, for the next call with the same model and another motion"""
    keep = {} if keep is None else keep
    model = keep.get("model")
    if model:
        model.raw["animations"], model.notes = json.loads(Path(path).read_text(encoding="utf-8"))["animations"], list(keep["notes"])
    else:
        model = Model(path)
    item = item or re.sub(r"[^a-z0-9_]+", "_", Path(path).stem.lower()).strip("_")
    if not re.fullmatch(r"[a-z0-9_./-]+", item):
        raise Refused(f"{item} cannot be an item id. Use a-z, 0-9 and _ with --id")
    if glow:
        model.glow_from(glow)
    if "faces" not in keep:
        keep.update(faces=build_faces(model), model=model, notes=list(model.notes))
    data, image, count, dropped = keep["faces"]
    data = dict(format=1, **data)
    data["animations"] = build_clips(model, chosen or {})
    if with_arm:
        strike_with_arm(data)
        for slot, clip in data["animations"].items():
            if clip.get("head"):
                model.note(f"{slot}: seen from outside it starts {clip['head']} s in, so that it strikes with the arm. First person shows all of it")
    data["display"] = read_display(model)
    if grip or not {"thirdperson_righthand", "firstperson_righthand", "gui"} <= set(data["display"]):
        at = grip or model.grip
        if at is None:
            raise Refused("the model has no display values for the hands and the inventory. Set them in Blockbench (Display mode), or give the middle of the fist "
                          "in model coordinates: --grip 0,3,0. A locator called grip does the same")
        fitted = fit_display(data, model.moved(at), edge, size, skip)
        data["display"] = fitted if grip else {**fitted, **data["display"]}
        model.note("hand, inventory, ground and frame were worked out from the grip")
    shown = sum(len(b["quads"]) // 26 for b in data["bones"])
    text = (f"{item}: {len(model.bones)} bones, {sum(len(b['cubes']) for b in model.bones)} cubes, {shown} faces drawn ({dropped} of {count} never visible), "
            f"sheet {image.width}x{image.height}, {max(data['timeline']) + 1} frames, " + (", ".join(f"{k} {v['length']} s" for k, v in data["animations"].items()) or "no animation")
            + (", glows" if any(q[24] >= 0 for b in data["bones"] for q in (b["quads"][i:i + 26] for i in range(0, len(b["quads"]), 26))) else "") + (", see-through" if data["translucent"] else ""))
    return item, data, image, [text] + ["note: " + n for n in model.notes] + ["motion: " + n for n in motion_notes(data)]


def write(folder, data, image):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "weapon.json").write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    image.save(folder / "texture.png", optimize=True)
