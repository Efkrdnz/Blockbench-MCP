"""The commands of the weapon kit, as bb_weapon calls them. Everything lies in the browser's memory; what the AI wrote comes
along with every call, and what was made goes back in the answer."""
import contextlib, hashlib, importlib, io, json, os, re, shutil, sys, traceback
from pathlib import Path
import numpy as np

KIT = Path('/kit')
SIDE = -38                                      # the camera stands beside the cut, or the blade would go through it
FILES = ('sketch.py', 'weapon.py', 'attacks.py')
KINDS = ('dagger', 'sword', 'katana', 'greatsword', 'axe', 'hammer', 'scythe', 'staff', 'spear')
LONG = ('axe', 'hammer', 'scythe', 'staff', 'spear')
GROUND, INK = (236, 234, 228), (18, 18, 20)
COMMANDS = {}
loaded = None                                   # which weapon.py the kit holds at the moment


class Stop(Exception): pass


def still_now(): from kit import core; return core.CFG['still']


def begin():
    """once, when Python has started"""
    sys.dont_write_bytecode = True


def step(text):
    """one call. ask: name, files, line (a command), want (model, game, film)"""
    ask = json.loads(text); w = Weapon(ask['name'], ask['files']); said, ok = io.StringIO(), True; answer = {}
    with contextlib.redirect_stdout(said):
        try:
            words = ask.get('line', '').split(); still(not ask.get('full'))
            if words:
                if words[0] not in COMMANDS: raise Stop(f'There is no command "{words[0]}". There are: {", ".join(COMMANDS)}.')
                answer.update(COMMANDS[words[0]](w, options(words[1:])) or {})
            if 'model' in ask.get('want', ()): answer['model'] = w.model()
            if 'game' in ask.get('want', ()): answer['game'] = w.game()
        except Stop as e: ok = False; print(e)
        except SystemExit as e: ok = not e.code; isinstance(e.code, str) and print(e.code)
        except Exception as e:
            ok = False
            where = [f for f in traceback.extract_tb(e.__traceback__) if Path(f.filename).parent == w.home]
            print(f'{type(e).__name__}: {e}'[:700] + (f'\n  {Path(where[-1].filename).name}, line {where[-1].lineno}: {where[-1].line[:200]}' if where else f'\n  line {e.lineno}: {(e.text or "").strip()[:200]}' if isinstance(e, SyntaxError) else '\n  ' + traceback.format_exc().strip().split('\n')[-3].strip()))
    written = {f: w.text(f) for f in FILES if w.text(f) != ask['files'].get(f, '')}
    return {**answer, 'files': written, 'said': '\n'.join(l.rstrip() for l in said.getvalue().split('\n') if l.strip() and not NOISE.search(l)), 'ok': ok}


def still(on):
    """while somebody works on a weapon its moving paint stands still; what is meant for the user and the game has all of it"""
    from kit import core, out
    if core.CFG['still'] != on: core.CFG['still'] = on; out.KEEP.clear()


NOISE = re.compile(r'faces drawn|written to /kit|arm is too short by up to [0-3]\.')


def options(words):
    """--zoom 10 40 --clay -> {'zoom': ['10', '40'], 'clay': []}, the rest under ''"""
    out, at = {'': []}, ''
    for x in words:
        if x.startswith('--'): at = x[2:]; out[at] = []
        else: out[at].append(x)
    return out


def command(f): COMMANDS[f.__name__] = f; return f


def png(im): s = io.BytesIO(); im.save(s, 'PNG'); return s.getvalue()


