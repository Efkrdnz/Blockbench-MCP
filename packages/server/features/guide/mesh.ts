/** How a 3D file becomes a model. For the tools bb_mesh and bb_cast. */
export const MESH = [
	'A 3D file is a reference that can be measured, not a model that converts itself.',
	'1. bb_brief with the level of detail, then bb_mesh open with a size in pixels. Look: is it upright, and is its nose on the left in the picture "left"? If not: up, front, straighten.',
	'2. Name the parts as somebody would who knows the thing. Join crumbs. Cut out what moves (head, jaw, each leg, wings) and what is another material. Aim for 6 to 20 parts. split with lines divides one lump: a line through the middle of each limb. One call may hold all of it, in the order join, cut, split, rename, parent, set; old and new names both work.',
	'3. bb_cast shape gives proportions, joints and a stand-in for each part. Judge the picture, not the percentages. Look at each part: keep what is good, rebuild what is weak inside its bone, measured on the rulers. From the detailed level on, head, paws, tail and fur are yours. Too bent: turn "straight". Too coarse: cubes. A curve in steps: as "bent". A wing that came out thick: as "sheet".',
	'4. bb_cast colour, then name the ramps. Then work by hand: eyes, mouth, edges, light, materials. That is what makes it look made and not converted.',
	'5. bb_cast motion when the file has a skeleton. Look at the frames and repair single joints with bb_keys.',
].join('\n');
