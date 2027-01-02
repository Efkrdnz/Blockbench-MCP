# 3. Idle, swing, effects

Write at the end of `weapon.py`. Turns in degrees; axis 'w' (the usual one) = in the picture, + is anticlockwise there; 'u' = roll.
```python
i = idle(6)                                   # the whole weapon breathes: 1 to 2 degrees, calm
i.sway('charm', 6)                            # a loose part, a little late
i.chain(ROPE, 5)                              # ROPE = ribbon(...) or links(...): each part later than the one before
i.event('jaw', 3.4, deg=-8)                   # ONE small thing that happens once per loop
i.pulse('heart', .06); i.spin('ring', 1, 'u'); i.twinkle('spark')
s = swing()                                   # right for its kind. Own: swing(seconds=.8, turn=64, back=20) = the sword
s.follow('charm'); s.follow(ROPE); s.flash('heart')
h = s.hit                                     # the second in which the blow lands. Show what it sets free, a part that is hidden at rest:
i.scale('flare', [(0,.001),(6,.001)]); s.scale('flare', [(0,.001),(h-.08,.001),(h,1),(h+.25,.6),(h+.4,.001)])
```
`flash` swells the part by a quarter: only for one that stands free.

Own keys: `i.turn('jaw', [(0,0),(2,5),(6,0)])`, `.move(b, [(t,(u,v,w))])`, `.scale(b, [(t,1.1)])`. First and last key equal in a loop.

Rules: the weapon stays calm, the small parts live. Loose parts always late and with different lengths of swing. Nothing turns like a machine unless it is one. Every hanging part needs `sway`/`chain` and `follow`. In the swing no extra slash picture.

## Effects (own bones, thin sheets)
- `fire(name, line, height, r)`: r = 6 colours dark red .. white, glow. The line runs towards the tip, flames rise to its left (up); `side=-1` down. Flames 7 to 12 high, roots hidden in the piece; light the metal beneath with `tint`.
- `bolt(name, a, b, r)`: lightning between two parts that carry it, with pauses.
- `mist(name, line, reach, r)`: falls from a line that runs towards the tip, `side=1` rises.
- `rays(name, at, r, n=5, length=14, direction=90)`, `star(name, at, size, r)`, `motes(name, places, r, kind='ember'|'shard'|'petal'|'leaf')`, `drip(name, at, r)`.

One effect is enough, two at most, and each has a cause on the weapon: a drip falls from a wound, a bolt jumps between two horns. The weapon must look finished with `look --nofx`. Glow on a tenth of the surface; more only where the light IS the idea.

## In the hand
`hand` builds it for the game and shows: the 16 pixel slot, the inventory, your own eyes, from outside, then the swing tick by tick. Right when you know it in the slot, the edge looks forward and down in the hand, the blade does not hide the middle of the screen, and in ticks 2 to 4 it cuts with the edge ahead. Muddy in the slot: more difference in brightness between the large part and the haft. Too large or small: `weapon(..., size=.9)`. Fist beside the grip: `grip=(u, v)`.
