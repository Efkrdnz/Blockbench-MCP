/** Energy, fire and light as drawings that move. Belongs to bb_effect. */
export const EFFECTS = [
	'An effect is a drawing that moves: lightning, aura, fire, sparks, smoke, a slash. Never cubes, never painted onto the body, no soft gradients, no half transparent haze. bb_effect draws it, places it and sets up what the game needs.',
	'When: the body is finished and painted, and something about it is said by energy: a cursed blade, a core of a golem, a torch. One effect per model is a statement, two is the most (fire with its sparks). Not on everything that is magic.',
	'Colours: three. A dark saturated edge, the colour people name, and a core that is nearly white with a hint of it. The edge separates it from bright surroundings, the core makes it look hot. Take the middle one from an accent of the model and shift the edge towards blue or red, not towards black.',
	'Which kind:\n'
	+ '- electric: jumps. Every picture is another bolt: a thick strike, thinner, broken up, a gap. 2 ticks per frame. A bolt that keeps its shape and slides looks like a worm.\n'
	+ '- aura: flows one way for ever, tongues of different length with 2 or 3 long ones. flow [0,1,0] rises, along the blade it looks like speed. Slow, 3 ticks.\n'
	+ '- flame: wide foot, bright inside, tips tear off. In a bowl or on a wick with at and size, a cross of two planes. On a broad top (a burning club, a brazier) planes: 4 stand in a square, so that the fire has an inside from every side; set at on the height of the rim, not on the floor of a hollow, where the walls hide it, and make it as wide as the opening.\n'
	+ '- sparks: few, 1 or 2 px, for embers and metal. smoke: matte, does not glow. Both leave the model, so a particle does it better.\n'
	+ '- slash: happens once, on a swing. Always a particle.',
	'Around: name the parts that carry it, without grip, feet and face. The mask or eyes of a creature stay free. On a blade the bolts run from guard to tip; courses are for a picture you follow or for two poles with a gap between them.',
	'Strength: people have to recognise the model in a still picture. calm for armour and jewels, normal for a weapon, wild for a boss or a moment. reach about half the width of the blade.',
	'Seen from the edge, a plane is a line. That is why a blade gets a plane across it. Bodies with depth need planes in two directions, which is the default: do not save planes below 4. The same counts for fire and smoke you draw yourself with bb_draw: form cross, or several planes turned around the middle.',
	'Pixels: as large as those of the model. density 2 (block and item models) draws finer bolts; good for a weapon close to the camera, wrong on a model with coarse pixels beside plain blocks.',
	'What the game shows:\n'
	+ '- Block and item models, 1.20.1 and 1.21.1: a texture with frames and .mcmeta moves everywhere, also in the hand and in the inventory, without code. All copies move in step. Full light needs Forge or NeoForge (the export writes forge_data or neoforge_data). On Fabric and in resource packs it is as bright as its place: a block can give light itself, an item needs code.\n'
	+ '- GeckoLib 4 (entities, blocks, items, armour): the whole texture becomes a strip with frames, the glow mask too. One line, AutoGlowingGeoLayer in the renderer. Whatever is painted later has to be painted in every frame.\n'
	+ '- Entities of the game itself: their textures never move. The export writes one picture per frame and a layer class; one line in the renderer adds it. It adds light, so dark edge colours are faint and it vanishes against white.\n'
	+ '- Nowhere: light that falls on the surroundings, a bloom around it without a shader pack, a start and an end. To switch an effect on and off: hide its bone in GeckoLib, a second item model with an override (custom model data), a second block state.',
	'A particle is the better answer when it leaves the model, plays once, or has to hit something: a slash, an impact, smoke of a chimney, sparks of a strike, a bolt between two creatures. The game has some already: ParticleTypes.ELECTRIC_SPARK, FLAME, SOUL_FIRE_FLAME, SMOKE, CAMPFIRE_COSY_SMOKE, SWEEP_ATTACK. sprites in bb_effect writes the pictures and the list for your own; registering it takes code.',
	'The best weapons do both: a moving drawing on the model and one or two particles per second around it.',
].join('\n');
