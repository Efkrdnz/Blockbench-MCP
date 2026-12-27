export const ERROR_CODES = [
	'NO_BLOCKBENCH', // no plugin connected, or it went away during the call
	'NO_PROJECT', // nothing is open, or the handle does not match an open project
	'AMBIGUOUS', // several projects or nodes match
	'NOT_FOUND',
	'CONFLICT', // someone else changed the same node since this client last looked
	'LOCKED', // the user locked it; no tool can unlock
	'USER_BUSY', // the user is mid-drag or mid-stroke
	'GATE', // a stage gate is closed
	'TARGET_LIMIT', // the target format cannot represent the request
	'BAD_INPUT',
	'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
	code: ErrorCode;
	message: string;
	/** One sentence: what the caller should do next. */
	next?: string;
	data?: unknown;
}

/**
 * The only error type that crosses a boundary. Works in Node and in the plugin.
 * `message` says what is wrong, `next` says what to do about it.
 */
export class ToolError extends Error {
	readonly code: ErrorCode;
	readonly next?: string;
	readonly data?: unknown;
	constructor(code: ErrorCode, message: string, next?: string, data?: unknown) {
		super(message);
		this.name = 'ToolError';
		this.code = code;
		this.next = next;
		this.data = data;
	}
	toBody(): ErrorBody {
		const body: ErrorBody = { code: this.code, message: this.message };
		if (this.next) body.next = this.next;
		if (this.data !== undefined) body.data = this.data;
		return body;
	}
	static fromBody(body: ErrorBody): ToolError {
		return new ToolError(body.code, body.message, body.next, body.data);
	}
	/** Wraps anything thrown. Unknown errors become INTERNAL and keep their message. */
	static from(error: unknown): ToolError {
		if (error instanceof ToolError) return error;
		const message = error instanceof Error ? error.message : typeof error === 'string' ? error : JSON.stringify(error);
		return new ToolError('INTERNAL', message || 'Unknown error');
	}
}
