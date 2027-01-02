"""The slow loops. They run in JavaScript, see packages/kit/fast.js."""
import numpy as np
import kitfast as js
HAVE, prange = True, range
def _f(a): return np.ascontiguousarray(a, np.float64)
def gas(u, v, t, k, seed, calm): R, A = np.empty(len(u)), np.empty(len(u)); js.gas(_f(u), _f(v), float(t), float(k), float(seed), float(calm), R, A); return R, A
def psdf(u, v, p): o = np.empty(len(u)); js.psdf(_f(u), _f(v), _f(p), o); return o
def ldist(u, v, p): o, w, s = np.empty(len(u)), np.zeros(len(u)), np.zeros(len(u)); js.ldist(_f(u), _f(v), _f(p), o, w, s); return o, w, s
def ras(img, zb, f, g, tex, part): js.ras(img, zb, _f(f), _f(g), np.ascontiguousarray(tex, np.uint8), int(part))
def faces(color, depth, sheet, O, A, B, N, area, box, cam, tri, lo, hi, rgb, lit, glows, blend, late):
    if not len(area): return
    c, d, l = np.ascontiguousarray(color, np.float32), np.ascontiguousarray(depth, np.float32), np.zeros(len(area))
    js.faces(c, d, np.ascontiguousarray(sheet, np.float32), *(_f(x) for x in (O, A, B, N, area, box)), *(float(x) for x in cam), *(_f(x) for x in (tri, lo, hi, rgb, lit, glows)), bool(blend), l)
    if c is not color: color[...] = c
    if d is not depth: depth[...] = d
    late[:] = l > 0
def fill(img, zb, P, UV, NR, S, TEX, focus, near, glow, blend):
    if len(P): js.fill(img, zb, _f(P), _f(UV), _f(NR), _f(S), np.ascontiguousarray(TEX, np.uint8), float(focus), float(near), bool(glow), bool(blend))
