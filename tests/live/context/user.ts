import type { Rig } from '../harness/rig.ts';

/** Real mouse and keyboard, the way the user's hand reaches Blockbench. */
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function hand(rig: Rig) {
	const { bb } = rig;
	const at = (selector: string) =>
		bb.eval((query: string) => {
			const node = document.querySelector(query);
			if (!node) throw new Error(`Nothing matches ${query}`);
			const box = node.getBoundingClientRect();
			return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		}, selector) as Promise<{ x: number; y: number }>;
	const click = async (x: number, y: number) => {
		await bb.mouse('mouseMoved', x, y);
		await bb.mouse('mousePressed', x, y);
		await bb.mouse('mouseReleased', x, y);
	};
	return {
		at,
		click,
		async clickOn(selector: string) {
			const { x, y } = await at(selector);
			await click(x, y);
		},
		/** Presses, moves in small steps, runs `during`, releases. */
		async drag(from: { x: number; y: number }, dx: number, dy: number, during?: () => Promise<void>) {
			await bb.mouse('mouseMoved', from.x, from.y);
			await bb.mouse('mousePressed', from.x, from.y);
			for (let i = 1; i <= 6; i++) await bb.mouse('mouseMoved', from.x + (dx * i) / 6, from.y + (dy * i) / 6);
			try {
				await during?.();
			} finally {
				await bb.mouse('mouseReleased', from.x + dx, from.y + dy);
			}
		},
		async key(key: string, code: string, keyCode: number, modifiers = 0) {
			const event = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
			await bb.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event });
			await bb.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
		},
		/** An unremarkable key, for "the user has just used the keyboard". */
		async tap() {
			await this.key('Shift', 'ShiftLeft', 16);
		},
	};
}

/** A PNG of one colour with a contrasting corner pixel. */
export async function png(rig: Rig, width: number, height: number, colour: string): Promise<Buffer> {
	const url = await rig.bb.eval((w: number, h: number, c: string) => {
		const canvas = document.createElement('canvas');
		canvas.width = w;
		canvas.height = h;
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = c;
		ctx.fillRect(0, 0, w, h);
		ctx.fillStyle = '#101820';
		ctx.fillRect(0, 0, 1, 1);
		return canvas.toDataURL('image/png');
	}, width, height, colour);
	return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}
