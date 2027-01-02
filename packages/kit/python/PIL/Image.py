import builtins, struct, zlib
import numpy as np
NEAREST, BOX = 0, 4
MAX_IMAGE_PIXELS = None
BANDS = {'1': 1, 'L': 1, 'LA': 2, 'RGB': 3, 'RGBA': 4}
class Dither: NONE = 0; FLOYDSTEINBERG = 3
class Resampling: NEAREST, BOX = NEAREST, BOX
class Transpose: FLIP_LEFT_RIGHT, FLIP_TOP_BOTTOM = 0, 1


def _colour(c, mode):
    n = BANDS[mode]
    c = (c,) * n if np.ndim(c) == 0 else tuple(c)
    return np.array((c + (255,) * 4)[:n], np.uint8)


class Image:
    """a picture: a holds rows, columns, bands"""
    def __init__(s, a, mode):
        s.a, s.mode, s.info = a if a.ndim == 3 else a[..., None], mode, {}

    width = property(lambda s: s.a.shape[1])
    height = property(lambda s: s.a.shape[0])
    size = property(lambda s: (s.width, s.height))

    def __array__(s, dtype=None, copy=None):
        a = s.a[..., 0] if s.a.shape[2] == 1 else s.a
        return np.array(a, dtype or a.dtype)

    def copy(s): return Image(s.a.copy(), s.mode)
    def load(s): return s
    def close(s): pass
    def tobytes(s): return s.a.tobytes()
    def getextrema(s):
        e = [(int(s.a[..., i].min()), int(s.a[..., i].max())) for i in range(s.a.shape[2])]
        return e[0] if len(e) == 1 else tuple(e)
    def histogram(s): return [int(x) for i in range(s.a.shape[2]) for x in np.bincount(s.a[..., i].ravel(), minlength=256)]
    def getchannel(s, c): return Image(s.a[..., s.mode.index(c) if isinstance(c, str) else c].copy(), 'L')
    def split(s): return tuple(s.getchannel(i) for i in range(s.a.shape[2]))
    def putalpha(s, m):
        if s.mode != 'RGBA': s.a, s.mode = s.convert('RGBA').a, 'RGBA'
        s.a = s.a.copy(); s.a[..., 3] = m if np.ndim(m) == 0 and not isinstance(m, Image) else m.a[..., 0]
    def point(s, f):
        t = np.array([int(f(i)) for i in range(256)] if callable(f) else f).clip(0, 255).astype(np.uint8)
        return Image(t[s.a], s.mode)
    def getbbox(s):
        m = s.a[..., -1 if s.mode == 'RGBA' else slice(None)]
        m = m > 0 if m.ndim == 2 else (m > 0).any(-1)
        if not m.any(): return None
        y, x = np.nonzero(m.any(1))[0], np.nonzero(m.any(0))[0]
        return int(x[0]), int(y[0]), int(x[-1]) + 1, int(y[-1]) + 1

    def convert(s, mode):
        if mode == s.mode: return s.copy()
        a = s.a; n = BANDS[s.mode]
        rgb = np.repeat(a[..., :1], 3, 2) if n < 3 else a[..., :3]
        al = a[..., -1:] if n in (2, 4) else np.full(a.shape[:2] + (1,), 255, np.uint8)
        if mode == 'RGB': o = rgb.copy()
        elif mode == 'RGBA': o = np.concatenate([rgb, al], 2)
        elif mode == 'L': o = ((rgb @ np.array([19595, 38470, 7471]) + 32768) >> 16).astype(np.uint8)[..., None]
        else: raise ValueError(f'convert to {mode}')
        r = Image(o, mode); r.info = dict(s.info); return r

    def crop(s, box):
        x0, y0, x1, y1 = (int(round(v)) for v in box)
        o = np.zeros((max(0, y1 - y0), max(0, x1 - x0), s.a.shape[2]), np.uint8)
        u0, v0, u1, v1 = max(0, x0), max(0, y0), min(s.width, x1), min(s.height, y1)
        if u1 > u0 and v1 > v0: o[v0 - y0:v1 - y0, u0 - x0:u1 - x0] = s.a[v0:v1, u0:u1]
        return Image(o, s.mode)

    def _where(s, x, y, w, h):
        u0, v0, u1, v1 = max(0, x), max(0, y), min(s.width, x + w), min(s.height, y + h)
        return (slice(v0, max(v0, v1)), slice(u0, max(u0, u1))), (slice(v0 - y, max(v0, v1) - y), slice(u0 - x, max(u0, u1) - x))

    def paste(s, im, box=None, mask=None):
        x, y = (0, 0) if box is None else (int(box[0]), int(box[1]))
        if isinstance(im, Image): src = im.convert(s.mode).a
        else:
            w, h = (box[2] - x, box[3] - y) if box is not None and len(box) == 4 else mask.size if mask is not None else s.size
            src = np.broadcast_to(_colour(im, s.mode), (h, w, s.a.shape[2]))
        to, of = s._where(x, y, src.shape[1], src.shape[0])
        if not s.a.flags.writeable: s.a = s.a.copy()
        if mask is None: s.a[to] = src[of]; return
        m = mask.a[..., -1:][of].astype(np.float32) / 255
        s.a[to] = np.rint(s.a[to] * (1 - m) + src[of] * m).astype(np.uint8)

    def alpha_composite(s, im, dest=(0, 0)):
        to, of = s._where(int(dest[0]), int(dest[1]), im.width, im.height)
        s.a = s.a.copy(); s.a[to] = _over(s.a[to], im.a[of])

    def resize(s, size, resample=BOX):
        w, h = (int(v) for v in size); W, H = s.size
        if (w, h) == (W, H): return s.copy()
        if resample == NEAREST:
            return Image(s.a[((np.arange(h) + .5) * H / h).astype(int)][:, ((np.arange(w) + .5) * W / w).astype(int)], s.mode)
        a = s.a.astype(np.float32)
        al = a[..., 3:] / 255 if s.mode == 'RGBA' else None
        if al is not None: a = np.concatenate([a[..., :3] * al, a[..., 3:]], 2)
        if W % w == 0 and H % h == 0: a = a.reshape(h, H // h, w, W // w, -1).mean((1, 3))
        else:
            for ax, n, N in ((0, h, H), (1, w, W)):
                c = np.concatenate([np.zeros_like(a[:1] if ax == 0 else a[:, :1], np.float64), np.cumsum(a, ax, dtype=np.float64)], ax)
                e = np.arange(n + 1) * N / n; i = np.minimum(e.astype(int), N - 1); f = (e - i).reshape((-1, 1, 1) if ax == 0 else (1, -1, 1))
                v = np.take(c, i, ax) * (1 - f) + np.take(c, i + 1, ax) * f
                a = np.diff(v, axis=ax) * n / N
        if al is not None: a = np.concatenate([np.where(a[..., 3:] > 0, a[..., :3] / np.maximum(a[..., 3:], 1e-6) * 255, 0), a[..., 3:]], 2)
        return Image(np.rint(a).clip(0, 255).astype(np.uint8), s.mode)

    def transpose(s, how): return Image(s.a[:, ::-1].copy() if how == 0 else s.a[::-1].copy(), s.mode)

    def save(s, to, format=None, optimize=False, compress_level=6, **more):
        if more.get('save_all') or str(to).lower().endswith('.gif'): raise OSError('only PNG here')
        h, w, n = s.a.shape
        kind = {1: 0, 2: 4, 3: 2, 4: 6}[n]; row = s.a.reshape(h, w * n).astype(np.uint8)
        if h * w * n > 4_000_000: raw = np.concatenate([np.zeros((h, 1), np.uint8), row], 1)
        else: raw = np.concatenate([np.full((h, 1), 2, np.uint8), row - np.concatenate([np.zeros((1, w * n), np.uint8), row[:-1]])], 1)
        part = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
        d = b'\x89PNG\r\n\x1a\n' + part(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, kind, 0, 0, 0)) + part(b'IDAT', zlib.compress(raw.tobytes(), min(compress_level, 6))) + part(b'IEND', b'')
        if hasattr(to, 'write'): to.write(d)
        else:
            with builtins.open(to, 'wb') as f: f.write(d)