class Weapon:
    def __init__(s, name, files):
        s.name, s.home = name, KIT / 'weapons' / name; s.out = s.home / 'out'; s.out.mkdir(parents=True, exist_ok=True)
        for f in FILES:
            p = s.home / f
            if files.get(f): (not p.exists() or s.text(f) != files[f]) and p.write_text(files[f], encoding='utf-8')
            elif p.exists(): p.unlink()
        # weapon.py may take its outlines from sketch.py
        sys.path[:] = [p for p in sys.path if not p.startswith(str(KIT / 'weapons'))] + [str(s.home)]
        sys.modules.pop('sketch', None); importlib.invalidate_caches()

    def text(s, f): p = s.home / f; return p.read_text(encoding='utf-8') if p.exists() else ''
    def texts(s): return s.name, s.text('sketch.py'), s.text('weapon.py')
    def state(s, *files): return hashlib.sha1('\0'.join([s.name, str(still_now()), *(s.text(f) for f in files)]).encode()).hexdigest()

    def run(s, f):
        p = s.home / f; g = {'__name__': p.stem, '__file__': str(p)}; exec(compile(s.text(f), str(p), 'exec'), g); return g

    def load(s):
        """the kit holds this weapon"""
        global loaded
        from kit import core, fx, motion, out, view
        if not s.text('weapon.py'): raise Stop('There is no weapon.py yet.')
        if loaded == s.texts(): return core
        loaded = None; core.reset(); fx._clear(); motion.ANIMS.clear(); view.CACHE.clear(); out.KEEP.clear()
        s.run('weapon.py')
        if not core.BOXES: raise Stop('weapon.py builds nothing yet.')
        core.CFG['name'] = s.name; core.part(); loaded = s.texts(); return core

    def write(s):
        from kit import out
        return out.bbmodel(s.out / 'model.bbmodel')

    def model(s):
        """the .bbmodel, with its place in the hand when that is known"""
        s.load(); s.write(); m = json.loads((s.out / 'model.bbmodel').read_text(encoding='utf-8')); g = s.folder() / 'weapon.json'
        if s.fresh(): m['display'] = json.loads(g.read_text(encoding='utf-8'))['display']
        return json.dumps(m, separators=(',', ':'))

    def folder(s): return s.out / 'game' / s.name
    def fresh(s): p = s.out / 'built'; return p.exists() and p.read_text() == s.state(*FILES)

    def item(s):
        """built for the game, from what the files say now"""
        from kit import gameview
        if not s.fresh(): s.build()
        return gameview, gameview.load(s.folder())[0]

    def build(s):
        base, state = s.out / 'base', s.state('sketch.py', 'weapon.py'); s.load()
        if not (base / 'state').exists() or (base / 'state').read_text() != state:
            said = io.StringIO()
            with contextlib.redirect_stdout(said): s.plain()
            shutil.rmtree(base, ignore_errors=True); shutil.copytree(s.folder(), base); (base / 'said').write_text(said.getvalue()); (base / 'state').write_text(state); print(said.getvalue(), end='')
        shutil.rmtree(s.folder(), ignore_errors=True); shutil.copytree(base, s.folder(), ignore=shutil.ignore_patterns('said', 'state'))
        if s.text('attacks.py'):
            import chain
            for n in chain.Maker(str(s.folder()), str(s.folder()), s.run('attacks.py')).all(): print('- ' + n)
        (s.out / 'built').write_text(s.state(*FILES))

    def plain(s):
        """without attacks: that much stays when only attacks.py changes"""
        from kit import check, gameview, out
        s.write(); p = s.out / 'model.bbmodel'; shutil.rmtree(s.folder(), ignore_errors=True)
        _, im, said = out.game(p, s.folder()); lifted = check.lift(gameview.load(s.folder())[0])
        if lifted and not s.text('attacks.py'): print('swing(): ' + lifted)
        if lifted: s.write(); _, im, said = out.game(p, s.folder())
        for x in said:
            if 'were worked out from the grip' not in x: print(x)

    def game(s):
        from PIL import Image
        s.item(); w, h = Image.open(s.folder() / 'texture.png').size; w * h * 4 > 24e6 and print(f'{w * h * 4 / 1e6:.0f} MB of texture in the game is a lot: fewer live pieces, smaller effects, or frames=16 in weapon(..)')
        return {f: (s.folder() / f).read_bytes() for f in ('weapon.json', 'texture.png')}


# ---- the idea

def start_files(w, kind):
    from kit.check import LENGTH
    lo, hi = LENGTH[kind]; sketch_, weapon_ = (KIT / 'kit' / 'start.txt').read_text(encoding='utf-8').split('=====\n')
    for a, b in (('NAME', w.name), ('KIND', kind), ('LENGTH', f'{lo} to {hi}'), ('GRIPU', '10' if kind == 'dagger' else '30' if kind in LONG else '17')): sketch_, weapon_ = sketch_.replace(a, b), weapon_.replace(a, b)
    return sketch_, weapon_


