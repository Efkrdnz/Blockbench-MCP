import { subtract, type Vec3 } from '@bbmcp/contract';
import { cross, dot, normalise } from './scene.ts';

/** Everything a picture needs to know about where it is taken from. */
export interface Direction {
	/** Shown in the picture and written into the look record. */
	name: string;
	right: Vec3;
	up: Vec3;
	forward: Vec3;
	/** Position of the eye. Missing: parallel projection, no perspective. */
	eye?: Vec3;
	/** Looks straight along an axis: pixels can be drawn at a whole-number size. */
	straight: boolean;
}
export interface Camera extends Direction {
	/** Picture pixels per model pixel (at distance 1 when there is perspective). */
	scale: number;
	/** Where the origin of the view plane lands in the picture. */
	cx: number;
	cy: number;
}
export type Projected = [x: number, y: number, depth: number];

export const NEAR = 0.5;

export function project(camera: Camera, point: Vec3): Projected {
	const p = camera.eye ? subtract(point, camera.eye) : point;
	const z = dot(p, camera.forward);
	const f = camera.eye ? camera.scale / z : camera.scale;
	return [camera.cx + dot(p, camera.right) * f, camera.cy - dot(p, camera.up) * f, z];
}

/** Yaw 0 looks at the front (which faces north, -z), 90 at the model's own left side (-x). Pitch 90 looks down on it. */
export function direction(name: string, yaw: number, pitch: number): Direction {
	const a = (yaw * Math.PI) / 180, b = (pitch * Math.PI) / 180;
	const right = clean([-Math.cos(a), 0, Math.sin(a)]);
	const forward = clean([Math.sin(a) * Math.cos(b), -Math.sin(b), Math.cos(a) * Math.cos(b)]);
	return { name, right, up: clean(cross(right, forward)), forward, straight: yaw % 90 === 0 && pitch % 90 === 0 };
}
const clean = (v: Vec3) => v.map((x) => (Math.abs(x) < 1e-12 ? 0 : Math.abs(Math.abs(x) - 1) < 1e-12 ? Math.sign(x) : x)) as Vec3;

export function lookFrom(name: string, eye: Vec3, target: Vec3): Direction {
	const forward = normalise(subtract(target, eye));
	const right = normalise(cross(forward, [0, 1, 0]));
	return { name, right, up: cross(right, forward), forward, eye, straight: false };
}

export const VIEWS = {
	front: [0, 0], left: [90, 0], back: [180, 0], right: [270, 0], top: [0, 90], bottom: [0, -90],
	front_left: [35, 25], front_right: [-35, 25], back_left: [145, 25], back_right: [215, 25],
} as const satisfies Record<string, readonly [number, number]>;
export type ViewName = keyof typeof VIEWS;

/** Same scale for all parallel views, so that proportions can be compared across the sheet. */
export function fit(views: { direction: Direction; points: Vec3[] }[], width: number, height: number, margin: number, whole = true): Fitted[] {
	const measured = views.map(({ direction: d, points }) => {
		const flat = points.map((p) => project({ ...d, scale: 1, cx: 0, cy: 0 }, p)).filter(([, , z]) => !d.eye || z > NEAR);
		const xs = flat.map((p) => p[0]), ys = flat.map((p) => p[1]);
		const box = flat.length ? { x1: min(xs), x2: max(xs), y1: min(ys), y2: max(ys) } : { x1: -8, x2: 8, y1: -16, y2: 0 };
		const room = Math.min((width - 2 * margin) / Math.max(box.x2 - box.x1, 1e-3), (height - 2 * margin) / Math.max(box.y2 - box.y1, 1e-3));
		return { d, box, room };
	});
	let shared = Math.min(whole ? MAX_SCALE : MAX_SCALE * 4, ...measured.filter(({ d }) => !d.eye).map(({ room }) => room));
	// Whole numbers keep every texture pixel the same size on the screen.
	if (whole && shared >= 3) shared = Math.floor(shared + 1e-6);
	return measured.map(({ d, box, room }) => {
		const scale = d.eye ? room : shared;
		const cx = width / 2 - ((box.x1 + box.x2) / 2) * scale, cy = height / 2 - ((box.y1 + box.y2) / 2) * scale;
		return { ...d, scale, cx: Math.round(cx), cy: Math.round(cy), tall: (box.y2 - box.y1) * scale };
	});
}
export interface Fitted extends Camera {
	/** Height of the framed points in the picture. */
	tall: number;
}
/** A single pixel cube should not fill the screen. */
const MAX_SCALE = 40;
const min = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
const max = (values: number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);

/** Where the model's front is in the picture, as a short label. */
export function frontArrow({ right, up, forward }: Direction): string {
	const x = -right[2], y = -up[2];
	if (Math.abs(forward[2]) > 0.95) return '';
	return Math.abs(x) >= Math.abs(y) ? (x > 0 ? 'front \u2192' : '\u2190 front') : y > 0 ? 'front \u2191' : 'front \u2193';
}