def _over(under, over):
    b, a = under.astype(np.float32), over.astype(np.float32); x, y = a[..., 3:] / 255, b[..., 3:] / 255; z = x + y * (1 - x)
    c = np.where(z > 0, (a[..., :3] * x + b[..., :3] * y * (1 - x)) / np.maximum(z, 1e-6), 0)
    return np.rint(np.concatenate([c, z * 255], -1)).astype(np.uint8)
def new(mode, size, color=0): return Image(np.broadcast_to(_colour(color, mode) if np.ndim(color) or mode not in ('RGBA', 'LA') or color else np.zeros(BANDS[mode], np.uint8), (int(size[1]), int(size[0]), BANDS[mode])).copy(), mode)
def fromarray(a, mode=None):
    a = np.asarray(a)
    if a.dtype == bool: a = a * 255
    return Image(np.ascontiguousarray(a, np.uint8).copy(), mode or {2: 'L'}.get(a.ndim) or {3: 'RGB', 4: 'RGBA', 1: 'L'}[a.shape[2]])
def alpha_composite(a, b): return Image(_over(a.a, b.a), 'RGBA')
def composite(a, b, mask): o = b.copy(); o.paste(a, (0, 0), mask); return o
def open(f):
    d = f.read() if hasattr(f, 'read') else builtins.open(f, 'rb').read()
    if d[:8] != b'\x89PNG\r\n\x1a\n': raise OSError('only PNG here')
    at, data, pal, tr = 8, [], None, None
    while at < len(d):
        n, t = struct.unpack('>I4s', d[at:at + 8]); v = d[at + 8:at + 8 + n]; at += 12 + n
        if t == b'IHDR': w, h, bits, kind, _, _, lace = struct.unpack('>IIBBBBB', v)
        elif t == b'IDAT': data.append(v)
        elif t == b'PLTE': pal = np.frombuffer(v, np.uint8).reshape(-1, 3)
        elif t == b'tRNS': tr = np.frombuffer(v, np.uint8)
    if bits != 8 or lace: raise OSError('this kind of PNG is not read here')
    n = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[kind]; raw = np.frombuffer(zlib.decompress(b''.join(data)), np.uint8).reshape(h, 1 + w * n); how = raw[:, 0]; row = raw[:, 1:]; o = np.zeros((h, w * n), np.uint8); up = np.zeros(w * n, np.uint8)
    for y in range(h):
        k, r = how[y], row[y]
        if k == 0: c = r
        elif k == 2: c = r + up
        elif k == 1: c = np.cumsum(r.reshape(w, n), 0, dtype=np.uint8).ravel()
        else:
            c = bytearray(r.tobytes()); u = up.tobytes()
            for i in range(w * n):
                a = c[i - n] if i >= n else 0; b = u[i]
                if k == 3: c[i] = (c[i] + (a + b) // 2) & 255
                else:
                    e = u[i - n] if i >= n else 0; p = a + b - e; x, y_, z = abs(p - a), abs(p - b), abs(p - e)
                    c[i] = (c[i] + (a if x <= y_ and x <= z else b if y_ <= z else e)) & 255
            c = np.frombuffer(bytes(c), np.uint8)
        o[y] = up = c
    o = o.reshape(h, w, n)
    if kind == 3:
        al = np.full(len(pal), 255, np.uint8)
        if tr is not None: al[:len(tr)] = tr
        o = np.concatenate([pal[o[..., 0]], al[o[..., 0]][..., None]], 2)
    return Image(o, {1: 'L', 2: 'LA', 3: 'RGB', 4: 'RGBA'}[o.shape[2]])
