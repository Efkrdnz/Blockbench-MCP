/** A small weapon of our own for the tests: a lamplighter's pole with a hook. */
export const SKETCH = `from kit import *
HOOK = poly(join(curve([(100, -3), (122, -9), (138, -24)]), curve([(138, -24), (130, 2), (100, 5)])))
IDEAS = {'lamplighter': [(rect(2, -2, 104, 2), '#5a3d2b'), (HOOK, '#8d9aa3'), (disc((112, -20), 7), '#ffc24a')]}
`;
export const WEAPON = `from kit import *
weapon('lamplighter', kind='axe', grip=(30, 0))
# ---- colours, dark to light
ramp('S', '#10141c', '#1f2733', '#36424f', '#566570', '#7d8c93', '#a9b6b6', '#d9e2da', '#fbfff2')
ramp('W', '#1c100c', '#33201a', '#4d3225', '#6b4831', '#8b6240', '#ab8055')
ramp('G', '#3a2410', '#6b4518', '#b8863b', '#e3bd62', '#fff0b4')
ramp('F', '#7a2c08', '#c9560c', '#ff9a2a', '#ffd26a', '#fff6cf', glow=True)
# ---- shapes
turned('shaft', [(2, 2.4), (20, 2), (60, 1.9), (104, 2.2)], wood('W'))
turned('cap', [(0, 2), (2, 3.2), (4, 2.6)], metal('G'))
blade('hook', [(100, -3), (122, -9), (140, -24)], [(100, 5), (128, 3), (140, -24)], steel('S', 4.8), steel('S', 2.8), rim='S')
with on('lamp', pivot=(112, -7, 0)):
    bar('ring', (112, -6, 0), (112, -12, 0), 1, 1, metal('G'))
    ball('glass', (112, -18, 0), 5, glowing('F'))
# ---- motion
i = idle(6)
i.sway('lamp', 6)
s = swing()
s.follow('lamp')
`;
