"""figure.py - the player's body as the renderer poses it from outside: pelvis, chest, head, arms with elbows, legs with knees. Used by the kit and the previews; AnimatedWeapons.java (class Figure) does the same.

Body space: 1/16 block, x to the player's right, y up, z backwards, 0 between the shoulders of the standing player, ground y=-22."""
import math
import numpy as np

WAIST, PELVIS = np.array([0, -5., 0]), np.array([0, -10., 0])
ARM, LEG, PULL = 4., 6., 2.              # shoulder - elbow - fist, hip - knee - sole, how far the shoulder goes along
ELBOW = dict(right=np.array([.65, -1., .45]), left=np.array([-.65, -1., .45]))

def unit(v): v = np.asarray(v, float); n = np.linalg.norm(v); return v / (n if n > 1e-9 else 1)
def rot(axis, degrees):
    x, y, z = unit(axis); a = math.radians(degrees); c, s = math.cos(a), math.sin(a); t = 1 - c
    return np.array([[t * x * x + c, t * x * y - s * z, t * x * z + s * y], [t * x * y + s * z, t * y * y + c, t * y * z - s * x], [t * x * z - s * y, t * y * z + s * x, t * z * z + c]])
def lean(twist=0, bend=0, side=0):
    """twist: to the player's right, bend: forwards, side: towards the right shoulder"""
    return rot((0, 1, 0), -twist) @ rot((1, 0, 0), -bend) @ rot((0, 0, 1), -side)
def least(a, b):
    """the smallest turn that takes direction a to b"""
    a, b = unit(a), unit(b); c = float(a @ b); v = np.cross(a, b)
    if c < -.9999: v = unit(np.cross(a, [1, 0, 0] if abs(a[0]) < .8 else [0, 1, 0])); return 2 * np.outer(v, v) - np.eye(3)
    k = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]]); return np.eye(3) + k + k @ k / (1 + c)

class Body:
    """pelvis: shift and turn, chest: turn against the pelvis"""
    def __init__(s, shift=(0, 0, 0), hips=np.eye(3), chest=np.eye(3)): s.shift, s.H, s.C = np.asarray(shift, float), hips, hips @ chest; s.waist = s.low(WAIST)
    def low(s, p): return PELVIS + s.shift + s.H @ (np.asarray(p, float) - PELVIS)
    def up(s, p): return s.waist + s.C @ (np.asarray(p, float) - WAIST)
    def out(s, p): return WAIST + s.C.T @ (np.asarray(p, float) - s.waist)        # a place in the room -> against the chest
    def shoulder(s, side): return s.up((5 if side == 'right' else -5, 0, 0))
    def hip(s, side): return s.low((1.9 if side == 'right' else -1.9, -10, 0))

def limb(root, goal, pole, a, b, pull=0.):
    """two bones of the lengths a and b. -> root (pulled along when it is too far), joint, end"""
    d = goal - root; n = np.linalg.norm(d); most = a + b - .02
    if n > most: root = root + d / n * min(pull, n - most); d = goal - root; n = np.linalg.norm(d)
    u = d / max(n, 1e-6) if n > 1e-6 else np.array([0, -1., 0]); m = min(max(n, abs(a - b) + 1.2), most); x = (a * a - b * b + m * m) / (2 * m); h = math.sqrt(max(0, a * a - x * x))
    side = pole - u * (pole @ u); k = np.linalg.norm(side)
    if k < 1e-4: side = np.cross(u, [1, 0, 0]); k = np.linalg.norm(side)
    return root, root + u * x + side / k * h, root + u * m

def frames(root, joint, end, back):
    """the turns of both bones: x to the side, y down along the limb, z backwards; 'back' is where z should look for the lower one"""
    y = unit(end - joint); z = back - y * (back @ y); z = unit(z) if np.linalg.norm(z) > 1e-4 else unit(np.cross(y, [1, 0, 0])); low = np.stack([np.cross(y, z), y, z], -1); return least(y, unit(joint - root)) @ low, low

def bent(P, U, N, e, rel, uv_len):
    """faces of one limb in its own space (y along the limb), cut at y=e and bent there with a mitre. rel: turn of the lower half against the upper one"""
    n = unit(np.array([0, 1., 0]) + rel @ [0, 1., 0]); out = [[], [], []]
    def seam(p):                                    # the point of this edge that lies on the mitre
        o = np.array([p[0], 0, p[2]]); a = -(o @ n) / n[1] if abs(n[1]) > .2 else 0; a = max(-3.4, min(3.4, a)); hi = o + [0, a, 0]; m = (hi + rel @ (o - [0, a, 0])) / 2; k = np.linalg.norm(m); return np.array([0, e, 0]) + m * min(1.4, np.linalg.norm(hi) / max(k, 1e-6))   # a twist would make the waist thin
    turn = lambda p: np.array([0, e, 0]) + rel @ (p - [0, e, 0])
    for q, u, m in zip(P, U, N):
        y = q[:, 1]
        if y.max() <= e: out[0].append(q); out[1].append(u); out[2].append(m); continue
        if y.min() >= e: out[0].append([turn(p) for p in q]); out[1].append(u); out[2].append(rel @ m); continue
        top, low, tu, lu = q.copy(), q.copy(), u.copy(), u.copy()
        for i in range(4):
            j = next(j for j in range(4) if j != i and abs(q[j][1] - q[i][1]) > 1e-6 and np.hypot(q[j][0] - q[i][0], q[j][2] - q[i][2]) < 1e-6); k = (e - q[i][1]) / (q[j][1] - q[i][1]); mid = u[i] + (u[j] - u[i]) * k; s = seam(q[i])
            if q[i][1] < e: low[i], lu[i] = s, mid; top[i] = q[i]
            else: top[i], tu[i] = s, mid; low[i] = turn(q[i])
        out[0] += [top, low]; out[1] += [tu, lu]; out[2] += [m, rel @ m]
    return [np.array(x, float) for x in out]
