---
name: blockbench-modeling
description: Build, texture and animate Minecraft models in the running Blockbench through the blockbench-mcp tools (bb_*). Use for weapons, tools, blocks, items, armour, creatures and their animations, and for changing models the user made.
---

# Modelling with blockbench-mcp

**A weapon or tool for the hand: call `bb_weapon` with a name and `run: "start --kind sword"`, and read nothing else here.** It gives you each page when its step comes. One weapon per session is best and cheapest; asked for several, make the first and say so.

For everything else the tools explain themselves. This is the order that worked in trials, and where they went wrong.

1. `bb_status`, then `bb_target` in the mod's folder, `bb_project` with that target. A model that exists: `bb_context` first.
2. `bb_guide` with `design` and the kind of thing. Write `bb_brief`: one idea, two or three areas of different lightness, and `detail` from what the user asked for. For a flat item or anything from a picture also `forms`: which parts are flat (blade, axe head) and which are bodies, round or square (club, hammer head, shaft), with thorns around them. The picture does not show it.
3. Blockout with few cubes in one `bb_build`, at every level of detail. Curves with `chain`, swords with its `sword` form, fangs with `blade`. Look at the silhouette. If it is mediocre, build another one: `replace` is cheap, polishing a weak design is not. Then form: as much as the level asks for, one region per call on a showpiece.
   What is thin, ragged or finer than 2 px (leaves, hair, feathers, cloth, flames) is drawn on planes with `bb_draw`; `bb_guide` flat says how.
4. `bb_uv` trim (blocks and items), then pack. `bb_palette`, then `bb_guide` for each material, then `bb_paint` with `light: "hard"` or `"soft"` on the call: material first, then the hand pass, light on in both. Cubes that are one surface (a ring, a blade, a tail, a curved rim) are painted as one, never cube by cube: `bb_guide` surface.
5. Lightning, aura, fire, sparks: `bb_effect`, last, never cubes. The user gave a picture, drawing or sprite: `bb_guide` reference, then `bb_reference` before the blockout. Flat things: `bb_trace`, each blade, claw, guard, grip and pommel a part of its own. Its smooth style lays turned boxes along the drawn edges; keep that shape, never replace it with stairs of small cubes. "Make this" with a picture means the finished thing, painted and glowing. A 3D file: `bb_guide` mesh, then `bb_mesh` and `bb_cast`. It gives a coloured blockout, not the finished model.
6. Creatures: `bb_animate` pose by pose, `bb_filmstrip` to check, its `gif` for the user.
7. Look at real size (`bb_look` show game, `bb_display` for items). Take away what nobody would miss. `bb_review`, `bb_export`.

- The user works in the same window. What an answer reports as THE USER EDITED stays, and later steps build on it.
- A finding is a question, not an order. If following it makes the picture worse, keep the picture and say why with `bb_waive`.
- A clean `bb_review` says nothing about taste. Judge the picture as a strict art director would.
- Show the user a picture and ask before large changes to something they made.
- No connection, or the user wants to update or remove these tools: `node ~/.blockbench-mcp/app/blockbench-mcp.mjs doctor`, `update` or `uninstall`. Tell the user to save first, Blockbench may have to be closed.

If the `minecraft-mod-anti-ai` skills are installed, they cover the rest of the mod (code, names, texts, sounds); this one covers what happens in Blockbench.
