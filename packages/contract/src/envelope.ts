import type { Diff } from './diff.ts';
import type { ErrorBody } from './errors.ts';
import type { Ref } from './handles.ts';
import type { Attachment } from './wire.ts';

export type Severity = 'error' | 'tell' | 'note';
export interface Finding {
	rule: string;
	severity: Severity;
	refs: Ref[];
	measured?: string;
	limit?: string;
	message: string;
	fix?: string;
}

/** A value the tool had to adjust. Never adjust without reporting it here. */
export interface Snap {
	ref: Ref;
	field: string;
	asked: unknown;
	got: unknown;
}

/** Answer of every tool. The server turns it into text and pictures for the AI. */
export interface Envelope {
	ok: boolean;
	error?: ErrorBody;
	project?: Ref;
	rev?: number;
	/** The tool's own answer, already written for the AI. */
	text?: string;
	/** The text must not be shortened. */
	whole?: boolean;
	images?: Attachment[];
	/** What this call did. */
	changed?: Diff;
	/** What the user did since this client's last call. */
	userEdits?: Diff;
	/** Changes by unknown authors and by other AI sessions. */
	externalEdits?: Diff;
	peerEdits?: Diff;
	/** The client's picture of the model is out of date beyond repair: call bb_context. */
	reset?: boolean;
	snapped?: Snap[];
	/** New findings, plus how many more there are. */
	findings?: Finding[];
	resolved?: string[];
	moreFindings?: number;
	next?: string;
}
