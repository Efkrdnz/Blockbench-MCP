# 1. Idea

Good ones are one clear thing or event that IS the weapon, known at once by its black outline. Not a normal sword with things stuck on.
- weak: "ice sword with crystals on the guard", "fire sword with a flame texture"
- strong: an anchor whose torn chain is still wet; a beehive that somebody put on a pole, honey runs down the haft; a whale's rib that became a bow for cutting

Answer in your head, one line each:
1. **What is it?** A noun and a verb. What would a player call it after one look? Show it from its best known side, large, at the end that does the work.
2. **Where is the eye?** One strong place near guard or head, with the biggest contrast and the only strong glow, in one rare bright colour large enough for the slot. The rest stays calm.
3. **Does the whole piece tell it?** Shaft, grip and pommel belong to the same story. A rich head on a bare stick loses, and so does a heap of good ideas in each other's way.
4. **What is uneven?** One horn broken, the vine on one side, the guard longer towards the edge. The same part left and right, or even steps, looks made by a machine.
5. **What hangs or moves** by itself: a chain, a ribbon, a drop, a loose shard, an eye?
6. **Three groups of colour**, a dark one, a middle one, a light one. Parts that touch differ in brightness, not only in hue: brown beside brown disappears at game size.

Theme words are bigger than their usual picture: dark magic is not night, ice is not only blue.

## Outlines
Write sketch.py with three ideas that differ in their SHAPE. Each is a list of (shape, '#rrggbb'), later ones on top, 8 to 25 of them; the colour 'cut' makes a hole. Give outlines names of their own: weapon.py can say `from sketch import HULL` and build from the same points.
```python
HULL = poly(join(curve([(34, -4), (70, -12), (118, 3)]), curve([(118, 3), (76, 2), (34, 5)])))
IDEAS = {'drowned hull': [(HULL, '#5a4338'), (stroke(curve([(36, -4), (70, -12), (117, 3)]), 3), '#a9d6c8'), ..], 'two': [..], 'three': [..]}
```
Shapes: `poly(pts)`, `disc(c, r)`, `rect(u0, v0, u1, v1)`, `stroke(line, width)` (width may be `lambda t:`), joined `|`, cut `-`, common `&`, `.grow(d)`. Lines: `curve(pts)` smooth, `arc(u, v, r, a0, a1)`, `join(a, b)`, `mirror(half)`.

You see each in colour, black, and in the slot. Which one is known in the 32 pixel corner? Which would a player remember? Then only the best in IDEAS, drawn again: clearer first, then richer. After that comes the model.

Good outlines have one big curve, one clear gap of air, thick against thin, and a blade or head wide enough to paint on (sword 9 to 14 units, great sword 16 to 26). Leave about 8 units of plain grip for the fist. Bad signs: everything the same width, a cross with a stick, many small spikes, a round plate as a guard.

The user gave a picture: look at it and take its outline first, points in tenths of its length, where it bends, its gaps. One idea is enough then, as close as you can. Then its three or four main colours, then what is special. Leave out what would be under 1 unit, and paint the light yourself.
