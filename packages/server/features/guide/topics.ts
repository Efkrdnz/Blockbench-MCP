/** Advice without a picture. Written after watching AIs build with these tools: what they add by reflex, and what was missing. */
export const TOPICS: Record<string, string> = {
	design: [
		'One idea carries the model. Say it in one sentence; everything that does not serve it goes.',
		'Before you add a detail, name who put it there or what wore it. No answer, no detail.',
		'Reflexes that make a model look generated, whatever the subject: moss on one corner, one odd or broken board, a gold coin as a dot of colour, glowing eyes, bandages, a chain, spikes, runes. Each is fine once, when it is the idea. Two of them on one model are decoration.',
		'Asymmetry comes from use: worn where a hand lies, burnt on the side of the fire, a horn broken in a fight. A symmetrical chest or lamp is right as it is.',
		'Contrast is a budget. Spend it at the focal point and between parts that must read apart; inside one material neighbouring shades differ by one step.',
		'When it is finished, take something away: hide the weakest extra part and look. If nothing is missing, delete it. Do this once more.',
	].join('\n'),
	block: [
		'It stands in a grid beside vanilla blocks: whole outer sizes (a footprint of 14 or 16), few and thick parts, 2 px at least for posts, rails and lids.',
		'Read the front at 16 blocks: two or three large areas of clearly different lightness, such as dark frame, light panel, dark opening.',
		'Give openings real depth of 1 to 3 px and keep their inside dark. Rails and lids stand 1 px proud, so that they throw an edge.',
		'Do not hang thin things on the front to make it interesting. One emblem, one opening or one tool is enough.',
		'Switch covered faces off with bb_uv trim before you pack. bb_export adds cullface, and takes a particle texture and facing for a block with a front.',
	].join('\n'),
	item: [
		'The icon decides: at 16 to 32 px in the inventory one simple outline must say what it is. Draw the outline first, as a silhouette with at most one break.',
		'Exaggerate: head or blade 2 to 4 px thick, grip 2 px, guard clearly wider than the grip. Real proportions look like a needle in the hand.',
		'Three zones with different lightness: grip, joint, business end. Detail sits at the joint, the blade stays calm.',
		'Anything curved comes from chain in bb_build. Blades, fangs, claws and big horns: its blade form, both outlines run on without steps. Tails, tusks and branches: 3 or 4 segments that get thinner. The tip is at least 2 px long.',
		'The fist covers 3 to 4 px of the grip: nothing important there. Check bb_display in first person early, before painting.',
	].join('\n'),
	creature: [
		'Weight first: one dominant mass (chest, belly or head), everything else clearly smaller. Boxes of the same size next to each other look like a robot.',
		'A head is 8 px or larger and leads the silhouette. Legs are 3 to 5 px thick; an animal of cow size has legs about as long as its body is high, or shorter if it is heavy.',
		'Break the box where the body bends: shoulder hump, hip, neck. One or two cubes turned by 5 to 25 degrees do more than ten small ones.',
		'Fur tufts, ears, fins, leaves: one flat plane with a cut-out outline, two at most crossed. Not a row of little cubes.',
		'Eyes: 1 to 2 px wide, dark, with one light pixel at most, placed low and far apart for prey, close and forward for hunters. The face needs one clear area of contrast and calm around it.',
	].join('\n'),
	motion: [
		'Pose first: pick the 3 to 5 pictures that tell the move and make each readable as a still. Time them afterwards.',
		'Heavy means slow to start and slow to stop, but fast in between. An attack: wind-up 8 to 14 ticks, strike 2 to 4, follow through 2 to 4, recovery 8 to 16.',
		'The hip or chest starts, limbs follow 1 to 2 ticks later, tail and ears 2 to 4. Nothing moves alone, nothing moves at the same moment.',
		'Idle: breath at chest and shoulders (about 1 to 2 degrees or 0.5 px, 40 to 80 ticks), head nearly still, and one rare act that belongs to this creature.',
		'Walk: body lowest just after a foot lands, highest as the legs pass. Four-legged heavy animals: hind left, front left, hind right, front right.',
		'Watch the GIF of bb_filmstrip in mind frame by frame: if a pose could be left out and nobody would notice, leave it out.',
	].join('\n'),
};
