// Puts the weapon kit and the Python it runs on into one file, kit.pack, which lies beside the server:
// "BBKIT1\n", the length of the list (4 bytes), the list as JSON, then the files back to back.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = process.env.BBMCP_CACHE || join(homedir(), '.cache', 'blockbench-mcp');
/** numpy for the Python of pyodide, from the package index. */
const NUMPY = {
	file: 'numpy-2.6.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl',
	url: 'https://files.pythonhosted.org/packages/03/bb/0b255999cbec85fd50dbfcbc231f2a4c2ad074e5684621e172ecb3740c42/numpy-2.6.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl',
	sha256: '25d2d483a1f15de63ea4a840f2ba0995bcf6e752a51394d67d3460632022a7fc',
};
export const MAGIC = 'BBKIT1\n';

function numpy() {
	const file = join(CACHE, NUMPY.file);
	if (!existsSync(file)) {
		mkdirSync(CACHE, { recursive: true });
		const part = `${file}.${process.pid}.partial`;
		// curl honours the proxy and certificate settings of the machine; Node's fetch does not everywhere.
		execFileSync('curl', ['-fsSL', '--retry', '3', '-o', part, NUMPY.url], { stdio: ['ignore', 'inherit', 'inherit'] });
		const sum = createHash('sha256').update(readFileSync(part)).digest('hex');
		if (sum !== NUMPY.sha256) {
			rmSync(part, { force: true });
			throw new Error(`Checksum of ${NUMPY.url} is wrong: ${sum}`);
		}
		renameSync(part, file);
	}
	return readFileSync(file);
}

/** A zip with only some of its files. They are copied as they lie there, still packed. */
export function thinZip(zip, keep) {
	const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')), bodies = [], list = [];
	let at = zip.readUInt32LE(end + 16), size = 0;
	for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
		const lengths = [28, 30, 32].map((o) => zip.readUInt16LE(at + o)), entry = Buffer.from(zip.subarray(at, at + 46 + lengths[0] + lengths[1] + lengths[2]));
		const name = entry.toString('utf8', 46, 46 + lengths[0]), packed = entry.readUInt32LE(20), from = entry.readUInt32LE(42);
		at += entry.length;
		if (name.endsWith('/') || !keep(name)) continue;
		const head = 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28), body = Buffer.from(zip.subarray(from, from + head + packed));
		// Sizes may stand behind the body, for writers that did not know them yet. Here they are known.
		if (body.readUInt16LE(6) & 8) {
			body.writeUInt16LE(body.readUInt16LE(6) & ~8, 6);
			entry.writeUInt16LE(entry.readUInt16LE(8) & ~8, 8);
			entry.copy(body, 14, 16, 28);
		}
		entry.writeUInt32LE(size, 42);
		bodies.push(body);
		list.push(entry);
		size += body.length;
	}
	const index = Buffer.concat(list), tail = Buffer.from(zip.subarray(end, end + 22));
	tail.writeUInt16LE(list.length, 8);
	tail.writeUInt16LE(list.length, 10);
	tail.writeUInt32LE(index.length, 12);
	tail.writeUInt32LE(size, 16);
	tail.writeUInt16LE(0, 20);
	return Buffer.concat([...bodies, index, tail]);
}
/** A third of numpy is tests, and much of the rest is for those who compile against it. */
const needed = (name) => /dist-info\/.*licen[sc]e/i.test(name) || !/\/tests?\/|_tests?\.|_tests\b|\.pyi$|\/include\/|\/lib\/.*\.a$|^numpy\/(f2py|typing|_pyinstaller|distutils|ctypeslib)\/(?!__init__)|dist-info/.test(name);

const texts = (folder, wanted) => Object.fromEntries(readdirSync(join(HERE, folder), { recursive: true, withFileTypes: true })
	.filter((entry) => entry.isFile() && wanted.test(entry.name))
	.map((entry) => join(entry.parentPath, entry.name)).sort()
	.map((file) => [relative(join(HERE, folder), file).replaceAll('\\', '/'), readFileSync(file, 'utf8').replaceAll('\r\n', '\n')]));

export function buildPack() {
	const pyodide = dirname(createRequire(import.meta.url).resolve('pyodide/package.json'));
	const own = (file) => readFileSync(join(pyodide, file));
	const files = {
		// The engine, in this order for worker.js.
		'loader.mjs': own('pyodide.mjs'),
		'engine.mjs': own('pyodide.asm.mjs'),
		'engine.wasm': own('pyodide.asm.wasm'),
		'stdlib.zip': own('python_stdlib.zip'),
		'numpy.zip': thinZip(numpy(), needed),
		'lock.json': Buffer.from(JSON.stringify({ info: JSON.parse(own('pyodide-lock.json')).info, packages: {} })),
		'worker.js': readFileSync(join(HERE, 'worker.js')),
		'room.js': readFileSync(join(HERE, 'room.js')),
		'fast.js': readFileSync(join(HERE, 'fast.js')),
		'python.json': Buffer.from(JSON.stringify(texts('python', /\.(py|txt)$/))),
		// For the server.
		'pages.json': Buffer.from(JSON.stringify(texts('pages', /\.md$/))),
		'game.json': Buffer.from(JSON.stringify(texts('game', /\.(java|txt)$/))),
		'THIRD-PARTY.txt': readFileSync(join(HERE, 'THIRD-PARTY.txt')),
	};
	const list = {}, bodies = [], hash = createHash('sha256');
	let at = 0;
	for (const [name, data] of Object.entries(files)) {
		hash.update(name).update(data);
		const zip = name.endsWith('.zip'), body = zip ? data : gzipSync(data, { level: 9 });
		list[name] = { at, size: body.length, gzip: !zip };
		bodies.push(body);
		at += body.length;
	}
	const head = Buffer.from(JSON.stringify({ version: hash.digest('hex').slice(0, 16), files: list })), length = Buffer.alloc(4);
	length.writeUInt32LE(head.length);
	return Buffer.concat([Buffer.from(MAGIC), length, head, ...bodies]);
}

/** Writes it, unless it is there already in this very form. */
export function writePack(path) {
	const pack = buildPack();
	if (existsSync(path) && readFileSync(path).equals(pack)) return path;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, pack);
	return path;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(writePack(process.argv[2] ?? join(HERE, 'dist/kit.pack')));
