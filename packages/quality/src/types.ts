import type { Brief, Finding, Ref, Severity, Snapshot, StageId, TargetId, Waiver } from '@bbmcp/contract';
import type { Facts } from './facts.ts';

export type { Finding, Severity };

/** What a rule has to be recomputed for. */
export type Area = 'geometry' | 'uv' | 'texture' | 'animation';

export interface Rule {
	id: string;
	area: Area;
	/** The worst this rule can say. A single finding may be milder. */
	severity: Severity;
	/** From this stage on the rule makes sense. Before it, the thing it looks for is not wrong yet. */
	from: StageId;
	/** One line for the AI: what it looks for. */
	about: string;
	check(facts: Facts): Finding[];
}

export interface ReviewOptions {
	target?: TargetId;
	brief?: Brief;
	/** Judge as if the model were at this stage. Default: the stage in the project notes, else what the content suggests. */
	stage?: StageId;
	waivers?: Waiver[];
	/** Only these areas. */
	areas?: readonly Area[];
	/** Only these animations. */
	animations?: readonly Ref[];
	/** Only these rules, whatever the stage. */
	rules?: readonly string[];
}

export interface Report {
	stage: StageId;
	/** Errors first, then tells, then notes. Waived findings are not in here. */
	findings: Finding[];
	waived: { finding: Finding; waiver: Waiver }[];
	/** Rules that were looked at and had something to look at. */
	checked: string[];
	/** Rules left out because the snapshot has no pixels or no motion for them. */
	blind: Area[];
}

export type RuleSet = readonly Rule[];
export type { Facts, Snapshot };
