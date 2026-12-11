import type { AppDatabase } from '#lib/db/client.ts';
import { ADVICE, adviceWord } from './advice';
import { nextFindingCode } from './register-codes';
import { engagementGuard, findingScaleOf, getEngagement, type FindingValue } from './engagements';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import { issueIndexes, listLinks, listNotes, type Note } from './execution';
import { requireHuman } from './guards';
import { listInternal } from './internal';
import { listEvidence, type EvidenceItem } from './planning';
import { registerEntity } from './registry';
import { acceptLimitation, addLimitation, listLimitations } from './limitations';
import { criticalityOf, idList } from './risks';
import { listAssessmentUnits, listSelected, type AssessmentUnit, type Criticality } from './selection';
import {
	createEntity,
	deleteEntity,
	updateEntity,
	type Actor,
	type EntityDefinition,
	type Row
} from './write';

/**
 * Findings: one per assessment unit, valued on the engagement's own finding scale. AI proposes;
 * a person saves a draft and approves, which locks it as a conclusion until it is reopened.
 * Missing evidence leads to "no reasonable assurance", never to a non-conformity (CLAUDE.md rule 6).
 */

export const CONFIDENCE = ['high', 'medium', 'low'] as const;
const str = (v: unknown) => (v == null ? '' : String(v)).trim();

/** Where AI's proposals for a gap in a finding wait for a person (#194). */
const GAP_PROPOSALS = [
	'proposed_statement',
	'proposed_recommendation',
	'proposed_limitation_ids',
	'proposed_revision'
] as const;

/**
 * A gap an approved finding may have filled without reopening it (#194): an empty statement, or the
 * limitations of a Not verified finding that names none, and the proposals for them. The grade, the
 * rationale and the approval stay as they are.
 */
function fillsGap(existing: Row, input: Record<string, unknown>): boolean {
	const keys = Object.keys(input);
	if (!keys.length) return false;
	return keys.every((k) => {
		if (k === 'proposed_statement') return true;
		if (k === 'proposed_recommendation') return true;
		// A statement that gives advice is rewritten, its advice moved to the recommendation (#236).
		if ((k === 'statement' || k === 'recommendation') && ADVICE.test(str(existing.statement))) return true;
		if (k === 'proposed_limitation_ids') return true;
		// AI's redraft from evidence added after approval (#206) waits beside the approved finding.
		if (k === 'proposed_revision') return true;
		if (k === 'statement') return !str(existing.statement);
		if (k === 'limitation_ids') return idList(existing.limitation_ids).length === 0;
		return false;
	});
}

