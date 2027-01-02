"""Flat shapes that know their signed distance (positive inside), smooth curves, distance to a line."""
import numpy as np, math
from . import fast
def _b(x, sh): return np.ascontiguousarray(np.broadcast_to(np.asarray(x, float), sh)).ravel()
def line_dist(u, v, c):
    """distance to an open line, way along it, side (+1 left of its direction)"""
    sh = np.broadcast(u, v).shape; c = np.ascontiguousarray(np.asarray(c, float)[:, :2]); o, w, s = fast.ldist(_b(u, sh), _b(v, sh), c)
    return o.reshape(sh), w.reshape(sh), s.reshape(sh)
class Shape:
    def __init__(s, f, bounds, pts=None): s.f, s.bounds, s.pts = f, tuple(float(x) for x in bounds), pts
    def sdf(s, u, v): return s.f(np.asarray(u, float), np.asarray(v, float))
    def has(s, u, v): return s.sdf(u, v) >= 0
    def grow(s, d): b = s.bounds; return s if not d else Shape(lambda u, v: s.f(u, v) + d, (b[0] - d, b[1] - d, b[2] + d, b[3] + d))
    def __or__(s, o): a, b = s.bounds, o.bounds; return Shape(lambda u, v: np.maximum(s.f(u, v), o.f(u, v)), (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])))
    def __and__(s, o): a, b = s.bounds, o.bounds; return Shape(lambda u, v: np.minimum(s.f(u, v), o.f(u, v)), (max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))
    def __sub__(s, o): return Shape(lambda u, v: np.minimum(s.f(u, v), -o.f(u, v)), s.bounds, s.pts)
    def move(s, du, dv): b = s.bounds; return Shape(lambda u, v: s.f(u - du, v - dv), (b[0] + du, b[1] + dv, b[2] + du, b[3] + dv), None if s.pts is None else s.pts + [du, dv])
    @property
    def corners(s): b = s.bounds; return s.pts if s.pts is not None else np.array([(b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3])])
def poly(p):
    p = np.array(p, float)[:, :2]; p = p[:-1] if len(p) > 3 and np.allclose(p[0], p[-1]) else p; p = np.ascontiguousarray(p)
    def f(u, v): sh = np.broadcast(u, v).shape; return fast.psdf(_b(u, sh), _b(v, sh), p).reshape(sh)
    return Shape(f, (*p.min(0), *p.max(0)), p)
def disc(c, r): return Shape(lambda u, v: r - np.hypot(u - c[0], v - c[1]), (c[0] - r, c[1] - r, c[0] + r, c[1] + r), np.array([(c[0] + r * math.cos(a), c[1] + r * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 25)[:-1]]))
def rect(u0, v0, u1, v1): return poly([(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
def stroke(c, w):
    """a line with thickness; w = width, or a function of the way 0..1"""
    c = np.array(c, float)[:, :2]; d = np.r_[0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))]; tot = d[-1]; W = np.array([(w(t) if callable(w) else w) / 2 for t in d / tot]); m = W.max()
    def f(u, v): q, t, _ = line_dist(u, v, c); return np.interp(t, d, W) - q
    return Shape(f, (*(c.min(0) - m), *(c.max(0) + m)))
def mirror(p): p = np.array(p, float); return np.r_[p, (p * [1, -1])[::-1]]          # a half outline -> the whole one, mirrored about v = 0
def _seg(p, a, b): d = b - a; t = np.clip(((p - a) @ d) / (d @ d + 1e-12), 0, 1); return np.linalg.norm(p - a - t[:, None] * d, axis=1)
def simplify(c, tol):
    c = np.asarray(c, float)
    if len(c) < 3: return c
    q = _seg(c, c[0], c[-1]); i = int(np.argmax(q)); return np.array([c[0], c[-1]]) if q[i] <= tol else np.r_[simplify(c[:i + 1], tol)[:-1], simplify(c[i:], tol)]
def spline(d, p, x, closed=False):
    d, p = np.asarray(d, float), np.asarray(p, float); n = len(d); h = np.diff(d); A = np.zeros((n, n)); R = np.zeros((n, p.shape[1]))
    for i in range(1, n - 1): A[i, i - 1], A[i, i], A[i, i + 1] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]; R[i] = 6 * ((p[i + 1] - p[i]) / h[i] - (p[i] - p[i - 1]) / h[i - 1])
    if closed: A[0, 0], A[0, -1] = 1, -1; A[-1, 0], A[-1, 1], A[-1, -2], A[-1, -1] = 2 * h[0], h[0], h[-1], 2 * h[-1]; R[-1] = 6 * ((p[1] - p[0]) / h[0] - (p[-1] - p[-2]) / h[-1])
    else: A[0, 0] = A[-1, -1] = 1
    M = np.linalg.solve(A, R); i = np.clip(np.searchsorted(d, x, side='right') - 1, 0, n - 2); H = h[i][:, None]; a = (d[i + 1] - x)[:, None]; b = (x - d[i])[:, None]
    return M[i] * a**3 / (6 * H) + M[i + 1] * b**3 / (6 * H) + (p[i] / H - M[i] * H / 6) * a + (p[i + 1] / H - M[i + 1] * H / 6) * b
def curve(pts, step=.5, closed=False, n=None):
    """smooth line through the points (2D or 3D). n = number of points instead of a step"""
    p = np.array(pts, float); p = np.r_[p, p[:1]] if closed else p
    if len(p) < 3: return np.linspace(p[0], p[-1], n or max(3, int(np.linalg.norm(p[-1] - p[0]) / step)))
    q = np.linalg.norm(np.diff(p, axis=0), axis=1); d = np.r_[0, np.cumsum(q**.5)]; return spline(d, p, np.linspace(0, d[-1], n or max(3, int(q.sum() / step))), closed)
def along(c, t):
    """the point at t 0..1 of a line, by length"""
    c = np.asarray(c, float); d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))]; return np.stack([np.interp(np.asarray(t) * d[-1], d, c[:, i]) for i in range(c.shape[1])], -1)
def arc(cu, cv, r, a0, a1, n=40): a = np.radians(np.linspace(a0, a1, n)); return np.c_[cu + r * np.cos(a), cv + r * np.sin(a)]

def join(*lines):
    """several lines one after another, as one line or outline"""
    return np.concatenate([np.asarray(l, float) for l in lines])
