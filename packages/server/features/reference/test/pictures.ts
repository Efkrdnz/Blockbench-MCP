import type { Source } from '../picture.ts';

/** Pictures drawn for the tests. Nothing here comes from the game or from anybody's artwork. */
export function fromRows(rows: string[], legend: Record<string, string>, by = 1): Source {
	const w = Math.max(...rows.map((row) => row.length)), h = rows.length, data = new Uint8Array(w * by * h * by * 4);
	rows.forEach((row, y) => [...row].forEach((char, x) => {
		if (char === '.' || !legend[char]) return;
		const n = parseInt(legend[char].slice(1), 16);
		for (let j = 0; j < by; j++) for (let i = 0; i < by; i++) data.set([n >> 16, (n >> 8) & 255, n & 255, 255], ((y * by + j) * w * by + x * by + i) * 4);
	}));
	return { w: w * by, h: h * by, data };
}

/** A 32 px axe: steel head, bronze socket with a stone, wrapped shaft. */
export const AXE = [
	'................................',
	'..........aa....................',
	'.........abba.......kk..........',
	'........abccba.....kmnk.........',
	'.......abcddcba...kmnnok........',
	'......abcdeedcbaakmnppnok.......',
	'.....abcdeeedccbkmnpqqpnk.......',
	'.....abcdeedcccbkmnpqrpnk.......',
	'....abcdeedccbbakmnnppnnk.......',
	'....abcdeedccbba.kmnnnnk........',
	'....abcdeedccbbakkmmnnkk........',
	'....abcdeedccbbakkfghikk........',
	'.....abcdeedccbak.fghi..........',
	'.....abcddedcba...fghi..........',
	'......abcddcba....fghi..........',
	'.......abccba.....fghi..........',
	'........abba......fghi..........',
	'.........aa.......fghi..........',
	'..................fghi..........',
	'..................fghi..........',
	'..................fghi..........',
	'..................sttu..........',
	'..................sstu..........',
	'..................sttu..........',
	'..................sstu..........',
	'..................sttu..........',
	'..................sstu..........',
	'..................fghi..........',
	'..................fghi..........',
	'.................kkmnkk.........',
	'.................kmnnok.........',
	'..................kkkk..........',
];
export const AXE_COLORS: Record<string, string> = {
	a: '#2b3440', b: '#46566a', c: '#6b8096', d: '#9db1c0', e: '#dbe7ea',
	f: '#3f2a22', g: '#5e3f2c', h: '#7d5738', i: '#9a7147',
	k: '#4a2c1c', m: '#7f4a22', n: '#b3722f', o: '#dfa24a', p: '#17504e', q: '#2f9c86', r: '#a8f0c8',
	s: '#5a1e24', t: '#8c3230', u: '#b55242',
};

/** A drawing on white with a dark outline and a soft shine around it: a curved horn on a block, leaning to one side. */
export function lantern(w = 420, h = 420): Source {
	const data = new Uint8Array(w * h * 4);
	const put = (x: number, y: number, c: number[]) => data.set([...c.map((v) => Math.max(0, Math.min(255, Math.round(v)))), 255], (y * w + x) * 4);
	/** Distance to a line that leans, positive outside. */
	const blade = (x: number, y: number) => {
		const t = (x - 90 + (330 - y)) / 480, off = Math.abs(x - 90 - (330 - y)) / Math.SQRT2;
		return t < 0 || t > 1 ? 60 : off - 34 * (1 - t * 0.8);
	};
	const grip = (x: number, y: number) => {
		const u = (x - 90) * Math.SQRT1_2 - (330 - y) * Math.SQRT1_2, v = -(x - 90) * Math.SQRT1_2 - (330 - y) * Math.SQRT1_2;
		return Math.max(Math.abs(u) - 14, Math.abs(v - 40) - 44);
	};
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const [a, b] = [blade(x, y), grip(x, y)], d = Math.min(a, b);
		if (d < -4) {
			const wave = 18 * Math.sin((x + y) / 17);
			put(x, y, a < b ? [40 + wave - a * 2, 130 + wave - a * 3, 170 - a * 2] : [120 + wave, 74 + wave / 2, 40]);
		} else if (d < 0) put(x, y, [18, 14, 26]);
		else {
			const shine = Math.max(0, 1 - d / 22) * 0.45;
			put(x, y, [255 - 150 * shine, 255 - 40 * shine, 255 - 20 * shine]);
		}
	}
	return { w, h, data };
}
