/** The clips this feature is judged by: input for bb_animate. Written the way the tool asks an AI to work. */
const LEGS = ['left_front_leg', 'right_front_leg', 'left_back_leg', 'right_back_leg'];

export const FOX_CLIPS = [
	{
		name: 'misc.idle', length: 80, loop: 'loop',
		waves: [
			{ bone: 'chest', channel: 'rot', axis: 'x', amount: 1.6, shape: 'breath', period: 40 },
			{ bone: 'chest', channel: 'pos', axis: 'y', amount: 0.35, shape: 'breath', period: 40 },
			{ bone: 'left_ear', axis: 'z', amount: 22, shape: 'flick', delay: 52 },
			{ bone: 'tail1', axis: 'y', amount: 9, delay: 4 },
		],
		poses: [
			{ t: 0, bones: { head: { rot: [0, 0, 0] } } },
			{ t: 22, bones: { head: { rot: [0, 0, 0] } } },
			{ t: 29, bones: { head: { rot: [-3, 20, 3], arc: [6, 0, 0] } }, overshoot: 0.08, hold: 22 },
			{ t: 62, bones: { head: { rot: [0, 0, 0], arc: [-4, 0, 0] } }, overshoot: 0.05 },
		],
		plant: LEGS,
		drag: [{ bones: ['tail2', 'tail3'], lag: 3.5, amount: 1.2 }],
	},
	{
		name: 'move.walk', length: 20, loop: 'loop', walk: {},
		waves: [{ bone: 'chest', axis: 'z', amount: 1.5, delay: 3 }],
		steady: [{ bone: 'head' }],
		drag: [{ bones: ['tail1', 'tail2', 'tail3'] }, { bones: ['left_ear'], lag: 1.5 }, { bones: ['right_ear'], lag: 1.7 }],
	},
	{
		name: 'attack.bite', length: 22, loop: 'once',
		poses: [
			{ t: 7, role: 'windup', hold: 2, bones: { body: { rot: [-3, 0, 0], pos: [0, -1.2, 2.2] }, chest: { rot: [-5, 4, 0] }, head: { rot: [10, 10, 0] }, jaw: { rot: [0, 0, 0] } } },
			{ t: 10, ease: 'easeOutQuad', bones: { jaw: { rot: [-34, 0, 0] } } },
			{ t: 12, role: 'strike', hit: true, bones: { body: { rot: [2, 0, 0], pos: [0, -0.6, -3.6] }, chest: { rot: [6, -3, 0] }, head: { rot: [-9, -6, 5] }, jaw: { rot: [3, 0, 0], ease: 'easeInCubic' } }, feet: { left_front_leg: [0, 0, -3.5], right_front_leg: [0, 0, -1.5] } },
			{ t: 15, role: 'follow', hold: 1, bones: { head: { rot: [-16, 8, -9] } } },
			{ t: 22, role: 'recover', rest: true },
		],
		plant: ['left_back_leg', 'right_back_leg'],
		drag: [{ bones: ['tail1', 'tail2', 'tail3'], lag: 2.5, bounce: 0.5 }, { bones: ['left_ear'], lag: 1.3, bounce: 0.5 }, { bones: ['right_ear'], lag: 1.5, bounce: 0.5 }],
	},
];

export const BRUTE_CLIPS = [
	{
		name: 'IDLE', length: 90, loop: 'loop',
		waves: [
			{ bone: 'chest', axis: 'x', amount: 2.2, shape: 'breath' },
			{ bone: 'hips', channel: 'pos', axis: 'y', amount: -0.4, shape: 'breath', delay: 45 },
			{ bone: 'left_arm', axis: 'z', amount: -3, shape: 'breath', delay: 5 },
			{ bone: 'right_arm', axis: 'z', amount: 2.4, shape: 'breath', delay: 8 },
			{ bone: 'left_forearm', axis: 'x', amount: 4, shape: 'breath', delay: 10 },
			{ bone: 'right_forearm', axis: 'x', amount: 3, shape: 'breath', delay: 13 },
		],
		poses: [{ t: 0, bones: { chest: { rot: [-5, 0, 0] }, head: { rot: [5, 0, 0] } } }],
		plant: ['left_leg', 'right_leg'],
		steady: [{ bone: 'head', amount: 0.6 }],
	},
	{
		name: 'WALK', length: 32, loop: 'loop',
		walk: { legs: [{ bone: 'left_leg' }, { bone: 'right_leg' }], stride: 9, lift: 2.5, bob: 0.8, arms: [{ bone: 'left_arm', amount: 22 }, { bone: 'right_arm', amount: 18 }], uneven: 0.08 },
		poses: [{ t: 0, bones: { chest: { rot: [-7, 0, 0] }, left_forearm: { rot: [22, 0, 0] }, right_forearm: { rot: [28, 0, 0] } } }],
		waves: [{ bone: 'chest', axis: 'y', amount: 7, delay: 9 }],
		steady: [{ bone: 'head', amount: 0.75 }],
		drag: [{ bones: ['cloth1', 'cloth2'], lag: 3 }],
	},
	{
		name: 'SMASH', length: 36, loop: 'once',
		poses: [
			{ t: 12, role: 'windup', hold: 4, bones: { hips: { rot: [8, 12, 0], pos: [0, -0.6, 2] }, chest: { rot: [14, 18, 0] }, head: { rot: [-12, -20, 0] }, right_arm: { rot: [165, 0, 12] }, right_forearm: { rot: [25, 0, 0] }, left_arm: { rot: [35, 0, -14] }, left_forearm: { rot: [20, 0, 0] } } },
			{ t: 19, role: 'strike', hit: true, hold: 5, bones: { hips: { rot: [-10, -8, 0], pos: [0, -2.6, -3] }, chest: { rot: [-26, -12, 0] }, head: { rot: [18, 8, 0] }, right_arm: { rot: [48, 0, -6] }, right_forearm: { rot: [4, 0, 0] }, left_arm: { rot: [-30, 0, -20] }, left_forearm: { rot: [30, 0, 0] } }, feet: { right_leg: [0, 0, -5] } },
			{ t: 36, role: 'recover', rest: true },
		],
		plant: ['left_leg'],
		lag: { left_arm: 1 },
		drag: [{ bones: ['cloth1', 'cloth2'], lag: 3 }],
	},
];
