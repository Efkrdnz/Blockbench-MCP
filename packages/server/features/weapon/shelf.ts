import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeOf } from '../../core/config.ts';
import type { Note } from '../../../plugin/features/weapon/wire.ts';

export const FILES = ['sketch.py', 'weapon.py', 'attacks.py'] as const;
export type FileName = (typeof FILES)[number];

/** `~/.blockbench-mcp/weapons/NAME`: the files a weapon is made from, and what was made for the user. */
export class Shelf {
	readonly name: string;
	readonly folder: string;
	files: Record<string, string> = {};
	/** When the files were last changed. */
	at = 0;
	constructor(name: string) {
		this.name = name;
		this.folder = join(homeOf(), 'weapons', name);
		for (const file of FILES) if (existsSync(join(this.folder, file))) this.files[file] = readFileSync(join(this.folder, file), 'utf8');
		try {
			this.at = JSON.parse(readFileSync(join(this.folder, 'state.json'), 'utf8')).at;
		} catch {
			// not there yet
		}
	}
	get empty(): boolean {
		return !this.files['weapon.py'];
	}
	put(files: Record<string, string>, at = Date.now()): void {
		for (const [name, text] of Object.entries(files)) {
			// A model from somebody else can name any file it likes.
			if (!FILES.includes(name as FileName)) continue;
			this.files[name] = text;
			this.save(name, text);
		}
		this.at = at;
		this.save('state.json', JSON.stringify({ at }));
	}
	/** A model from another computer, or one that was taken back with Ctrl+Z, brings its own files along. */
	follow(note: Note): boolean {
		if (!this.empty && note.at <= this.at) return false;
		this.clear();
		this.put(note.files, note.at);
		return true;
	}
	clear(): void {
		for (const name of FILES) {
			delete this.files[name];
			rmSync(join(this.folder, name), { force: true });
		}
	}
	save(name: string, data: string | Uint8Array): string {
		mkdirSync(this.folder, { recursive: true });
		const path = join(this.folder, name), part = `${path}.part`;
		writeFileSync(part, data);
		renameSync(part, path);
		return path;
	}
	static names(): string[] {
		const folder = join(homeOf(), 'weapons');
		return existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : [];
	}
}
