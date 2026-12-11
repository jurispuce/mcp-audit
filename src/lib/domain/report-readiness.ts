import type { AppDatabase } from '#lib/db/client.ts';
import { findingScaleOf, type FindingValue } from './engagements';
import { NotFoundError, ValidationError } from './errors';
import { fillFindingGap, gapsOf, unitCards, type UnitCard } from './findings';
import { requireHuman } from './guards';
import { acceptLimitation, addLimitation, listLimitations, type Limitation } from './limitations';
import type { Actor } from './write';

/**
 * Requirements to report (#201): every requirement in scope, what the report says about it, what is
 * still missing, and so the fix. The list drives the report; Conclusions shows it first.
 */

/** What a requirement still needs before the report goes out; 'excluded' marks a ready, excluded one. */
export const FIX_KINDS = [
	'redraft',
	'limitation',
	'statement',
	'advice',
	'finding',
	'evidence',
	'excluded'
] as const;
export type FixKind = (typeof FIX_KINDS)[number];

export const FIX_LABELS: Record<FixKind, string> = {
	redraft: 'Redraft to review',
	limitation: 'No limitation',
	statement: 'No statement',
	advice: 'Gives advice',
	finding: 'No finding',
	evidence: 'Evidence still open',
	excluded: 'Excluded'
};

const OPEN = new Set(['planned', 'promised']);

export interface ReadinessRow {
	unitId: string;
	requirementId: string;
	refCode: string;
	title: string;
	sourceCode: string;
	scopeId: string | null;
	scopeName: string;
	findingId: string | null;
	/** F-03 */
	findingCode: string | null;
	/** What the report says: the grade, Excluded, or where the finding stands. */
	status: { label: string; tone: string };
	findingStatus: 'none' | 'proposed' | 'draft' | 'approved';
	valueCode: string | null;
	kinds: FixKind[];
	/** Something is still missing (every kind but 'excluded'). */
	needs: boolean;
	/** The missing pieces, in words. */
	missing: string[];
	excludedReason: string | null;
	proposedExclusionReason: string | null;
	proposedStatement: string | null;
	/** With a proposed statement for one that gives advice (#236). */
	proposedRecommendation: string | null;
	/** The statement and recommendation now, for moving the advice (#236). */
	statement: string | null;
	recommendation: string | null;
	proposedLimitationIds: string[];
	limitationIds: string[];
	/** Planned or promised evidence for it. */
	openEvidence: { id: string; refCode: string | null; text: string; status: string }[];
	/** AI's redraft of the approved finding from evidence added after it (#206), in words. */
	revision: RevisionView | null;
}

/** One side of the redraft comparison (#206): the approved finding, or what AI proposes. */
export interface FindingSide {
	value: { label: string; tone: string; code: string } | null;
	rationale: string | null;
	statement: string | null;
	/** Evidence relied on, by evidence ID and text. */
	evidence: string[];
	limitations: string[];
}

export interface RevisionView {
	now: FindingSide;
	proposed: FindingSide;
}

function revisionView(
	c: UnitCard,
	scale: FindingValue[],
	limitationCodes: Map<string, string>
): RevisionView | null {
	const f = c.finding;
	const r = f?.proposedRevision;
	if (!f || !r) return null;
	const evidence = (ids: string[]) =>
		(ids.length ? c.evidence.filter((x) => ids.includes(x.id)) : c.evidence).map(
			(x) => `${x.refCode ? `${x.refCode} ` : ''}${x.text} (${x.status})`
		);
	const v = scale.find((x) => x.id === r.findingValueId) ?? null;
	return {
		now: {
			value: f.value && { label: f.value.label, tone: f.value.tone, code: f.value.code },
			rationale: f.rationale,
			statement: f.statement,
			evidence: evidence(f.evidenceItemIds),
			limitations: f.limitationIds.map((id) => limitationCodes.get(id) ?? id)
		},
		proposed: {
			value: v && { label: v.label, tone: v.tone, code: v.code },
			rationale: r.rationale,
			statement: r.statement,
			evidence: evidence(r.evidenceItemIds),
			limitations: r.limitationIds.map((id) => limitationCodes.get(id) ?? id)
		}
	};
}

