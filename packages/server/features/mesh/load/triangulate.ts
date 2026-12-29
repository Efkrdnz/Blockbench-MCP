/**
 * Cuts polygons into triangles, concave ones by clipping ears. Reuse one for a whole file: the work it may spend on
 * huge, tangled polygons is limited, so that a damaged file cannot hang the server.
 */
export class Triangulator {
	/** x, y, z of the corners: fill the first n * 3 numbers, then call `cut(n)`. */
	corners = new Float64Array(3 * 64);
	/** Corner numbers, three per triangle. */
	out = new Uint32Array(3 * 64);
	/** Polygons that were too tangled or too big to cut properly. */
	tangled = 0;
	private budget = 3e8;
	private flat = new Float64Array(2 * 64);
	private before = new Int32Array(64);
	private after = new Int32Array(64);

	room(corners: number) {
		if (corners * 3 <= this.corners.length) return;
		const size = corners * 2, old = this.corners;
		this.corners = new Float64Array(size * 3);
		this.corners.set(old);
		this.out = new Uint32Array(size * 3);
		this.flat = new Float64Array(size * 2);
		this.before = new Int32Array(size);
		this.after = new Int32Array(size);
	}

	/** Returns how many triangles are in `out`. */
	cut(n: number): number {
		if (n < 3) return 0;
		if (n === 3) return this.fan(3);
		const p = this.corners, flat = this.flat;
		// Newell's normal also works for bent polygons and for corners in a line.
		let nx = 0, ny = 0, nz = 0;
		for (let i = 0, j = n - 1; i < n; j = i++) {
			nx += (p[j * 3 + 1] - p[i * 3 + 1]) * (p[j * 3 + 2] + p[i * 3 + 2]);
			ny += (p[j * 3 + 2] - p[i * 3 + 2]) * (p[j * 3] + p[i * 3]);
			nz += (p[j * 3] - p[i * 3]) * (p[j * 3 + 1] + p[i * 3 + 1]);
		}
		const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
		if (!(ax + ay + az > 0 && ax + ay + az < Infinity)) return this.fan(n);
		// Look along the main axis, so that the polygon turns counter-clockwise in the flat picture.
		const [u, v, sign] = az >= ax && az >= ay ? [0, 1, nz] : ax >= ay ? [1, 2, nx] : [2, 0, ny];
		for (let i = 0; i < n; i++) {
			flat[i * 2] = sign > 0 ? p[i * 3 + u] : -p[i * 3 + u];
			flat[i * 2 + 1] = p[i * 3 + v];
		}
		let bends = 0;
		for (let i = 0; i < n; i++) if (this.turn((i + n - 1) % n, i, (i + 1) % n) < 0) bends++;
		return bends ? this.clip(n) : this.fan(n);
	}
	private fan(n: number) {
		for (let i = 0; i < n - 2; i++) {
			this.out[i * 3] = 0;
			this.out[i * 3 + 1] = i + 1;
			this.out[i * 3 + 2] = i + 2;
		}
		return n - 2;
	}
	private turn(a: number, b: number, c: number) {
		const f = this.flat;
		return (f[b * 2] - f[a * 2]) * (f[c * 2 + 1] - f[a * 2 + 1]) - (f[b * 2 + 1] - f[a * 2 + 1]) * (f[c * 2] - f[a * 2]);
	}
	private clip(n: number) {
		const { before, after, out } = this;
		for (let i = 0; i < n; i++) {
			before[i] = (i + n - 1) % n;
			after[i] = (i + 1) % n;
		}
		let made = 0, at = 0, left = n, misses = 0, gaveUp = false;
		while (left > 3) {
			const a = before[at], c = after[at];
			if (!gaveUp && misses > left) gaveUp = true;
			if (gaveUp || this.isEar(a, at, c)) {
				out[made * 3] = a;
				out[made * 3 + 1] = at;
				out[made * 3 + 2] = c;
				made++;
				after[a] = c;
				before[c] = a;
				left--;
				misses = 0;
				// Going on after the next corner keeps the triangles from becoming one long fan.
				at = after[c];
			} else {
				misses++;
				at = c;
			}
		}
		if (gaveUp || this.budget < 0) this.tangled++;
		out[made * 3] = before[at];
		out[made * 3 + 1] = at;
		out[made * 3 + 2] = after[at];
		return made + 1;
	}
	private isEar(a: number, b: number, c: number) {
		const area = this.turn(a, b, c);
		if (area < 0) return false;
		// Only while the budget lasts; afterwards any corner that sticks out will do.
		if (area === 0 || this.budget < 0) return true;
		const { flat: f, after } = this;
		const xs = [f[a * 2], f[b * 2], f[c * 2]], ys = [f[a * 2 + 1], f[b * 2 + 1], f[c * 2 + 1]];
		const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
		for (let i = after[c]; i !== a; i = after[i]) {
			this.budget--;
			const x = f[i * 2], y = f[i * 2 + 1];
			if (x < x0 || x > x1 || y < y0 || y > y1) continue;
			// Holes are joined by a doubled edge: its corners lie on ours without being in the way.
			if ((x === xs[0] && y === ys[0]) || (x === xs[1] && y === ys[1]) || (x === xs[2] && y === ys[2])) continue;
			if (this.turn(a, b, i) >= 0 && this.turn(b, c, i) >= 0 && this.turn(c, a, i) >= 0) return false;
		}
		return true;
	}
}
