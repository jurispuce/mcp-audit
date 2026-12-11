import type { IconName } from '../icons';

/**
 * The fixes of a requirement to report (#201, #206), shared by its row on Conclusions and its own page
 * (#225): the same icons, cards and panels in both places.
 */
export type Mode =
	'decide' | 'exclude' | 'statement' | 'advice' | 'evidence' | 'propose' | 'add' | 'redraft' | 'review';
export type Kind = 'redraft' | 'limitation' | 'statement' | 'advice' | 'finding' | 'evidence' | 'excluded';
export interface Side {
	value: { label: string; tone: string; code: string } | null;
	rationale: string | null;
	statement: string | null;
	evidence: string[];
	limitations: string[];
}
export interface Row {
	unitId: string;
	refCode: string;
	title: string;
	sourceCode: string;
	scopeId: string | null;
	scopeName: string;
	findingId: string | null;
	findingCode: string | null;
	status: { label: string; tone: string };
	findingStatus: 'none' | 'proposed' | 'draft' | 'approved';
	valueCode: string | null;
	kinds: Kind[];
	needs: boolean;
	missing: string[];
	excludedReason: string | null;
	proposedExclusionReason: string | null;
	proposedStatement: string | null;
	proposedRecommendation: string | null;
	statement: string | null;
	recommendation: string | null;
	proposedLimitationIds: string[];
	limitationIds: string[];
	openEvidence: { id: string; refCode: string | null; text: string; status: string }[];
	revision: { now: Side; proposed: Side } | null;
}

/**
 * The four fix slots of a row, always in that place: add evidence (#206), the manual fix, exclude, and
 * the AI action.
 */
export interface Fix {
	icon: IconName;
	label: string;
	hint: string;
	preview: string;
	ai?: boolean;
	mode?: Mode;
	href?: string;
	include?: boolean;
}
/** The gap AI proposed to fill on this row, waiting for review (#248), or null. */
export type ProposalGap = 'advice' | 'statement' | 'limitations';
export function proposalOf(r: Row): ProposalGap | null {
	if (r.kinds.includes('limitation') && r.proposedLimitationIds.length) return 'limitations';
	if (r.kinds.includes('statement') && r.proposedStatement) return 'statement';
	if (r.kinds.includes('advice') && r.proposedStatement) return 'advice';
	return null;
}
/** The fix that edits a gap by hand, for Edit, then save. */
export const EDIT_MODE: Record<ProposalGap, Mode> = {
	advice: 'advice',
	statement: 'statement',
	limitations: 'decide'
};

