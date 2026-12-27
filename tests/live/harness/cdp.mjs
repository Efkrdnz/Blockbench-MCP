// Minimal Chrome DevTools Protocol client. Lets a test act inside Blockbench the way a user or another plugin would.

/** @param {number} port */
export async function connect(port, { timeout = 60_000 } = {}) {
	const until = Date.now() + timeout;
	let page;
	while (!page) {
		try {
			const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
			page = list.find((target) => target.type === 'page' && target.url.includes('index.html'));
		} catch {
			// not up yet
		}
		if (!page) {
			if (Date.now() > until) throw new Error(`Blockbench did not open its debugging port ${port}`);
			await sleep(150);
		}
	}
	const socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.onopen = resolve;
		socket.onerror = () => reject(new Error('Cannot attach to Blockbench'));
	});

	let next = 1;
	const pending = new Map();
	const session = {
		/** Uncaught exceptions and console.error lines since the last time you emptied it. */
		errors: [],
		/** Native alert/confirm boxes. They block Blockbench, so they are dismissed and listed here. */
		dialogs: [],
		send(method, params = {}) {
			const id = next++;
			return new Promise((resolve, reject) => {
				pending.set(id, { resolve, reject });
				socket.send(JSON.stringify({ id, method, params }));
			});
		},
		/** Runs a function (or an expression) in Blockbench and returns its JSON value. */
		async eval(code, ...args) {
			const expression = typeof code === 'function' ? `(${code})(...${JSON.stringify(args)})` : code;
			const { result, exceptionDetails } = await session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
			if (exceptionDetails) throw new Error(`In Blockbench: ${exceptionDetails.exception?.description ?? exceptionDetails.exception?.value ?? exceptionDetails.text}`);
			return result.value;
		},
		/** PNG of the whole window, to see what the user would see. */
		async windowShot() {
			const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
			return Buffer.from(data, 'base64');
		},
		/** Real mouse input. `type`: mousePressed, mouseMoved, mouseReleased. */
		mouse(type, x, y, button = 'left') {
			return session.send('Input.dispatchMouseEvent', { type, x, y, button, buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1 });
		},
		close: () => socket.close(),
	};
	// Blockbench's own, when its last project closes while a texture is being drawn.
	const known = (text) => text.includes("Cannot read properties of undefined (reading 'update')");
	socket.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		if (message.id) {
			const { resolve, reject } = pending.get(message.id) ?? {};
			pending.delete(message.id);
			if (message.error) reject?.(new Error(message.error.message));
			else resolve?.(message.result);
		} else if (message.method === 'Runtime.exceptionThrown') {
			const { exceptionDetails } = message.params;
			session.errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
		} else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
			const text = message.params.args.map((arg) => arg.description ?? arg.value ?? '').join(' ');
			if (!known(text)) session.errors.push(text);
		} else if (message.method === 'Page.javascriptDialogOpening') {
			session.dialogs.push(message.params.message);
			void session.send('Page.handleJavaScriptDialog', { accept: false });
		}
	};
	socket.onclose = () => {
		for (const { reject } of pending.values()) reject(new Error('Blockbench closed'));
		pending.clear();
	};
	await session.send('Runtime.enable');
	await session.send('Page.enable');
	// Enabling replays old messages; those belong to whoever ran before.
	await sleep(50);
	session.errors.length = 0;
	return session;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
