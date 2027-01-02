// Python with the weapon kit inside. Used by the worker in Blockbench (worker.js) and by the tests in Node.

/** `P`: a running Pyodide. `parts`: numpy as a zip, the kit's files by name, the slow loops. Returns the function that does one step. */
export function furnish(P, { numpy, python, fast }) {
	P.unpackArchive(numpy, 'zip', { extractDir: '/np' });
	for (const [name, text] of Object.entries(python)) {
		const path = `/kit/${name}`;
		P.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
		P.FS.writeFile(path, text);
	}
	P.registerJsModule('kitfast', fast);
	P.runPython("import sys; sys.path[:0] = ['/kit', '/np', '/kit/attacks']; import run; run.begin()");
	return (ask) => {
		const run = P.pyimport('run'), answer = run.step(JSON.stringify(ask)), value = answer.toJs({ dict_converter: Object.fromEntries });
		for (const one of [run, answer]) one.destroy();
		return value;
	};
}