export function readinessOf(
	c: UnitCard,
	scale: FindingValue[] = [],
	limitationCodes: Map<string, string> = new Map()
): ReadinessRow {
	const f = c.finding;
	const revision = c.excludedReason ? null : revisionView(c, scale, limitationCodes);
	const findingStatus = f ? f.status : 'none';
	const openEvidence = c.evidence
		.filter((x) => OPEN.has(x.status))
		.map((x) => ({ id: x.id, refCode: x.refCode ?? null, text: x.text, status: x.status }));
	const kinds: FixKind[] = [];
	const missing: string[] = [];
	let status: ReadinessRow['status'];
	if (c.excludedReason) {
		kinds.push('excluded');
		status = { label: 'Excluded', tone: 'warn' };
	} else {
		// A redraft from new evidence (#206) waits for the auditor first: it may settle the rest.
		if (revision) {
			kinds.push('redraft');
			missing.push(`Redraft proposed by AI: ${revision.proposed.value?.label ?? 'no grade'}`);
		}
		if (!f || f.status !== 'approved' || !f.value) {
			kinds.push('finding');
			missing.push(
				!f || !f.value
					? 'No finding'
					: f.status === 'proposed'
						? 'Finding proposed by AI, not accepted'
						: 'Finding not approved'
			);
		} else {
			const gaps = gapsOf(f);
			if (gaps.includes('limitations')) {
				kinds.push('limitation');
				missing.push('No limitation');
			}
			if (gaps.includes('statement')) {
				kinds.push('statement');
				missing.push('No statement');
			}
			if (gaps.includes('advice')) {
				kinds.push('advice');
				missing.push('Statement gives advice');
			}
		}
		if (openEvidence.length) {
			kinds.push('evidence');
			missing.push(`${openEvidence.length} evidence still open`);
		}
		const v = f?.value ?? null;
		status = !v
			? { label: f?.status === 'proposed' ? 'Proposed by AI' : 'Not decided', tone: 'neutral' }
			: f!.status === 'approved'
				? { label: v.label, tone: v.tone }
				: { label: `${v.label} (${f!.status})`, tone: 'neutral' };
	}
	return {
		unitId: c.unitId,
		requirementId: c.requirementId,
		refCode: c.refCode,
		title: c.title,
		sourceCode: c.sourceCode,
		scopeId: c.scopeId,
		scopeName: c.scopeName,
		findingId: f?.id ?? null,
		findingCode: f?.refCode ?? null,
		status,
		findingStatus,
		valueCode: f?.value?.code ?? null,
		kinds,
		needs: kinds.some((k) => k !== 'excluded'),
		missing,
		excludedReason: c.excludedReason,
		proposedExclusionReason: c.proposedExclusionReason,
		proposedStatement: f?.proposedStatement ?? null,
		proposedRecommendation: f?.proposedRecommendation ?? null,
		statement: f?.statement ?? null,
		recommendation: f?.recommendation ?? null,
		proposedLimitationIds: f?.proposedLimitationIds ?? [],
		limitationIds: f?.limitationIds ?? [],
		openEvidence,
		revision
	};
}

export function requirementsToReport(app: AppDatabase, engagementId: string): ReadinessRow[] {
	const scale = findingScaleOf(app, engagementId);
	const codes = new Map(listLimitations(app, engagementId).map((l) => [l.id, l.refCode]));
	return unitCards(app, engagementId).map((c) => readinessOf(c, scale, codes));
}

/**
 * Name one limitation for several Not verified findings that name none (#201): an existing one, or a new
 * one written here. The findings stay approved; each records "Limitation named after approval". People only.
 */