export const findingDefinition: EntityDefinition = registerEntity({
	type: 'finding',
	table: 'finding',
	columns: [
		'engagement_id',
		'assessment_unit_id',
		'finding_value_id',
		'rationale',
		'evidence_item_ids',
		'limitation_ids',
		'ref_code',
		'statement',
		'recommendation',
		'priority',
		'confidence',
		'status',
		'approved_by',
		'approved_at',
		'approved_version',
		'proposed_statement',
		'proposed_recommendation',
		'proposed_limitation_ids',
		'proposed_revision'
	],
	detailColumns: [
		'ref_code',
		'finding_value_id',
		'statement',
		'rationale',
		'recommendation',
		'priority',
		'confidence',
		'status',
		'approved_at'
	],
	fieldLabels: {
		finding_value_id: 'Finding',
		rationale: 'Rationale',
		evidence_item_ids: 'Evidence relied on',
		limitation_ids: 'Limitations',
		ref_code: 'Identifier',
		statement: 'Statement',
		recommendation: 'Recommendation',
		priority: 'Priority',
		confidence: 'Confidence',
		status: 'Status',
		approved_by: 'Approved by',
		approved_at: 'Approved at',
		approved_version: 'Approved version',
		proposed_statement: 'Statement proposed by AI',
		proposed_recommendation: 'Recommendation proposed by AI',
		proposed_limitation_ids: 'Limitations proposed by AI',
		proposed_revision: 'Redraft proposed by AI'
	},
	formatValue(column, value) {
		if (column === 'status')
			return value === 'approved' ? 'Approved (conclusion)' : value === 'draft' ? 'Draft' : 'Proposed';
		if (column === 'approved_at')
			return value ? new Date(Number(value)).toISOString().slice(0, 16).replace('T', ' ') : '';
		if (column === 'proposed_revision') return value ? 'Yes' : '';
		if (column === 'evidence_item_ids' || column === 'limitation_ids' || column === 'proposed_limitation_ids')
			return value == null ? '' : `${idList(value).length}`;
		if (column === 'priority') return value ? String(value).replace(/^./, (c) => c.toUpperCase()) : '';
		if (column === 'deleted') return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	engagementOf: (app, row) => engagementGuard(app, row.engagement_id),
	// F-01, F-02, … (#163), given once.
	assign: (app, row): Row =>
		row.ref_code ? {} : { ref_code: nextFindingCode(app, String(row.engagement_id)) },
	/** Approval fields are set by a person in the app only (CLAUDE.md rule 3). */
	humanOnly: ['approved_by', 'approved_at', 'approved_version'],
	/**
	 * A finding is a judgement: AI writes leave it proposed. A proposal for a gap in a finding (#194) waits
	 * in its own columns instead, so the finding keeps its status.
	 */
	judgement: (_row, _op, changes) =>
		Object.keys(changes).every((k) => (GAP_PROPOSALS as readonly string[]).includes(k))
			? null
			: { column: 'status', proposed: 'proposed' },
	parse(input, existing) {
		const out: Row = {};
		if (
			existing?.status === 'approved' &&
			!(
				input.status === 'draft' &&
				Object.keys(input).every((k) =>
					['status', 'approved_by', 'approved_at', 'approved_version'].includes(k)
				)
			) &&
			!fillsGap(existing, input)
		)
			throw new ValidationError('This finding is approved and locked. Reopen it to change it.');
		if (!existing) {
			out.engagement_id = str(input.engagement_id);
			out.assessment_unit_id = str(input.assessment_unit_id);
		}
		if ('finding_value_id' in input) out.finding_value_id = str(input.finding_value_id) || null;
		if ('rationale' in input) out.rationale = str(input.rationale) || null;
		if ('evidence_item_ids' in input || !existing)
			out.evidence_item_ids = JSON.stringify(idList(input.evidence_item_ids));
		if ('limitation_ids' in input || !existing)
			out.limitation_ids = JSON.stringify(idList(input.limitation_ids));
		for (const col of ['statement', 'recommendation'] as const)
			if (col in input) {
				const t = str(input[col]);
				if (t.length > 5000)
					throw new ValidationError('Keep it under 5,000 characters.', { [col]: 'Too long' });
				out[col] = t || null;
			}
		if ('priority' in input) {
			const p = str(input.priority).toLowerCase() || null;
			if (p && !(PRIORITIES as readonly string[]).includes(p))
				throw new ValidationError('Priority is high, medium or low.', { priority: 'Invalid' });
			out.priority = p;
		}
		if ('confidence' in input) {
			const c = str(input.confidence) || null;
			if (c && !(CONFIDENCE as readonly string[]).includes(c))
				throw new ValidationError('Confidence is high, medium or low.');
			out.confidence = c;
		}
		if ('status' in input || !existing) {
			const s = str(input.status || 'draft');
			if (!['proposed', 'draft', 'approved'].includes(s))
				throw new ValidationError('Status is proposed, draft or approved.');
			out.status = s;
		}
		for (const col of ['approved_by', 'approved_at', 'approved_version'] as const)
			if (col in input) out[col] = input[col] == null ? null : (input[col] as string | number);
		if ('proposed_statement' in input) {
			const t = str(input.proposed_statement);
			if (t.length > 5000)
				throw new ValidationError('Keep it under 5,000 characters.', { statement: 'Too long' });
			out.proposed_statement = t || null;
		}
		if ('proposed_recommendation' in input) {
			const t = str(input.proposed_recommendation);
			if (t.length > 5000)
				throw new ValidationError('Keep it under 5,000 characters.', { recommendation: 'Too long' });
			out.proposed_recommendation = t || null;
		}
		if ('proposed_limitation_ids' in input)
			out.proposed_limitation_ids =
				input.proposed_limitation_ids == null || !idList(input.proposed_limitation_ids).length
					? null
					: JSON.stringify(idList(input.proposed_limitation_ids));
		if ('proposed_revision' in input) out.proposed_revision = cleanRevision(input.proposed_revision);
		return out;
	},
	afterWrite(app, _actor, row) {
		if (Number(row.deleted) === 1) return;
		const engagementId = String(row.engagement_id);
		const unit = listAssessmentUnits(app, engagementId).find((u) => u.id === row.assessment_unit_id);
		if (!unit) throw new ValidationError('Choose an assessment unit of this engagement.');
		const other = app.sqlite
			.prepare('SELECT id FROM finding WHERE assessment_unit_id = ? AND deleted = 0 AND id <> ?')
			.get(row.assessment_unit_id, row.id);
		if (other) throw new ValidationError('This assessment unit already has a finding.');
		const scale = findingScaleOf(app, engagementId);
		const value = row.finding_value_id ? scale.find((v) => v.id === row.finding_value_id) : null;
		if (row.finding_value_id && !value)
			throw new ValidationError('Choose a value from the engagement’s finding scale.');
		if (row.status === 'approved' && !value)
			throw new ValidationError('Choose a finding value before approving.');
		const limits = new Set(listLimitations(app, engagementId).map((l) => l.id));
		if ([...idList(row.limitation_ids), ...idList(row.proposed_limitation_ids)].some((id) => !limits.has(id)))
			throw new ValidationError('Name limitations of this engagement.', { limitation_ids: 'Unknown' });
		const evidence = listEvidence(app, engagementId);
		const cited = idList(row.evidence_item_ids);
		if (cited.some((id) => !evidence.some((x) => x.id === id)))
			throw new ValidationError('Cite planned evidence of this engagement.');
		if (value?.isNonconformity) {
			// Rule 6: a non-conformity rests on evidence that was obtained, never on evidence that is missing.
			const obtained = evidence.filter(
				(x) => cited.includes(x.id) && (x.status === 'received' || x.status === 'partial')
			);
			if (!obtained.length)
				throw new ValidationError(
					'A non-conformity needs evidence that was obtained. Missing evidence means no reasonable assurance, not a non-conformity.',
					{ finding_value_id: 'Cite received evidence' }
				);
		}
	},
	search: (row) => ({ rationale: row.rationale as string | null }),
	label: (row) => `Finding${row.status === 'approved' ? ' (conclusion)' : ''}`,
	refLine: (row) => `Finding · ${row.status}`
});

// ---- The card for one assessment unit

export interface UnitCard {
	unitId: string;
	requirementId: string;
	refCode: string;
	sourceCode: string;
	title: string;
	text: string | null;
	scopeId: string | null;
	scopeName: string;
	/** Excluded from the audit scope, with the reason (#201); null while in scope. */
	excludedReason: string | null;
	/** An exclusion AI proposed, for a person to accept. */
	proposedExclusionReason: string | null;
	criticality: Criticality;
	evidence: (Pick<EvidenceItem, 'id' | 'refCode' | 'eventId' | 'text' | 'status' | 'kind' | 'criticality'> & {
		/** The event it was planned at (#182), and that event's evidence ID (ITV, OBV, SYS). */
		eventTitle: string | null;
		eventCode: string | null;
		links: {
			sufficiency: string;
			status: string;
			artifactId: string;
			artifactTitle: string;
			artifactCode: string | null;
			locator: string | null;
			excerpt: string | null;
		}[];
	})[];
	evidenceSummary: {
		total: number;
		received: number;
		partial: number;
		promised: number;
		missing: number;
		planned: number;
		contradicts: number;
	};
	internalRules: { id: string; refCode: string; title: string; coverage: string | null }[];
	suspectedIssues: Pick<Note, 'id' | 'text' | 'at'>[];
	/** Suspected issues a person closed as false positives (#127), with the reason. */
	dismissedIssues: Pick<Note, 'id' | 'text' | 'resolutionReason' | 'resolvedBy'>[];
	/**
	 * The notes it rests on (#206): notes and promises from any event that mention the requirement, directly
	 * or through its planned evidence, oldest first.
	 */
	notes: { id: string; text: string; at: Date; type: string; eventId: string; eventTitle: string | null }[];
	finding: Finding | null;
}

/** How soon to act (#163): a scale of its own beside the grade. */
export const PRIORITIES = ['high', 'medium', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];

/**
 * The priority to propose for a finding (#163): high for a major non-conformity or a high-criticality
 * requirement, low for an opportunity for improvement on a low-criticality one, otherwise medium. None
 * for a conformity or Not verified.
 */
export function suggestedPriority(
	valueCode: string | null | undefined,
	criticality: string
): Priority | null {
	if (!valueCode || ['na', 'c', 'cp', 'cn'].includes(valueCode)) return null;
	if (valueCode === 'major' || criticality === 'high') return 'high';
	if (valueCode === 'ofi' && criticality === 'low') return 'low';
	return 'medium';
}

export interface Finding {
	id: string;
	unitId: string;
	value: FindingValue | null;
	rationale: string | null;
	evidenceItemIds: string[];
	/** Why a Not verified finding could not be verified (#162). */
	limitationIds: string[];
	/** F-01, F-02, … (#163). */
	refCode: string | null;
	/** The fact found (#163). */
	statement: string | null;
	/** Advice, kept apart from the fact (#163). */
	recommendation: string | null;
	/** How soon to act (#163); null until set. */
	priority: Priority | null;
	confidence: string | null;
	status: 'proposed' | 'draft' | 'approved';
	approvedBy: string | null;
	approvedByName: string | null;
	approvedAt: Date | null;
	approvedVersion: number | null;
	/** What AI drafted for an empty statement (#194), for a person to accept. */
	proposedStatement: string | null;
	/** With a proposed statement for a statement that gives advice (#236): the recommendation it moves to. */
	proposedRecommendation: string | null;
	/** The limitations AI proposed for a Not verified finding that names none (#194). */
	proposedLimitationIds: string[];
	/** AI's redraft of the approved finding from evidence added after it (#206), for a person to accept. */
	proposedRevision: Revision | null;
	version: number;
}

/** A redraft of an approved finding (#206): what the finding would become. */
export interface Revision {
	findingValueId: string;
	rationale: string | null;
	statement: string | null;
	recommendation: string | null;
	priority: Priority | null;
	evidenceItemIds: string[];
	limitationIds: string[];
	confidence: string | null;
}

/** A redraft as stored (JSON), checked; null clears it. */
function cleanRevision(value: unknown): string | null {
	if (value == null || value === '') return null;
	const r = (typeof value === 'string' ? JSON.parse(value) : value) as Partial<Revision>;
	if (!r || typeof r !== 'object' || !str(r.findingValueId))
		throw new ValidationError('A redraft names the finding value it proposes.');
	const text = (x: unknown, label: string) => {
		const t = str(x);
		if (t.length > 5000) throw new ValidationError(`Keep the ${label} under 5,000 characters.`);
		return t || null;
	};
	const priority = (str(r.priority).toLowerCase() || null) as Priority | null;
	if (priority && !(PRIORITIES as readonly string[]).includes(priority))
		throw new ValidationError('Priority is high, medium or low.');
	const confidence = str(r.confidence) || null;
	if (confidence && !(CONFIDENCE as readonly string[]).includes(confidence))
		throw new ValidationError('Confidence is high, medium or low.');
	return JSON.stringify({
		findingValueId: str(r.findingValueId),
		rationale: text(r.rationale, 'rationale'),
		statement: text(r.statement, 'statement'),
		recommendation: text(r.recommendation, 'recommendation'),
		priority,
		evidenceItemIds: idList(r.evidenceItemIds),
		limitationIds: idList(r.limitationIds),
		confidence
	} satisfies Revision);
}

function revisionOf(value: unknown): Revision | null {
	if (!value) return null;
	try {
		return JSON.parse(String(value)) as Revision;
	} catch {
		return null;
	}
}

function toFinding(app: AppDatabase, r: Row, scale: FindingValue[]): Finding {
	const approvedBy = (r.approved_by as string | null) ?? null;
	const name = approvedBy
		? (
				app.sqlite.prepare('SELECT name FROM "user" WHERE id = ?').get(approvedBy) as
					{ name: string } | undefined
			)?.name
		: null;
	return {
		id: String(r.id),
		unitId: String(r.assessment_unit_id),
		value: scale.find((v) => v.id === r.finding_value_id) ?? null,
		rationale: (r.rationale as string | null) ?? null,
		evidenceItemIds: idList(r.evidence_item_ids),
		limitationIds: idList(r.limitation_ids),
		refCode: (r.ref_code as string | null) ?? null,
		statement: (r.statement as string | null) ?? null,
		recommendation: (r.recommendation as string | null) ?? null,
		priority: (r.priority as Priority | null) ?? null,
		confidence: (r.confidence as string | null) ?? null,
		status: r.status as Finding['status'],
		approvedBy,
		approvedByName: name ?? null,
		approvedAt: r.approved_at ? new Date(Number(r.approved_at)) : null,
		approvedVersion: r.approved_version == null ? null : Number(r.approved_version),
		proposedStatement: (r.proposed_statement as string | null) ?? null,
		proposedRecommendation: (r.proposed_recommendation as string | null) ?? null,
		proposedLimitationIds: idList(r.proposed_limitation_ids),
		proposedRevision: revisionOf(r.proposed_revision),
		version: Number(r.current_version)
	};
}

export function listFindings(app: AppDatabase, engagementId: string): Finding[] {
	const scale = findingScaleOf(app, engagementId);
	return (
		app.sqlite
			.prepare('SELECT * FROM finding WHERE engagement_id = ? AND deleted = 0')
			.all(engagementId) as Row[]
	).map((r) => toFinding(app, r, scale));
}

/**
 * Builds Findings cards. Everything the cards share (selection, evidence, links, internal rules,
 * findings, suspected issues) is read once per engagement, so a card costs no further queries.
 */
function cardBuilder(app: AppDatabase, engagementId: string): (u: AssessmentUnit) => UnitCard {
	const e = getEngagement(app, engagementId);
	const selected = new Map(listSelected(app, e.id).map((s) => [s.requirementId, s]));
	const crit = criticalityOf(app, e.id);
	// Each list is read once and shared with the issue index (#77): listInternal alone is the slowest read.
	const allEvidence = listEvidence(app, e.id);
	const allInternal = listInternal(app, e.id);
	const evidence = allEvidence.filter((x) => !x.proposed);
	const links = listLinks(app, e.id);
	// Where each piece of planned evidence was gathered (#182), cheaply: the card list has a time budget.
	const events = new Map(
		(
			app.sqlite
				.prepare('SELECT id, title, register_code FROM event WHERE engagement_id = ? AND deleted = 0')
				.all(e.id) as { id: string; title: string; register_code: string | null }[]
		).map((r) => [r.id, r])
	);
	const internal = allInternal.filter((r) => r.status === 'confirmed');
	const findings = new Map(listFindings(app, e.id).map((f) => [f.unitId, f]));
	const { open: issuesOf, falsePositives: dismissedOf } = issueIndexes(app, e.id, {
		evidence: allEvidence,
		internal: allInternal
	});
	// The notes each requirement rests on (#206), by what they mention.
	const evidenceReqs = new Map(allEvidence.map((x) => [x.id, x.requirementIds]));
	const notesBy = new Map<string, Note[]>();
	for (const n of listNotes(app, e.id)) {
		if (n.type === 'issue') continue;
		const reqs = new Set<string>();
		for (const m of n.mentions) {
			if (m.type === 'requirement') reqs.add(m.id);
			else if (m.type === 'evidence_item') for (const r of evidenceReqs.get(m.id) ?? []) reqs.add(r);
		}
		for (const r of reqs) notesBy.set(r, [...(notesBy.get(r) ?? []), n]);
	}
	return (u) => {
		const s = selected.get(u.requirementId)!;
		const items = evidence.filter(
			(x) =>
				x.requirementIds.includes(u.requirementId) && (!x.scopeId || !u.scopeId || x.scopeId === u.scopeId)
		);
		const withLinks = items.map((x) => ({
			id: x.id,
			refCode: x.refCode,
			eventId: x.eventId,
			eventTitle: events.get(x.eventId)?.title ?? null,
			eventCode: events.get(x.eventId)?.register_code ?? null,
			text: x.text,
			status: x.status,
			kind: x.kind,
			criticality: x.criticality,
			links: links
				.filter((l) => l.evidenceItemId === x.id)
				.map((l) => ({
					sufficiency: l.sufficiency,
					status: l.status,
					artifactId: l.artifactId,
					artifactTitle: l.artifactTitle,
					artifactCode: l.artifactCode,
					locator: l.locator,
					excerpt: l.excerpt
				}))
		}));
		const count = (st: string) => items.filter((x) => x.status === st).length;
		return {
			unitId: u.id,
			requirementId: u.requirementId,
			refCode: u.refCode,
			sourceCode: s.sourceCode,
			title: s.pinned.title,
			text: s.pinned.text,
			scopeId: u.scopeId,
			scopeName: u.scopeName,
			excludedReason: u.excludedReason,
			proposedExclusionReason: u.proposedExclusionReason,
			criticality: crit.get(u.requirementId)?.level ?? 'medium',
			evidence: withLinks,
			evidenceSummary: {
				total: items.length,
				received: count('received'),
				partial: count('partial'),
				promised: count('promised'),
				missing: count('missing'),
				planned: count('planned'),
				contradicts: withLinks.filter((x) =>
					x.links.some((l) => l.status === 'confirmed' && l.sufficiency === 'contradicts')
				).length
			},
			internalRules: internal
				.filter((r) => r.implements.some((l) => l.other.id === u.requirementId && l.status === 'confirmed'))
				.map((r) => ({
					id: r.id,
					refCode: r.refCode,
					title: r.title,
					coverage: r.implements.find((l) => l.other.id === u.requirementId)?.coverage ?? null
				})),
			suspectedIssues: issuesOf(u.requirementId).map((n) => ({
				id: n.id,
				text: n.text,
				at: n.at
			})),
			dismissedIssues: dismissedOf(u.requirementId).map((n) => ({
				id: n.id,
				text: n.text,
				resolutionReason: n.resolutionReason,
				resolvedBy: n.resolvedBy
			})),
			notes: (notesBy.get(u.requirementId) ?? []).map((n) => ({
				id: n.id,
				text: n.text,
				at: n.at,
				type: n.type,
				eventId: n.eventId,
				eventTitle: events.get(n.eventId)?.title ?? null
			})),
			finding: findings.get(u.id) ?? null
		};
	};
}

/** Everything the Findings card shows for each assessment unit, in selection order. */
export function unitCards(app: AppDatabase, engagementId: string): UnitCard[] {
	const units = listAssessmentUnits(app, engagementId);
	if (units.length === 0) return [];
	return units.map(cardBuilder(app, engagementId));
}

export function unitCard(app: AppDatabase, engagementId: string, unitId: string): UnitCard {
	const u = listAssessmentUnits(app, engagementId).find((x) => x.id === unitId);
	if (!u) throw new NotFoundError('Assessment unit not found');
	return cardBuilder(app, engagementId)(u);
}

/** A unit near another one, with its finding in short: what AI must not repeat. */
export interface RelatedUnit {
	unitId: string;
	refCode: string;
	title: string;
	finding: {
		refCode: string | null;
		value: string | null;
		status: Finding['status'];
		statement: string | null;
	} | null;
}

/**
 * The units around one unit, in the same scope, so a finding stays on its own requirement and does not
 * retell the others: the heading it sits under, the sub-requirements it heads (by the library's parent
 * link, or by reference, 7 over 7.1), and other units whose findings rely on the same evidence.
 */
export function relatedUnits(
	app: AppDatabase,
	engagementId: string,
	unitId: string,
	/** The unit's planned evidence, which the caller usually has already. */
	ownEvidenceIds: string[] = []
): { parent: RelatedUnit | null; children: RelatedUnit[]; sameEvidence: RelatedUnit[] } {
	const units = listAssessmentUnits(app, engagementId);
	const self = units.find((u) => u.id === unitId);
	if (!self) throw new NotFoundError('Assessment unit not found');
	const peers = units.filter((u) => u.id !== unitId && u.scopeId === self.scopeId && !u.excludedReason);
	const ids = [self, ...peers].map((u) => u.requirementId);
	const reqs = new Map(
		(
			app.sqlite
				.prepare(
					`SELECT id, source_id, parent_id FROM requirement WHERE id IN (${ids.map(() => '?').join(',')})`
				)
				.all(...ids) as { id: string; source_id: string; parent_id: string | null }[]
		).map((r) => [r.id, r])
	);
	const me = reqs.get(self.requirementId);
	const sameSource = (u: AssessmentUnit) => reqs.get(u.requirementId)?.source_id === me?.source_id;
	const under = (ref: string, head: string) => ref.startsWith(`${head}.`) || ref.startsWith(`${head}(`);
	const findings = new Map(listFindings(app, engagementId).map((f) => [f.unitId, f]));
	const short = (u: AssessmentUnit): RelatedUnit => {
		const f = findings.get(u.id);
		return {
			unitId: u.id,
			refCode: u.refCode,
			title: u.title,
			finding: f
				? {
						refCode: f.refCode,
						value: f.value?.code ?? null,
						status: f.status,
						statement: f.statement && f.statement.length > 300 ? `${f.statement.slice(0, 300)}…` : f.statement
					}
				: null
		};
	};
	const parentUnit =
		peers.find((u) => u.requirementId === me?.parent_id) ??
		peers
			.filter((u) => sameSource(u) && under(self.refCode, u.refCode))
			.sort((a, b) => b.refCode.length - a.refCode.length)[0];
	const children = peers.filter(
		(u) =>
			reqs.get(u.requirementId)?.parent_id === self.requirementId ||
			(sameSource(u) && under(u.refCode, self.refCode))
	);
	const near = new Set([parentUnit?.id, ...children.map((u) => u.id)]);
	const mine = new Set(findings.get(unitId)?.evidenceItemIds ?? []);
	const evidenceIds = new Set([...mine, ...ownEvidenceIds]);
	const sameEvidence = peers.filter(
		(u) => !near.has(u.id) && (findings.get(u.id)?.evidenceItemIds ?? []).some((x) => evidenceIds.has(x))
	);
	return {
		parent: parentUnit ? short(parentUnit) : null,
		children: children.slice(0, 40).map(short),
		sameEvidence: sameEvidence.slice(0, 12).map(short)
	};
}

// ---- Commands

export interface FindingInput {
	findingValueId?: string | null;
	rationale?: string | null;
	evidenceItemIds?: string[];
	/** Limitation ids (#162), for a Not verified finding. */
	limitationIds?: string[];
	statement?: string | null;
	recommendation?: string | null;
	priority?: string | null;
	confidence?: string | null;
}

const toRow = (input: FindingInput): Row => {
	const out: Row = {};
	if (input.findingValueId !== undefined) out.finding_value_id = input.findingValueId;
	if (input.rationale !== undefined) out.rationale = input.rationale;
	if (input.evidenceItemIds !== undefined) out.evidence_item_ids = JSON.stringify(input.evidenceItemIds);
	if (input.limitationIds !== undefined) out.limitation_ids = JSON.stringify(input.limitationIds);
	if (input.statement !== undefined) out.statement = input.statement;
	if (input.recommendation !== undefined) out.recommendation = input.recommendation;
	if (input.priority !== undefined) out.priority = input.priority;
	if (input.confidence !== undefined) out.confidence = input.confidence;
	return out;
};

function findingOfUnit(app: AppDatabase, engagementId: string, unitId: string): Finding | null {
	return listFindings(app, engagementId).find((f) => f.unitId === unitId) ?? null;
}

function findingById(app: AppDatabase, engagementId: string, id: string): Finding {
	const f = listFindings(app, engagementId).find((x) => x.id === id);
	if (!f) throw new NotFoundError('Finding not found');
	return f;
}

/** A person saves the finding as a draft (creating it, or taking over a proposal). */
export function saveDraft(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	unitId: string,
	input: FindingInput,
	baseVersion?: number
): Finding {
	const existing = findingOfUnit(app, engagementId, unitId);
	if (existing) {
		updateEntity(app, actor, findingDefinition, existing.id, baseVersion ?? existing.version, {
			...toRow(input),
			status: 'draft'
		});
		return findingById(app, engagementId, existing.id);
	}
	const row = createEntity(app, actor, findingDefinition, {
		engagement_id: engagementId,
		assessment_unit_id: unitId,
		...toRow(input),
		status: 'draft'
	}).row;
	return findingById(app, engagementId, String(row.id));
}

/**
 * AI proposes a finding for a unit. A suspected issue on the requirement blocks proposing conformity;
 * an approved finding is locked.
 */
/**
 * Values that may be proposed while a suspected issue is open: no reasonable assurance, and an
 * observation or opportunity for improvement (#145), which record a concern without calling it a breach.
 */
const OPEN_ISSUE_VALUES = new Set(['na', 'obs', 'ofi']);

export function proposeFinding(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	unitId: string,
	input: FindingInput
): Finding {
	const card = unitCard(app, engagementId, unitId);
	const scale = findingScaleOf(app, engagementId);
	const value = input.findingValueId ? scale.find((v) => v.id === input.findingValueId) : null;
	// The guard is for AI choosing a value. When the auditor chose it (Reword with AI saves their choice as
	// their draft first, #183), AI writes the rationale for that value, suspected issue or not.
	const auditorChose = card.finding?.status === 'draft' && !!value && card.finding.value?.id === value.id;
	if (
		value &&
		!value.isNonconformity &&
		!OPEN_ISSUE_VALUES.has(value.code) &&
		card.suspectedIssues.length &&
		!auditorChose
	)
		throw new ValidationError(
			`A suspected issue is recorded for ${card.refCode}: "${card.suspectedIssues[0]!.text}". Conformity cannot be proposed while it is open; propose an observation, another value, or leave it to the auditor.`
		);
	const existing = card.finding;
	// An approved finding stays as it is (#206): the proposal waits beside it as a redraft.
	if (existing?.status === 'approved') {
		if (!value)
			throw new ValidationError(
				'This finding is approved and locked; a redraft names the finding value it proposes.'
			);
		updateEntity(
			app,
			actor,
			findingDefinition,
			existing.id,
			existing.version,
			{
				proposed_revision: {
					findingValueId: value.id,
					rationale: input.rationale ?? existing.rationale,
					statement: input.statement !== undefined ? input.statement : existing.statement,
					recommendation: input.recommendation !== undefined ? input.recommendation : existing.recommendation,
					priority: (input.priority !== undefined ? input.priority : existing.priority) as Priority | null,
					evidenceItemIds: input.evidenceItemIds ?? existing.evidenceItemIds,
					limitationIds: value.code === 'na' ? (input.limitationIds ?? existing.limitationIds) : [],
					confidence: input.confidence ?? existing.confidence
				} satisfies Revision
			},
			'Redraft proposed'
		);
		return findingById(app, engagementId, existing.id);
	}
	if (existing) {
		updateEntity(app, actor, findingDefinition, existing.id, existing.version, {
			...toRow(input),
			status: 'proposed'
		});
		return findingById(app, engagementId, existing.id);
	}
	const row = createEntity(app, actor, findingDefinition, {
		engagement_id: engagementId,
		assessment_unit_id: unitId,
		...toRow(input),
		status: 'proposed'
	}).row;
	return findingById(app, engagementId, String(row.id));
}

export function acceptProposal(app: AppDatabase, actor: Actor, engagementId: string, id: string): Finding {
	requireHuman(actor, 'Accepting a proposed finding');
	const f = findingById(app, engagementId, id);
	if (f.status !== 'proposed') return f;
	updateEntity(
		app,
		actor,
		findingDefinition,
		id,
		f.version,
		{ status: 'draft' },
		'Proposal accepted as draft'
	);
	return findingById(app, engagementId, id);
}

export function rejectProposal(app: AppDatabase, actor: Actor, engagementId: string, id: string): void {
	const f = findingById(app, engagementId, id);
	if (f.status !== 'proposed') throw new ValidationError('Only a proposed finding can be rejected.');
	deleteEntity(app, actor, findingDefinition, id, f.version, 'Proposal rejected');
}

/** Approve: the finding becomes a conclusion, locked. People only, in the app; never through MCP. */
export function approveFinding(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	baseVersion?: number
): Finding {
	requireHuman(actor, 'Approving a finding');
	if (actor.channel !== 'ui') throw new ForbiddenError('Approving a finding is done in the app.');
	return app.sqlite.transaction(() => approveIn(app, actor, engagementId, id, baseVersion))();
}

function approveIn(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	baseVersion?: number
): Finding {
	let f = findingById(app, engagementId, id);
	if (f.status === 'approved') return f;
	if (f.status === 'proposed')
		throw new ValidationError('Accept the proposal as a draft and review it before approving.');
	// Not verified is a status with a reason (#162): without a limitation, one is made from the finding.
	if (f.value?.code === 'na' && !f.limitationIds.length) {
		if (baseVersion !== undefined && baseVersion !== f.version)
			throw new ValidationError('The finding changed meanwhile. Reload to see the newest version.');
		const card = unitCard(app, engagementId, f.unitId);
		const l = addLimitation(app, actor, engagementId, {
			text: `${card.refCode} ${card.title}${getEngagement(app, engagementId).scopeMode === 'multiple' ? `, ${card.scopeName}` : ''}: not verified.`,
			reason: f.rationale ?? 'The evidence needed was not obtained.'
		});
		updateEntity(
			app,
			actor,
			findingDefinition,
			id,
			f.version,
			{ limitation_ids: [l.id] },
			`Limitation ${l.refCode} named`
		);
		f = findingById(app, engagementId, id);
		baseVersion = f.version;
	}
	updateEntity(
		app,
		actor,
		findingDefinition,
		id,
		baseVersion ?? f.version,
		{
			status: 'approved',
			approved_by: actor.userId,
			approved_at: Date.now(),
			approved_version: (baseVersion ?? f.version) + 1
		},
		'Approved'
	);
	return findingById(app, engagementId, id);
}

/** Line ends as a browser sends them (CRLF) or as stored: the same text either way. */
const sameText = (a: string | null | undefined, b: string | null | undefined) =>
	(a ?? '').replace(/\r\n/g, '\n').trim() === (b ?? '').replace(/\r\n/g, '\n').trim();

/** Whether the card's form says something other than the stored finding (value, rationale, evidence). */
function differsFrom(f: Finding, input: FindingInput): boolean {
	if (input.findingValueId !== undefined && (input.findingValueId || null) !== (f.value?.id ?? null))
		return true;
	if (input.rationale !== undefined && !sameText(input.rationale, f.rationale)) return true;
	if (input.statement !== undefined && !sameText(input.statement, f.statement)) return true;
	if (input.recommendation !== undefined && !sameText(input.recommendation, f.recommendation)) return true;
	if (input.priority !== undefined && (input.priority || null) !== f.priority) return true;
	if (input.evidenceItemIds !== undefined) {
		const a = [...new Set(input.evidenceItemIds)].sort().join(',');
		const b = [...new Set(f.evidenceItemIds)].sort().join(',');
		if (a !== b) return true;
	}
	return false;
}

/**
 * Approve what the card shows, in one step (#155). Changes on the card are saved first as the person's
 * draft; an unchanged AI proposal is accepted as it is. Either way the history keeps both steps. A
 * person's action in the app only, as every approval.
 */
export function saveAndApprove(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	unitId: string,
	input: FindingInput,
	baseVersion?: number
): Finding {
	requireHuman(actor, 'Approving a finding');
	if (actor.channel !== 'ui') throw new ForbiddenError('Approving a finding is done in the app.');
	return app.sqlite.transaction(() => {
		const f = findingOfUnit(app, engagementId, unitId);
		if (f?.status === 'approved')
			throw new ValidationError('This finding is approved and locked. Reopen it to change it.');
		const value = input.findingValueId !== undefined ? input.findingValueId : (f?.value?.id ?? null);
		if (!value) throw new ValidationError('Choose a finding value before approving.');
		let current: Finding;
		if (!f || differsFrom(f, input))
			current = saveDraft(app, actor, engagementId, unitId, input, baseVersion);
		else if (f.status === 'proposed') {
			if (baseVersion !== undefined && baseVersion !== f.version)
				throw new ValidationError('The finding changed meanwhile. Reload to see the newest version.');
			current = acceptProposal(app, actor, engagementId, f.id);
		} else current = f;
		return approveFinding(app, actor, engagementId, current.id);
	})();
}

export function reopenFinding(app: AppDatabase, actor: Actor, engagementId: string, id: string): Finding {
	requireHuman(actor, 'Reopening a conclusion');
	const f = findingById(app, engagementId, id);
	if (f.status !== 'approved') return f;
	updateEntity(
		app,
		actor,
		findingDefinition,
		id,
		f.version,
		{ status: 'draft', approved_by: null, approved_at: null, approved_version: null },
		'Reopened'
	);
	return findingById(app, engagementId, id);
}

/**
 * Accept AI's redraft of an approved finding (#206) and approve it again, in one step: the finding is
 * reopened, takes the redraft (with the person's edits to the statement or rationale), and is approved.
 * The history keeps each step. People only, in the app, as every approval.
 */
export function acceptRevision(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	/** The auditor's own conclusion (#208): AI's redraft is where it starts, not what it must be. */
	edits: { statement?: string | null; rationale?: string | null; findingValueId?: string } = {}
): Finding {
	requireHuman(actor, 'Accepting a redraft');
	if (actor.channel !== 'ui') throw new ForbiddenError('Approving a finding is done in the app.');
	return app.sqlite.transaction(() => {
		let f = findingById(app, engagementId, id);
		const r = f.proposedRevision;
		if (!r) throw new ValidationError('No redraft waits on this finding.');
		if (f.status === 'approved') f = reopenFinding(app, actor, engagementId, id);
		const statement = edits.statement !== undefined ? str(edits.statement) || null : r.statement;
		const rationale = edits.rationale !== undefined ? str(edits.rationale) || null : r.rationale;
		const valueId = edits.findingValueId || r.findingValueId;
		if (!findingScaleOf(app, engagementId).some((v) => v.id === valueId))
			throw new ValidationError('Choose a value of the engagement’s scale.', { finding_value_id: 'Unknown' });
		updateEntity(
			app,
			actor,
			findingDefinition,
			id,
			f.version,
			{
				finding_value_id: valueId,
				rationale,
				statement,
				recommendation: r.recommendation,
				priority: r.priority,
				evidence_item_ids: r.evidenceItemIds,
				limitation_ids: r.limitationIds,
				confidence: r.confidence,
				proposed_revision: null,
				proposed_statement: null,
				proposed_recommendation: null,
				proposed_limitation_ids: null,
				status: 'draft'
			},
			'Redraft accepted'
		);
		return approveIn(app, actor, engagementId, id);
	})();
}

/** Reject AI's redraft (#206): the approved finding stays as it is. People only. */
export function rejectRevision(app: AppDatabase, actor: Actor, engagementId: string, id: string): Finding {
	requireHuman(actor, 'Rejecting a redraft');
	const f = findingById(app, engagementId, id);
	if (!f.proposedRevision) throw new ValidationError('No redraft waits on this finding.');
	updateEntity(app, actor, findingDefinition, id, f.version, { proposed_revision: null }, 'Redraft rejected');
	return findingById(app, engagementId, id);
}

/**
 * Approve the findings the auditor selected (#151): drafts with a value. Proposals, findings without a
 * value and conclusions are skipped with the reason; each approval is its own write.
 */
export function approveFindings(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	ids: string[],
	/** Approve AI proposals too, accepting each first (#155); otherwise they are skipped. */
	options: { acceptProposals?: boolean } = {}
): { done: number; skipped: { id: string; reason: string }[] } {
	requireHuman(actor, 'Approving findings');
	const unique = [...new Set(ids.filter(Boolean))];
	if (unique.length === 0) throw new ValidationError('Select at least one finding.');
	const all = new Map(listFindings(app, engagementId).map((f) => [f.id, f]));
	const result = { done: 0, skipped: [] as { id: string; reason: string }[] };
	for (const id of unique) {
		const f = all.get(id);
		const reason = !f
			? 'not found.'
			: f.status === 'approved'
				? 'already approved.'
				: f.status === 'proposed' && !options.acceptProposals
					? 'proposed by AI: accept it as a draft first.'
					: !f.value
						? 'no finding value.'
						: null;
		if (reason) {
			result.skipped.push({ id, reason });
			continue;
		}
		app.sqlite.transaction(() => {
			if (f!.status === 'proposed') acceptProposal(app, actor, engagementId, id);
			approveFinding(app, actor, engagementId, id);
		})();
		result.done++;
	}
	return result;
}

export function approveAllDrafts(app: AppDatabase, actor: Actor, engagementId: string): number {
	requireHuman(actor, 'Approving findings');
	return app.sqlite.transaction(() => {
		const drafts = listFindings(app, engagementId).filter((f) => f.status === 'draft' && f.value);
		for (const f of drafts) approveFinding(app, actor, engagementId, f.id);
		return drafts.length;
	})();
}

// ---- Gaps in findings, filled from the checks before sending the report (#194)

/** A statement that gives advice is a gap too (#236): the advice belongs in the recommendation. */
export type FindingGap = 'statement' | 'limitations' | 'advice';

/** Values that need no statement in the report: conformities and Not verified. */
const NO_STATEMENT = new Set(['c', 'cp', 'cn', 'na']);

/** What a finding with a value still lacks for the report: a statement, or a Not verified one's limitation. */
export function gapsOf(f: Finding): FindingGap[] {
	if (!f.value || f.status === 'proposed') return [];
	const out: FindingGap[] = [];
	if (!NO_STATEMENT.has(f.value.code) && !f.statement) out.push('statement');
	if (f.value.code === 'na' && !f.limitationIds.length) out.push('limitations');
	if (f.statement && ADVICE.test(f.statement)) out.push('advice');
	return out;
}

/** A finding named by its id or its F code, within the engagement. */
export function resolveFinding(app: AppDatabase, engagementId: string, ref: string): Finding {
	const v = str(ref);
	const f = listFindings(app, engagementId).find((x) => x.id === v || x.refCode === v.toUpperCase());
	if (!f) throw new NotFoundError(`No finding ${v} in this engagement.`);
	return f;
}

/**
 * A person fills a gap: the statement of a finding that has none, or the limitations of a Not verified
 * one that names none. An approved finding stays approved; the history says it was added after approval.
 */
export function fillFindingGap(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	input: { statement?: string | null; limitationIds?: string[] }
): Finding {
	requireHuman(actor, 'Completing a finding');
	const f = findingById(app, engagementId, id);
	if (f.status === 'proposed')
		throw new ValidationError('Accept the proposed finding as a draft first, then complete it.');
	const data: Record<string, unknown> = {};
	if (input.statement !== undefined) {
		const t = str(input.statement);
		if (!t) throw new ValidationError('Write the statement.', { statement: 'Required' });
		if (f.status === 'approved' && f.statement)
			throw new ValidationError(`${f.refCode} has a statement already. Reopen it to change it.`);
		data.statement = t;
		if (f.proposedStatement) data.proposed_statement = null;
	}
	if (input.limitationIds !== undefined) {
		const ids = [...new Set(input.limitationIds.filter(Boolean))];
		if (!ids.length) throw new ValidationError('Choose a limitation.', { limitation_ids: 'Required' });
		if (f.value?.code !== 'na')
			throw new ValidationError(`${f.refCode} is not Not verified, so it names no limitation.`);
		if (f.status === 'approved' && f.limitationIds.length)
			throw new ValidationError(`${f.refCode} names a limitation already. Reopen it to change it.`);
		data.limitation_ids = ids;
		if (f.proposedLimitationIds.length) data.proposed_limitation_ids = null;
	}
	if (!Object.keys(data).length) return f;
	const after = f.status === 'approved' ? ' after approval' : '';
	updateEntity(
		app,
		actor,
		findingDefinition,
		f.id,
		f.version,
		data,
		input.statement !== undefined ? `Statement added${after}` : `Limitation named${after}`
	);
	return findingById(app, engagementId, f.id);
}

/**
 * Propose what fills a gap (#194): AI drafts the statement, or names the limitations, of a finding that
 * lacks them. It waits on the finding for a person; the finding itself does not change.
 */
export function proposeFindingGap(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	ref: string,
	input: { statement?: string | null; recommendation?: string | null; limitationIds?: string[] }
): Finding {
	const f = resolveFinding(app, engagementId, ref);
	const gaps = gapsOf(f);
	const data: Record<string, unknown> = {};
	if (input.statement !== undefined && gaps.includes('advice')) {
		// The statement without its advice, and the recommendation the advice moves to (#236).
		const t = str(input.statement);
		if (!t) throw new ValidationError('Write the statement.');
		const word = adviceWord(t);
		if (word)
			throw new ValidationError(
				`The statement still gives advice (“${word}”). State the fact only; put the advice in the recommendation.`
			);
		data.proposed_statement = t;
		data.proposed_recommendation = str(input.recommendation) || null;
	} else if (input.statement !== undefined) {
		if (!gaps.includes('statement'))
			throw new ValidationError(`${f.refCode} needs no statement: it has one, or its grade needs none.`);
		const t = str(input.statement);
		if (!t) throw new ValidationError('Write the statement.');
		data.proposed_statement = t;
	}
	if (input.limitationIds !== undefined) {
		if (!gaps.includes('limitations'))
			throw new ValidationError(`${f.refCode} needs no limitation: it names one, or it is not Not verified.`);
		if (!input.limitationIds.length) throw new ValidationError('Name at least one limitation.');
		data.proposed_limitation_ids = input.limitationIds;
	}
	if (!Object.keys(data).length) throw new ValidationError('Propose a statement or limitations.');
	updateEntity(app, actor, findingDefinition, f.id, f.version, data, 'Proposed to complete it');
	return findingById(app, engagementId, f.id);
}

/** Accept or reject what was proposed for a gap. People only. */
export function reviewFindingGap(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	gap: FindingGap,
	verdict: 'accept' | 'reject'
): Finding {
	requireHuman(actor, 'Reviewing a proposal');
	const f = findingById(app, engagementId, id);
	if (gap === 'advice') {
		if (!f.proposedStatement || !gapsOf(f).includes('advice'))
			throw new ValidationError('Nothing proposed to review.');
		if (verdict === 'accept')
			return separateAdvice(app, actor, engagementId, id, {
				statement: f.proposedStatement,
				recommendation: f.proposedRecommendation
			});
		updateEntity(
			app,
			actor,
			findingDefinition,
			f.id,
			f.version,
			{ proposed_statement: null, proposed_recommendation: null },
			'Proposal rejected'
		);
		return findingById(app, engagementId, f.id);
	}
	const proposed = gap === 'statement' ? f.proposedStatement : f.proposedLimitationIds;
	if (!proposed || (Array.isArray(proposed) && !proposed.length))
		throw new ValidationError('Nothing proposed to review.');
	if (verdict === 'accept') {
		// Accepting names the limitations, so AI's new ones are accepted with it.
		if (gap === 'limitations')
			for (const l of listLimitations(app, engagementId))
				if (l.proposed && f.proposedLimitationIds.includes(l.id))
					acceptLimitation(app, actor, engagementId, l.id);
		return fillFindingGap(
			app,
			actor,
			engagementId,
			id,
			gap === 'statement' ? { statement: f.proposedStatement } : { limitationIds: f.proposedLimitationIds }
		);
	}
	updateEntity(
		app,
		actor,
		findingDefinition,
		f.id,
		f.version,
		gap === 'statement' ? { proposed_statement: null } : { proposed_limitation_ids: null },
		'Proposal rejected'
	);
	return findingById(app, engagementId, f.id);
}

/** Accept every proposal for one kind of gap at once. People only. */
export function acceptAllFindingGaps(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	gap: FindingGap
): number {
	requireHuman(actor, 'Accepting proposals');
	return app.sqlite.transaction(() => {
		const open = listFindings(app, engagementId).filter((f) => hasGapProposal(f, gap));
		for (const f of open) reviewFindingGap(app, actor, engagementId, f.id, gap, 'accept');
		return open.length;
	})();
}

/** Whether AI's proposal for this gap waits on the finding. */
export function hasGapProposal(f: Finding, gap: FindingGap): boolean {
	if (gap === 'limitations') return f.proposedLimitationIds.length > 0;
	// A finding with a statement that gives advice has no statement gap, so the proposal is for the advice.
	return !!f.proposedStatement && gapsOf(f).includes(gap);
}

/**
 * A person moves the advice out of a finding's statement into its recommendation (#236). The statement
 * keeps the fact found; an approved finding stays approved, and its history says it changed after approval.
 */
export function separateAdvice(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	input: { statement: string | null; recommendation: string | null }
): Finding {
	requireHuman(actor, 'Completing a finding');
	const f = findingById(app, engagementId, id);
	if (!gapsOf(f).includes('advice'))
		throw new ValidationError(`${f.refCode}: its statement gives no advice to move.`);
	const statement = str(input.statement);
	if (!statement) throw new ValidationError('Write the statement.', { statement: 'Required' });
	const word = adviceWord(statement);
	if (word)
		throw new ValidationError(
			`The statement still gives advice (“${word}”). Keep the fact found; move the advice to the recommendation.`,
			{ statement: 'Gives advice' }
		);
	updateEntity(
		app,
		actor,
		findingDefinition,
		f.id,
		f.version,
		{
			statement,
			recommendation: str(input.recommendation) || null,
			...(f.proposedStatement ? { proposed_statement: null, proposed_recommendation: null } : {})
		},
		`Advice moved to the recommendation${f.status === 'approved' ? ' after approval' : ''}`
	);
	return findingById(app, engagementId, f.id);
}
