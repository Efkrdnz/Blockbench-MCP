# 4. Own hold and a chain of cuts

`attacks` makes attacks.py with the usual chain for its kind; read it with `file: "attacks.py"`. The picture shows each cut at four moments, own eyes left, outside right; the body moves with it. The path is often good as it is. What makes it THIS weapon's attack is what its parts do: **everything you gave them in `swing()` happens again in every cut, timed to its blow**: the jaw snaps, the flames break out, the shards fly ahead and come back. Give it one such thing if it has none yet. `parts=False` in a cut leaves it out.

For the path change one number at a time:
- `plane=(a, b)`: the cut's plane, x right, y up, z towards you. The blade starts pointing along the first and sweeps towards the second. `start`: where on it (degrees), `sweep`: how far. The edge leads by itself as long as the hand moves along with it.
- `eye=(from, to, bulge)`, `body=(..)`: place of the fist for both views, in pixels; bulge: how far the path bows out.
- `body_sweep=.85`: shorter outside only, when a long blade reaches the ground. `over=(x, y, z)`: how the hand bows on its way to the next cut.
- `TEMPO` for all, `tempo=` for one cut: larger is slower. Dagger .8, sword .95, great sword 1.15.
- one more cut: copy a line of CUTS; its first place near the last one of the cut before.
- `move`: what the body does: diagonal, level, over, rising, round, thrust.

Right when the blade stays in the picture through most of each cut, the edge is ahead, the last place of one cut is near the first of the next, and nothing goes into the ground. The answer says in words where not. No slash pictures in these cuts. This is the left click; special attacks on other keys are not part of it, so do not promise them.