@command
def start(w, o):
    kind = (o.get('kind') or ['sword'])[0]
    if kind not in KINDS: raise Stop(f'kind is one of {", ".join(KINDS)}.')
    for f, text in zip(FILES, start_files(w, kind)): (w.home / f).write_text(text, encoding='utf-8')
    print(w.text('sketch.py'))


def ideas(w):
    from kit import shape
    whole = lambda q: q if isinstance(q, shape.Shape) else shape.poly(q); out = {}
    for n, v in w.run('sketch.py').get('IDEAS', {}).items():
        parts = [(v,)] if isinstance(v, shape.Shape) else [x if isinstance(x, tuple) else (x,) for x in v]
        out[str(n)] = [(whole(p[0]), p[1] if len(p) > 1 else None) for p in parts]
    if not out: raise Stop('IDEAS in sketch.py is empty.')
    return out


def bounds(parts): b = np.array([s.bounds for s, c in parts if c != 'cut']); return b[:, 0].min(), b[:, 1].min(), b[:, 2].max(), b[:, 3].max()


def drawn(parts, size, scale, turn=0., black=False, ss=2):
    """a picture of an idea on paper"""
    from kit import core
    from PIL import Image
    W, H = size; b = bounds(parts); r = np.radians(turn)
    x, y = np.meshgrid(((np.arange(W * ss) + .5) / ss - W / 2) / scale, (H / 2 - (np.arange(H * ss) + .5) / ss) / scale)
    u, v = x * np.cos(r) + y * np.sin(r) + (b[0] + b[2]) / 2, -x * np.sin(r) + y * np.cos(r) + (b[1] + b[3]) / 2
    rgb = np.empty((H * ss, W * ss, 3)); rgb[:] = GROUND
    for s, c in parts:
        q = s.bounds; m = (u >= q[0]) & (u <= q[2]) & (v >= q[1]) & (v <= q[3])
        if m.any(): k = np.zeros(m.shape, bool); k[m] = s.has(u[m], v[m]); rgb[k] = GROUND if c == 'cut' else INK if black or not c else core.hexc(c)
    return Image.fromarray(np.rint(rgb.reshape(H, ss, W, ss, 3).mean((1, 3))).astype(np.uint8))


@command
def sketch(w, o):
    from kit import view
    from PIL import Image
    every = ideas(w); rows = []
    for n, parts in every.items():
        b = bounds(parts); L, h = b[2] - b[0], b[3] - b[1]; W = 700 if len(every) > 1 else 1000; k = min((W - 30) / L, 420 / h); H = int(h * k) + 46
        row = Image.new('RGB', (W + 420, max(H, 210)), GROUND); row.paste(drawn(parts, (W, H), k), (0, 20 if H < 190 else 0)); row.paste(drawn(parts, (410, 120), min(400 / L, 110 / h), black=True), (W + 5, 0))
        slot = drawn(parts, (32, 32), 31 / ((L + h) * .7071), 45, ss=4); row.paste(slot, (W + 20, 140)); row.paste(slot.resize((84, 84), Image.NEAREST), (W + 90, 122)); view.ImageDraw.Draw(row).text((8, 4), n, fill=(150, 50, 20)); rows.append(row)
        lo, hi = length(w); lo * .95 <= L <= hi * 1.05 or print(f'"{n}" is {L:.0f} long; it is built {lo} to {hi} units long, so scale it by {(lo + hi) / 2 / L:.2f}')
    return {'pictures': [png(view.stack(rows, bg=(190, 188, 180)))], 'ideas': list(every)}


def length(w):
    from kit.check import LENGTH
    m = re.search(r"kind\s*=\s*['\"](\w+)", w.text('weapon.py')); return LENGTH.get(m[1] if m else '', (40, 220))


# ---- looking