export function nameLimitation(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	findingIds: string[],
	input: { limitationId?: string | null; text?: string | null; reason?: string | null }
): { limitation: Limitation; named: number } {
	requireHuman(actor, 'Naming a limitation');
	const ids = [...new Set(findingIds.filter(Boolean))];
	if (!ids.length) throw new ValidationError('Select the Not verified requirements first.');
	return app.sqlite.transaction(() => {
		let limitation: Limitation | undefined;
		if (input.limitationId) {
			limitation = listLimitations(app, engagementId).find((l) => l.id === input.limitationId);
			if (!limitation) throw new ValidationError('Choose one of this engagement’s limitations.');
			// Choosing one AI proposed accepts it: the report lists accepted limitations only.
			if (limitation.proposed) limitation = acceptLimitation(app, actor, engagementId, limitation.id);
		} else {
			const text = (input.text ?? '').trim();
			if (!text)
				throw new ValidationError('Choose a limitation, or say what could not be verified.', {
					text: 'Required'
				});
			limitation = addLimitation(app, actor, engagementId, {
				text,
				reason: (input.reason ?? '').trim() || null
			});
		}
		for (const id of ids) fillFindingGap(app, actor, engagementId, id, { limitationIds: [limitation.id] });
		return { limitation, named: ids.length };
	})();
}

/**
 * The clause a requirement sits in, by its reference (#212): 9 for 9.2.1, A.5 for A.5.6, Art. 21 for
 * Art. 21(2)(b). The requirement page lists the requirements of one clause as a tree.
 */
export function clauseOf(ref: string): string {
	const r = ref.trim();
	const m = /^(?:[A-Z]\.\d+|Art\.\s*\d+|[^.(\s]+)/i.exec(r);
	return m ? m[0] : r;
}

/** One requirement in the clause tree of the requirement page (#212). */
export interface ClauseNode {
	unitId: string;
	refCode: string;
	title: string;
	findingCode: string | null;
	status: { label: string; tone: string };
	revision: boolean;
	/** 0 for the shallowest requirement of the clause in this audit, 1 under it, and so on. */
	depth: number;
	current: boolean;
}

const levels = (ref: string, root: string) => (ref.slice(root.length).match(/[.(]/g) ?? []).length;

/**
 * Everything the requirement page shows around one requirement (#212): its row as Conclusions shows it,
 * the requirements of the same clause, source and scope as a tree with each one's status, and the same
 * requirement in the engagement's other scopes.
 */
export function requirementPage(
	app: AppDatabase,
	engagementId: string,
	unitId: string
): {
	row: ReadinessRow;
	clause: string;
	tree: ClauseNode[];
	otherScopes: { unitId: string; scopeName: string; status: { label: string; tone: string } }[];
	order: { unitId: string; refCode: string; title: string }[];
	/** How many requirements name each limitation, for the limitation picker (#225). */
	limitationUse: Record<string, number>;
} {
	const rows = requirementsToReport(app, engagementId);
	const row = rows.find((r) => r.unitId === unitId);
	if (!row) throw new NotFoundError('Assessment unit not found');
	const clause = clauseOf(row.refCode);
	const byRef = (a: { refCode: string }, b: { refCode: string }) =>
		a.refCode.localeCompare(b.refCode, undefined, { numeric: true });
	const same = rows
		.filter(
			(r) => r.scopeId === row.scopeId && r.sourceCode === row.sourceCode && clauseOf(r.refCode) === clause
		)
		.sort(byRef);
	const top = Math.min(...same.map((r) => levels(r.refCode, clause)));
	return {
		row,
		clause,
		tree: same.map((r) => ({
			unitId: r.unitId,
			refCode: r.refCode,
			title: r.title,
			findingCode: r.findingCode,
			status: r.status,
			revision: !!r.revision,
			depth: levels(r.refCode, clause) - top,
			current: r.unitId === unitId
		})),
		otherScopes: rows
			.filter((r) => r.requirementId === row.requirementId && r.unitId !== unitId)
			.map((r) => ({ unitId: r.unitId, scopeName: r.scopeName, status: r.status })),
		// Without the list's own order (it lives in the browser), previous and next go by this one.
		order: rows.map((r) => ({ unitId: r.unitId, refCode: r.refCode, title: r.title })),
		limitationUse: rows.reduce<Record<string, number>>((n, r) => {
			for (const id of r.limitationIds) n[id] = (n[id] ?? 0) + 1;
			return n;
		}, {})
	};
}