export function fixesOf(r: Row, name: string, base: string): (Fix | null)[] {
	const fixes = fixesAfter(r, name, base);
	if (r.excludedReason) return [null, ...fixes];
	const add: Fix = {
		icon: 'addfile',
		label: 'Add evidence',
		hint: 'A document received late, or a note of what you saw or were told. AI then redrafts the finding from it, for you to accept.',
		preview: `${name}: evidence after fieldwork`,
		mode: 'add'
	};
	if (r.revision)
		return [
			add,
			{
				icon: 'compare',
				label: 'Review the redraft',
				hint: 'AI redrafted the finding from the new evidence. Compare it with the approved one, then accept or reject it.',
				preview: `${r.findingCode ?? name}: ${r.revision.now.value?.label ?? '—'} → ${r.revision.proposed.value?.label ?? '—'}`,
				mode: 'redraft',
				ai: true
			},
			fixes[1] ?? null,
			null
		];
	return [add, ...fixes];
}
function fixesAfter(r: Row, name: string, base: string): (Fix | null)[] {
	// What AI proposed comes first: seen side by side and accepted, edited or rejected (#248).
	const proposal = proposalOf(r);
	const fixes = fixesFor(r, name, base);
	if (!proposal || r.excludedReason) return fixes;
	return [
		{
			icon: 'compare',
			label: "Review AI's proposal",
			hint: 'What the report says now beside what AI proposes; accept it, edit it before saving, or reject it.',
			preview: `${r.findingCode ?? name}: proposed by AI, to review`,
			mode: 'review',
			ai: true
		},
		fixes[1] ?? null,
		fixes[2] ?? null
	];
}
function fixesFor(r: Row, name: string, base: string): (Fix | null)[] {
	const n = name;
	if (r.excludedReason)
		return [
			null,
			{
				icon: 'include',
				label: 'Bring back into scope',
				hint: 'Undo the exclusion; the requirement needs its finding again.',
				preview: `${n}: back in the conformity opinion`,
				include: true
			},
			null
		];
	const exclude: Fix = {
		icon: 'exclude',
		label: 'Exclude from scope',
		hint: 'Take the requirement out of the conformity opinion, with the reason the report prints.',
		preview: `${n}: Excluded · part 2, Exclusions`,
		mode: 'exclude'
	};
	if (r.kinds.includes('limitation'))
		return [
			{
				icon: 'tag',
				label: 'Name a limitation',
				hint: 'Pick one of the limitations, or write a new one. It stays in scope, reported in part 4.',
				preview: `${n}: Not verified · part 4, Limitations`,
				mode: 'decide'
			},
			exclude,
			{
				icon: 'spark',
				label: 'Name it with AI',
				hint: 'AI picks the limitation that explains it, reusing one that fits, for you to accept.',
				preview: `${n}: limitation proposed by AI`,
				ai: true,
				mode: 'decide'
			}
		];
	if (r.kinds.includes('statement'))
		return [
			{
				icon: 'pen',
				label: 'Write the statement',
				hint: 'Opens the finding with its evidence and requirement; write the fact found.',
				preview: `${r.findingCode ?? n}: the statement, part 6`,
				mode: 'statement'
			},
			null,
			{
				icon: 'spark',
				label: 'Draft it with AI',
				hint: 'AI drafts it from the rationale and the evidence; you edit, accept or reject it.',
				preview: `${r.findingCode ?? n}: statement proposed by AI`,
				ai: true,
				mode: 'statement'
			}
		];
	if (r.kinds.includes('advice'))
		return [
			{
				icon: 'pen',
				label: 'Move the advice',
				hint: 'Shows the statement with its advice marked, and moves it to the recommendation for you to check and save.',
				preview: `${r.findingCode ?? n}: the fact in the statement, the advice in the recommendation`,
				mode: 'advice'
			},
			null,
			{
				icon: 'spark',
				label: 'Separate it with AI',
				hint: 'AI rewrites the statement as the fact found and moves the advice to the recommendation; you edit, accept or reject it.',
				preview: `${r.findingCode ?? n}: statement and recommendation proposed by AI`,
				ai: true,
				mode: 'advice'
			}
		];
	if (r.kinds.includes('finding'))
		return [
			{
				icon: 'matrix',
				label: r.findingStatus === 'none' ? 'Decide on the Matrix' : 'Approve on To approve',
				hint:
					r.findingStatus === 'none'
						? 'Choose the finding for the requirement on the Matrix.'
						: 'The finding waits for approval; only approved findings are in the report.',
				preview: `${n}: ${r.status.label}`,
				href:
					r.findingStatus === 'none'
						? `${base}/findings/matrix#unit-${r.unitId}`
						: `${base}/findings/to-approve#unit-${r.unitId}`
			},
			exclude,
			r.findingStatus === 'none'
				? {
						icon: 'spark',
						label: 'Propose with AI',
						hint: 'AI proposes a finding with its rationale, for you to approve.',
						preview: `${n}: finding proposed by AI`,
						ai: true,
						mode: 'propose'
					}
				: null
		];
	// A Not verified requirement can be excluded whatever else it needs (#201).
	const notVerified = r.valueCode === 'na' ? exclude : null;
	if (r.kinds.includes('evidence'))
		return [
			{
				icon: 'list',
				label: 'Close the open evidence',
				hint: 'Record that what is still planned or promised will not be provided, or open it to add it.',
				preview: `${n}: nothing more expected`,
				mode: 'evidence'
			},
			notVerified,
			null
		];
	return [null, notVerified, null];
}