@command
def look(w, o):
    core = w.load(); from kit import motion, view; ims = []; clay = 'clay' in o; zoom = [float(x) for x in o.get('zoom', [])]
    names = ','.join(o.get('views', [])).split(',') if o.get('views') else ['front', 'angle'] if zoom else ['front', 'angle', 'side']
    k = dict(clay=clay, fx=not clay and 'nofx' not in o, tick=float((o.get('tick') or [0])[0]), anim='misc.idle' if 'misc.idle' in motion.ANIMS and not clay else None)
    if 'zoom' in o and (len(zoom) != 2 or zoom[0] >= zoom[1]): raise Stop('--zoom takes two places on the weapon, like --zoom 20 50.')
    for v in names:
        if v not in view.VIEWS: raise Stop(f'views are {", ".join(view.VIEWS)}.')
        V = view.VIEWS[v]
        if zoom:
            u0, u1 = zoom; q = [b.c[1] + s * b.size[1] / 2 for b in core.BOXES if u0 < b.c[0] < u1 and not core.BONES[b.bone].get('fx') for s in (-1, 1)] or [0]; mid = (min(q) + max(q)) / 2; h = min(max((u1 - u0) * .16, (max(q) - min(q)) * .54), (u1 - u0) * .8)
            W = int(min(1100, (1.2e6 / len(names) / (2 * h / (u1 - u0))) ** .5)); z = (-u1, mid - h, -u0, mid + h) if v == 'back' else (u0 * .87 - 1, mid - h, u1 * .87 + 1, mid + h) if v == 'angle' else (u0, mid - h, u1, mid + h); im = view.shot(size=(W, int(W * 2 * h / (u1 - u0))), view=z, **V, **k)
        else: b = view.shot(size=(900, 40), ss=1, **V, **k).info['view']; im = view.shot(size=(900, int(min(430, max(90, 900 * (b[3] - b[1]) / (b[2] - b[0]))))), **V, **k)
        ims.append(view.tag(im, v))
    from kit.check import heavy
    n = len(core.BOXES); print(f'{n} cubes, {len(core.BONES)} bones' + (', most of them in ' + ', '.join(f'{a} ({k})' for a, k in heavy()) if n > 600 else '')); return {'pictures': [png(view.stack(ims))]}


@command
def check(w, o):
    core = w.load(); from kit import check as c; notes = c.model_notes() + c.paint_notes()
    if w.fresh(): notes += c.motion_notes(w.item()[1])
    print(f'{len(core.BOXES)} cubes, {len(core.BONES)} bones'); print('\n'.join('- ' + x for x in notes) if notes else 'nothing found. Now use your eyes')


@command
def hand(w, o):
    gv, it = w.item(); from kit import view; from PIL import Image
    icon = gv.shot(it, 'gui', size=(16, 16), sharp=8).resize((96, 96), Image.NEAREST)
    AT = (.55, .05, -4.4) if max(length(w)) > 150 else gv.OUTSIDE
    rows = [view.stack([gv.on_slot(icon).convert('RGB'), gv.on_slot(gv.shot(it, 'gui', size=(190, 190))).convert('RGB'), gv.shot(it, 'first', size=(390, 220)).convert('RGB'), gv.shot(it, 'third', size=(260, 220), at=AT).convert('RGB')], True)]
    if 'swing' in it.data['animations']:
        for where, size in (('first', (176, 110)), ('third', (176, 150))): rows.append(view.stack([view.tag(gv.shot(it, where, t / 20, t / 20, size, 2, AT if where == 'third' else gv.OUTSIDE).convert('RGB'), f'tick {t}') for t in (1, 2, 3, 4, 6, 9)], True))
    from kit import check as c; notes = c.motion_notes(it); notes and print('\n'.join('- ' + x for x in notes)); return {'pictures': [png(view.stack(rows))]}


# ---- attacks

