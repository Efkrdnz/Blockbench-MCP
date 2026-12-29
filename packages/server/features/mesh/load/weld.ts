/** Gives equal keys of four integers equal numbers, counting up from 0 in order of appearance. */
export class Welder {
	count = 0;
	private keys = new Int32Array(4 << 12);
	private table = new Int32Array(1 << 13).fill(-1);
	private readonly seed = (Math.random() * 2 ** 32) | 0;

	/** A new key gets the number `count` had before the call. */
	find(a: number, b: number, c: number, d: number): number {
		if (this.count * 4 === this.keys.length) this.grow();
		let slot = this.hash(a, b, c, d);
		for (; ; slot = (slot + 1) & (this.table.length - 1)) {
			const id = this.table[slot];
			if (id < 0) break;
			const at = id * 4;
			if (this.keys[at] === a && this.keys[at + 1] === b && this.keys[at + 2] === c && this.keys[at + 3] === d) return id;
		}
		this.table[slot] = this.count;
		const at = this.count * 4;
		this.keys[at] = a;
		this.keys[at + 1] = b;
		this.keys[at + 2] = c;
		this.keys[at + 3] = d;
		return this.count++;
	}
	private hash(a: number, b: number, c: number, d: number) {
		let h = this.seed;
		h = Math.imul(h ^ a, 0x9e3779b1);
		h = Math.imul(h ^ (h >>> 15) ^ b, 0x85ebca6b);
		h = Math.imul(h ^ (h >>> 13) ^ c, 0xc2b2ae35);
		h = Math.imul(h ^ (h >>> 16) ^ d, 0x27d4eb2f);
		return (h ^ (h >>> 15)) & (this.table.length - 1);
	}
	private grow() {
		const keys = new Int32Array(this.keys.length * 2);
		keys.set(this.keys);
		this.keys = keys;
		this.table = new Int32Array(this.table.length * 2).fill(-1);
		const mask = this.table.length - 1;
		for (let id = 0; id < this.count; id++) {
			let slot = this.hash(keys[id * 4], keys[id * 4 + 1], keys[id * 4 + 2], keys[id * 4 + 3]);
			while (this.table[slot] >= 0) slot = (slot + 1) & mask;
			this.table[slot] = id;
		}
	}
}

const float = new Float32Array(1);
const bits = new Int32Array(float.buffer);
/** The 32 bits of a float as an integer key. Both zeros are the same. */
export function bitsOf(value: number): number {
	float[0] = value + 0;
	return float[0] === 0 ? 0 : bits[0];
}
