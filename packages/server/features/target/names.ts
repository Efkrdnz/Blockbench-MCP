/** `Bog Frog.png` → `bog_frog`: what Minecraft allows in a resource path. */
export function resourceName(name: string): string {
	return name
		.replace(/\.(png|bbmodel|geo|json)$/i, '')
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.normalize('NFKD')
		.replace(/ı/g, 'i')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9_.-]+/g, '_')
		.replace(/^[_.-]+|[_.-]+$/g, '');
}
export const isResourceName = (name: string) => /^[a-z0-9_.-]+(\/[a-z0-9_.-]+)*$/.test(name) && !name.split('/').some((part) => /^\.+$/.test(part));
export const isModId = (id: string) => /^[a-z][a-z0-9_-]{1,63}$/.test(id);

const words = (name: string) => resourceName(name).split(/[^a-z0-9]+/).filter(Boolean);
const legal = (name: string, fallback: string) => (/^[A-Za-z_]/.test(name) ? name : `${fallback}${name}`);
const RESERVED = new Set(
	('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null var record yield').split(' '),
);

/** `bog_frog` → `BogFrog` */
export const className = (name: string) => legal(words(name).map((word) => word[0].toUpperCase() + word.slice(1)).join(''), 'Model');
/** `left arm` → `leftArm` */
export function variableName(name: string): string {
	const [first = 'part', ...rest] = words(name);
	const joined = legal([first, ...rest.map((word) => word[0].toUpperCase() + word.slice(1))].join(''), 'part');
	return RESERVED.has(joined) ? `${joined}Part` : joined;
}
/** `animation.bog_frog.idle_2` → `IDLE_2` */
export function constantName(animation: string, model: string): string {
	const own = new Set(['animation', resourceName(model)]);
	const parts = animation.split('.').filter((part) => !own.has(resourceName(part)));
	return legal(words((parts.length ? parts : [animation]).join('_')).join('_').toUpperCase(), 'ANIMATION_');
}
/** Adds _2, _3 … until the name is free, and takes it. */
export function unique(name: string, taken: Set<string>): string {
	let free = name;
	for (let n = 2; taken.has(free); n++) free = `${name}_${n}`;
	taken.add(free);
	return free;
}