def play(w, until, moments, size, slow=1):
    """the chain as the game plays it: own eyes left, outside right. -> (second, clip, picture)"""
    import preview_inspect as P, preview_stance as S
    from PIL import Image
    C = w.run('attacks.py'); t, clicks = .3, []
    for c in C['CUTS']: clicks.append(round(t, 2)); t += .37 * C['TEMPO'] * c.get('tempo', 1.)
    weapon = P.Weapon(str(w.folder())); game = S.Play(weapon); look = S.Look(weapon, size, False, False, False, 2, False); ts = sorted(moments(clicks, C['TEMPO']) if callable(moments) else moments); out, now, i, left = [], 0., 0, list(clicks)
    while i < len(ts):                          # the game looks at itself about 60 times a second
        hit = bool(left) and left[0] <= now + 1e-6
        if hit: left.pop(0)
        game.update(now, hit, False)
        for v in game.views: v.show(game, now, 0.)
        while i < len(ts) and ts[i] <= now + 1 / 120:
            eyes, body = game.views; a, b = look.film(eyes, False, ts[i]), look.film(body, True, ts[i], SIDE, False, 66. if max(length(w)) > 150 else 50.); m = Image.new('RGB', (a.width * 2, a.height)); m.paste(a, (0, 0)); m.paste(b, (a.width, 0)); out.append((ts[i], game.name, m)); i += 1
        now += 1 / 60
    return out


@command
def attacks(w, o):
    import chain, preview_inspect as P
    w.load()
    if not w.text('attacks.py'): (w.home / 'attacks.py').write_text(chain.starter(), encoding='utf-8'); print(w.text('attacks.py'))
    (w.out / 'built').unlink(missing_ok=True); w.item(); cuts = w.run('attacks.py')['CUTS']
    shots = play(w, 0, lambda clicks, k: [round(c + x * k * q.get('tempo', 1.), 2) for c, q in zip(clicks, cuts) for x in (.04, .10, .16, .26)], 300)
    print('Each cut at four moments, own eyes left, outside right.'); return {'pictures': [png(P.sheet([P.label(m, f'{t:.2f} {n}') for t, n, m in shots], 4))]}


# ---- for the person

@command
def film(w, o):
    """one moving picture, as frames; what there is to film"""
    gv, it = w.item(); w.load(); from kit import motion, view; part = (o[''] or ['idle'])[0]
    def frames(ims, ms): a = [np.asarray(i.convert('RGB')) for i in ims]; return {'frames': np.ascontiguousarray(np.stack(a)).tobytes(), 'size': [a[0].shape[1], a[0].shape[0]], 'ms': ms}
    if part == 'angles':
        ims = []
        for v in ('front', 'angle', 'side', 'back'): V = view.VIEWS[v]; c = view.shot(size=(1400, 40), ss=1, anim='misc.idle' if 'misc.idle' in motion.ANIMS else None, **V).info['view']; ims.append(view.shot(size=(1400, int(min(600, max(110, 1400 * (c[3] - c[1]) / (c[2] - c[0]))))), anim='misc.idle' if 'misc.idle' in motion.ANIMS else None, **V))
        return {'pictures': [png(view.stack(ims))]}
    if part == 'swing': return frames([view.stack([x, y], True) for x, y in zip(gv.film(it, 'first', (480, 270), 20), gv.film(it, 'third', (360, 270), 20))], 50)
    if part == 'attacks':
        if not w.text('attacks.py'): raise Stop('There are no attacks yet.')
        C = w.run('attacks.py'); end = .3 + sum(.37 * C['TEMPO'] * c.get('tempo', 1.) for c in C['CUTS']) + 1.2; return frames([m for _, _, m in play(w, end, np.arange(0, end, .05), 480)], 50)
    T = motion.ANIMS['misc.idle'][0] if 'misc.idle' in motion.ANIMS else 3; anim = 'misc.idle' if 'misc.idle' in motion.ANIMS else None; b = view.shot(size=(900, 40), ss=1, anim=anim).info['view']
    if part == 'idle': H = int(min(460, 900 * (b[3] - b[1]) / (b[2] - b[0]))) + 20; return frames([view.shot(size=(900, H), anim=anim, second=i * .1, view=b) for i in range(int(T * 10))], 100)
    if part == 'turn': return frames([view.shot(yaw=i * 10, pitch=12, size=(640, 340), anim=anim, second=i * .1 % T, view=b) for i in range(36)], 100)
    raise Stop('film idle, turn, swing, attacks or angles.')
