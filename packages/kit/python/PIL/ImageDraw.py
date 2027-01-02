import numpy as np
from .Image import _colour
from .ImageFont import GLYPHS
class Draw:
    def __init__(s, im, mode=None): s.im, s.blend = im, mode == 'RGBA' and im.mode == 'RGB'; im.a = im.a if im.a.flags.writeable else im.a.copy()
    def _put(s, mask, x, y, fill):
        to, of = s.im._where(int(x), int(y), mask.shape[1], mask.shape[0]); a = s.im.a[to]; m = mask[of]; f = (fill,) if np.ndim(fill) == 0 else fill
        if s.blend and len(f) == 4: k = f[3] / 255; a[m] = np.rint(a[m] * (1 - k) + np.array(f[:3]) * k).astype(np.uint8)
        else: a[m] = _colour(fill, s.im.mode)
    def text(s, at, text, fill=255, font=None, **k):
        for n, line in enumerate(str(text).split('\n')):
            g = [GLYPHS[ord(c) - 32 if 32 <= ord(c) < 127 else 31] for c in line]
            if g: s._put(np.concatenate(g, 1), at[0], at[1] + 15 * n, fill)
    def textlength(s, text, font=None): return 8. * len(text)
    def textbbox(s, at, text, font=None): return at[0], at[1], at[0] + 8 * len(text), at[1] + 15
    def rectangle(s, box, fill=None, outline=None, width=1):
        if np.ndim(box[0]): box = (*box[0], *box[1])
        x0, y0, x1, y1 = (int(round(v)) for v in box); w, h = x1 - x0 + 1, y1 - y0 + 1
        if w < 1 or h < 1: return
        m = np.ones((h, w), bool)
        if fill is not None: s._put(m, x0, y0, fill)
        if outline is not None: m[width:h - width, width:w - width] = False; s._put(m, x0, y0, outline)
    def line(s, pts, fill=255, width=1):
        p = np.array(pts, float).reshape(-1, 2)
        for a, b in zip(p[:-1], p[1:]):
            for q in np.linspace(a, b, int(np.abs(b - a).max()) + 2): s._put(np.ones((width, width), bool), round(q[0] - (width - 1) / 2), round(q[1] - (width - 1) / 2), fill)
    def point(s, at, fill=255): s._put(np.ones((1, 1), bool), at[0], at[1], fill)
