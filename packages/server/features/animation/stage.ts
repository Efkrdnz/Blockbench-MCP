import type { Channel, Ref } from '@bbmcp/contract';
import type { Curve } from './keys.ts';
import { still, type Offset, type Pose, type Rig } from './space.ts';

/** Samples per tick while a clip is being worked out. */
export const SUB = 4;

/**
 * The clip while it is being composed: every bone's offset, four times per tick. Poses, waves, steps, planted feet and
 * dragged parts all write here in turn, so each one sees what the ones before it did.
 */
export class Stage {
	readonly rig: Rig;
	readonly length: number;
	readonly loop: boolean;
	readonly count: number;
	readonly #offsets = new Map<Ref, Offset[]>();
	/** Channels that no longer equal their authored keys and need new ones. */
	readonly mixed = new Set<string>();
	readonly used = new Set<string>();

	constructor(rig: Rig, length: number, loop: boolean) {
		this.rig = rig;
		this.length = length;
		this.loop = loop;
		this.count = length * SUB + 1;
	}
	at(bone: Ref): Offset[] {
		let list = this.#offsets.get(bone);
		if (!list) this.#offsets.set(bone, (list = Array.from({ length: this.count }, still)));
		return list;
	}
	pose(sample: number): Pose {
		return (bone) => this.#offsets.get(bone)?.[sample];
	}
	/** Adds a curve (or multiplies it, for scale). `authored` marks values that already exist as keys. */
	add(bone: Ref, channel: Channel, curve: Curve, authored = false): void {
		const list = this.at(bone);
		for (let s = 0; s < this.count; s++) {
			const value = curve(s / SUB);
			for (let i = 0; i < 3; i++) {
				if (channel === 'scale') list[s].scale[i] *= value[i];
				else list[s][channel][i] += value[i];
			}
		}
		this.touch(bone, channel, authored);
	}
	touch(bone: Ref, channel: Channel, authored = false): void {
		const key = `${bone} ${channel}`;
		if (!authored || this.used.has(key)) this.mixed.add(key);
		this.used.add(key);
	}
	curve(bone: Ref, channel: Channel): Curve {
		const list = this.at(bone);
		return (t) => {
			const x = Math.min(Math.max(t * SUB, 0), this.count - 1);
			const i = Math.min(Math.floor(x), this.count - 2), f = x - i;
			const a = list[i][channel], b = list[i + 1][channel];
			return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
		};
	}
	/** Replaces a channel by what its finished keys play. */
	settle(bone: Ref, channel: Channel, curve: Curve): void {
		this.at(bone).forEach((offset, s) => (offset[channel] = curve(s / SUB)));
	}
	/** The end of a loop is its start. */
	seal(bone: Ref): void {
		if (this.loop) this.at(bone)[this.count - 1] = structuredClone(this.at(bone)[0]);
	}
}
