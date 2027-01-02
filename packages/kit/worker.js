// Runs Python for the weapon kit inside a closed frame in Blockbench: no network, no files, nothing of Blockbench.
// The plugin puts this text and the files of the engine into a worker, see packages/plugin/features/weapon.
const url = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
const decode = (bytes) => new TextDecoder().decode(bytes);
let python;

async function start(parts) {
	// Python asks for its own files by name; here they are.
	const named = { 'pyodide.asm.wasm': [parts['engine.wasm'], 'application/wasm'], 'stdlib.zip': [parts['stdlib.zip'], 'application/zip'] };
	self.fetch = async (asked) => {
		const [data, type] = named[String(asked?.url ?? asked).split('/').at(-1)] ?? [];
		return data ? new Response(data, { headers: { 'content-type': type } }) : new Response('', { status: 404 });
	};
	const [{ loadPyodide }, { default: createPyodideModule }, fast, { furnish }] = await Promise.all(['loader.mjs', 'engine.mjs', 'fast.js', 'room.js'].map((name) => import(url(decode(parts[name])))));
	const P = await loadPyodide({ indexURL: 'https://here.invalid/', stdLibURL: 'https://here.invalid/stdlib.zip', createPyodideModule, lockFileContents: JSON.parse(decode(parts['lock.json'])), packageBaseUrl: 'https://here.invalid/', stdout: () => {}, stderr: () => {} });
	return furnish(P, { numpy: parts['numpy.zip'], python: JSON.parse(decode(parts['python.json'])), fast });
}

onmessage = async ({ data }) => {
	try {
		if (data.parts) python = start(data.parts);
		const step = await python;
		if (data.ask) postMessage({ id: data.id, value: step(data.ask) });
	} catch (error) {
		postMessage({ id: data.id, problem: String(error?.message ?? error).split('\n').filter(Boolean).slice(-3).join('\n').slice(0, 900) });
	}
};
