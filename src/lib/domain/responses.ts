import type { AppDatabase } from '#lib/db/client.ts';
import { engagementGuard, findingScaleOf, getEngagement, listMembers } from './engagements';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import { approveFinding, listFindings, reopenFinding, saveDraft, unitCards, type Finding } from './findings';
import { requireHuman } from './guards';
import { registerEntity } from './registry';
import { exportFindingsReport, reportChecks, type CapResponse, type FindingsFormat } from './reports';
import { isAdmin } from './users';
import {
	createEntity,
	deleteEntity,
	readRow,
	updateEntity,
	type Actor,
	type EntityDefinition,
	type Row
} from './write';

/**
 * The report is finished when the auditee has answered it (#166). v1.0 carries the corrective action
 * plan to fill in; the auditee's answers are recorded per non-conformity, a disputed grade is upheld or
 * changed with a reason, and the next version is issued with what changed.
 */

const str = (v: unknown) => (v == null ? '' : String(v)).trim();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max = 4000) => {
	const t = str(v);
	if (t.length > max) throw new ValidationError(`Keep it under ${max.toLocaleString('en-US')} characters.`);
	return t || null;
};

export const capResponseDefinition: EntityDefinition = registerEntity({
	type: 'cap_response',
	table: 'cap_response',
	columns: [
		'engagement_id',
		'finding_id',
		'decision',
		'dispute_reason',
		'correction',
		'root_cause',
		'action',
		'owner',
		'due_date',
		'received_on',
		'source_artifact_id',
		'dispute_outcome',
		'dispute_note',
		'proposed'
	],
	detailColumns: [
		'decision',
		'dispute_reason',
		'correction',
		'root_cause',
		'action',
		'owner',
		'due_date',
		'received_on',
		'dispute_outcome',
		'dispute_note'
	],
	fieldLabels: {
		decision: 'Accepted or disputed',
		dispute_reason: 'Why disputed',
		correction: 'Correction',
		root_cause: 'Root cause',
		action: 'Corrective action',
		owner: 'Owner',
		due_date: 'Due date',
		received_on: 'Received on',
		source_artifact_id: 'From the document',
		dispute_outcome: 'Grade after the dispute',
		dispute_note: 'Reason',
		proposed: 'Proposed'
	},
	formatValue(column, value) {
		if (column === 'decision') return value === 'disputed' ? 'Disputed' : 'Accepted';
		if (column === 'dispute_outcome')
			return value === 'changed' ? 'Changed' : value === 'upheld' ? 'Upheld' : '';
		if (column === 'deleted' || column === 'proposed') return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	engagementOf: (app, row) => engagementGuard(app, row.engagement_id),
	/** Read from a filled-in plan by AI, an answer waits for a person to accept it. */
	judgement: () => ({ column: 'proposed', proposed: 1 }),
	/** Whether a disputed grade stands is the auditor's call (#166). */
	humanOnly: ['dispute_outcome', 'dispute_note'],
	parse(input, existing) {
		const out: Row = {};
		if (!existing) {
			out.engagement_id = str(input.engagement_id);
			out.finding_id = str(input.finding_id);
		}
		if ('proposed' in input) out.proposed = input.proposed === true || Number(input.proposed) === 1 ? 1 : 0;
		else if (!existing) out.proposed = 0;
		if ('decision' in input || !existing) {
			const d = str(input.decision || 'accepted').toLowerCase();
			if (d !== 'accepted' && d !== 'disputed')
				throw new ValidationError('The auditee accepts or disputes the finding.', { decision: 'Invalid' });
			out.decision = d;
		}
		for (const col of [
			'dispute_reason',
			'correction',
			'root_cause',
			'action',
			'owner',
			'dispute_note'
		] as const)
			if (col in input) out[col] = text(input[col]);
		for (const col of ['due_date', 'received_on'] as const)
			if (col in input) {
				const d = str(input[col]);
				if (d && !DATE.test(d))
					throw new ValidationError('Give the date as YYYY-MM-DD.', { [col]: 'A date' });
				out[col] = d || null;
			}
		if ('source_artifact_id' in input) out.source_artifact_id = str(input.source_artifact_id) || null;
		if ('dispute_outcome' in input) {
			const o = str(input.dispute_outcome) || null;
			if (o && o !== 'upheld' && o !== 'changed')
				throw new ValidationError('The grade is upheld or changed.');
			out.dispute_outcome = o;
		}
		return out;
	},
	afterWrite(app, _actor, row) {
		if (Number(row.deleted) === 1) return;
		const f = listFindings(app, String(row.engagement_id)).find((x) => x.id === row.finding_id);
		if (!f) throw new ValidationError('Answer a finding of this engagement.');
		if (row.decision === 'disputed' && !row.dispute_reason)
			throw new ValidationError('Say why the auditee disputes it.', { dispute_reason: 'Required' });
		const other = app.sqlite
			.prepare('SELECT id FROM cap_response WHERE finding_id = ? AND deleted = 0 AND id <> ?')
			.get(row.finding_id, row.id);
		if (other) throw new ValidationError('This finding already has an answer; change that one.');
	},
	label: (row) => `Answer to a finding (${row.decision})`,
	refLine: () => 'Corrective action plan'
});

export interface Response {
	id: string;
	findingId: string;
	decision: 'accepted' | 'disputed';
	disputeReason: string | null;
	correction: string | null;
	rootCause: string | null;
	action: string | null;
	owner: string | null;
	dueDate: string | null;
	receivedOn: string | null;
	sourceArtifactId: string | null;
	disputeOutcome: 'upheld' | 'changed' | null;
	disputeNote: string | null;
	proposed: boolean;
	version: number;
}

function toResponse(r: Row): Response {
	const s = (k: string) => (r[k] as string | null) ?? null;
	return {
		id: String(r.id),
		findingId: String(r.finding_id),
		decision: r.decision === 'disputed' ? 'disputed' : 'accepted',
		disputeReason: s('dispute_reason'),
		correction: s('correction'),
		rootCause: s('root_cause'),
		action: s('action'),
		owner: s('owner'),
		dueDate: s('due_date'),
		receivedOn: s('received_on'),
		sourceArtifactId: s('source_artifact_id'),
		disputeOutcome: (s('dispute_outcome') as Response['disputeOutcome']) ?? null,
		disputeNote: s('dispute_note'),
		proposed: Number(r.proposed) === 1,
		version: Number(r.current_version)
	};
}

export function listResponses(app: AppDatabase, engagementId: string): Response[] {
	return (
		app.sqlite
			.prepare('SELECT * FROM cap_response WHERE engagement_id = ? AND deleted = 0 ORDER BY created_at')
			.all(engagementId) as Row[]
	).map(toResponse);
}

export interface ResponseInput {
	decision?: string;
	dispute_reason?: string | null;
	correction?: string | null;
	root_cause?: string | null;
	action?: string | null;
	owner?: string | null;
	due_date?: string | null;
	received_on?: string | null;
	source_artifact_id?: string | null;
}

/** The non-conformities the auditee answers: approved findings whose value is a non-conformity. */
export function answerable(app: AppDatabase, engagementId: string): Finding[] {
	return listFindings(app, engagementId).filter((f) => f.status === 'approved' && f.value?.isNonconformity);
}

/** A finding named by its id or its F code, within the engagement. */
export function resolveFinding(app: AppDatabase, engagementId: string, ref: string): Finding {
	const v = str(ref);
	const f = listFindings(app, engagementId).find((x) => x.id === v || x.refCode === v.toUpperCase());
	if (!f) throw new NotFoundError(`No finding ${v} in this engagement.`);
	return f;
}

/** Record (or change) the auditee's answer to a non-conformity. Written by AI it stays proposed. */
export function recordResponse(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	findingId: string,
	input: ResponseInput
): Response {
	getEngagement(app, engagementId);
	const existing = listResponses(app, engagementId).find((r) => r.findingId === findingId);
	if (existing)
		return toResponse(
			updateEntity(app, actor, capResponseDefinition, existing.id, existing.version, { ...input }).row
		);
	return toResponse(
		createEntity(app, actor, capResponseDefinition, {
			...input,
			engagement_id: engagementId,
			finding_id: findingId
		}).row
	);
}

function responseOf(app: AppDatabase, engagementId: string, id: string): Row {
	const row = readRow(app, capResponseDefinition, id);
	if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
		throw new NotFoundError('Answer not found');
	return row;
}

export function acceptResponse(app: AppDatabase, actor: Actor, engagementId: string, id: string): Response {
	requireHuman(actor, 'Accepting an answer read by AI');
	const row = responseOf(app, engagementId, id);
	if (Number(row.proposed) !== 1) return toResponse(row);
	return toResponse(
		updateEntity(
			app,
			actor,
			capResponseDefinition,
			id,
			Number(row.current_version),
			{ proposed: 0 },
			'Accepted'
		).row
	);
}

export function rejectResponse(app: AppDatabase, actor: Actor, engagementId: string, id: string): void {
	const row = responseOf(app, engagementId, id);
	if (Number(row.proposed) !== 1) throw new ValidationError('Only a proposed answer can be rejected.');
	deleteEntity(app, actor, capResponseDefinition, id, Number(row.current_version), 'Proposal rejected');
}

/**
 * A disputed non-conformity (#166): the auditor upholds the grade or changes it, with a reason. A change
 * reopens the finding, sets the new value and approves it again, all in the finding's history.
 */
export function settleDispute(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	findingId: string,
	input: { outcome: 'upheld' | 'changed'; valueId?: string | null; reason: string }
): Response {
	requireHuman(actor, 'Deciding on a disputed finding');
	const r = listResponses(app, engagementId).find((x) => x.findingId === findingId);
	if (!r || r.decision !== 'disputed') throw new ValidationError('Only a disputed finding is settled.');
	if (r.proposed) throw new ValidationError('Accept the answer first.');
	const reason = str(input.reason);
	if (!reason) throw new ValidationError('Give the reason for the decision.', { reason: 'Required' });
	return app.sqlite.transaction(() => {
		if (input.outcome === 'changed') {
			const value = findingScaleOf(app, engagementId).find((v) => v.id === input.valueId);
			if (!value) throw new ValidationError('Choose the new value.', { value: 'Required' });
			const f = listFindings(app, engagementId).find((x) => x.id === findingId)!;
			if (f.value?.id === value.id) throw new ValidationError('Choose a value other than the current one.');
			reopenFinding(app, actor, engagementId, findingId);
			saveDraft(app, actor, engagementId, f.unitId, { findingValueId: value.id });
			approveFinding(app, actor, engagementId, findingId);
		}
		return toResponse(
			updateEntity(app, actor, capResponseDefinition, r.id, r.version, {
				dispute_outcome: input.outcome,
				dispute_note: reason
			}).row
		);
	})();
}

// ---- Report versions

export const reportVersionDefinition: EntityDefinition = registerEntity({
	type: 'report_version',
	table: 'report_version',
	columns: ['engagement_id', 'label', 'change', 'artifact_id', 'issued_on', 'override_reason'],
	fieldLabels: {
		label: 'Version',
		change: 'What changed',
		artifact_id: 'Document',
		issued_on: 'Issued on',
		override_reason: 'Issued although a check failed, because'
	},
	engagementOf: (app, row) => engagementGuard(app, row.engagement_id),
	/** Issuing a version of the report is a person's act in the app. */
	humanOnly: ['label', 'change', 'artifact_id', 'issued_on', 'override_reason'],
	parse(input, existing) {
		if (existing) throw new ValidationError('An issued version does not change; issue the next one.');
		return {
			engagement_id: str(input.engagement_id),
			label: str(input.label),
			change: str(input.change),
			artifact_id: str(input.artifact_id) || null,
			issued_on: str(input.issued_on),
			override_reason: str(input.override_reason) || null
		};
	},
	label: (row) => `Report v${row.label}`,
	refLine: () => 'Report version'
});

export interface ReportVersion {
	id: string;
	label: string;
	change: string;
	artifactId: string | null;
	issuedOn: string;
	overrideReason: string | null;
	issuedBy: string;
}

export function listReportVersions(app: AppDatabase, engagementId: string): ReportVersion[] {
	return (
		app.sqlite
			.prepare(
				`SELECT v.*, coalesce(u.name, 'someone') AS issued_by_name FROM report_version v
				   LEFT JOIN "user" u ON u.id = v.created_by
				  WHERE v.engagement_id = ? AND v.deleted = 0 ORDER BY v.created_at`
			)
			.all(engagementId) as Row[]
	).map((r) => ({
		id: String(r.id),
		label: String(r.label),
		change: String(r.change),
		artifactId: (r.artifact_id as string | null) ?? null,
		issuedOn: String(r.issued_on),
		overrideReason: (r.override_reason as string | null) ?? null,
		issuedBy: String(r.issued_by_name)
	}));
}

/** 1.0 first, then 1.1, 1.2, … */
export function nextVersionLabel(app: AppDatabase, engagementId: string): string {
	const last = listReportVersions(app, engagementId).at(-1);
	if (!last) return '1.0';
	const [major, minor] = last.label.split('.').map(Number);
	return `${major || 1}.${(minor || 0) + 1}`;
}

/** The answers as the report shows them, per finding id: accepted ones only. */
export function responsesForReport(
	app: AppDatabase,
	engagementId: string,
	language: string
): Map<string, CapResponse> {
	const lv = language === 'lv';
	return new Map(
		listResponses(app, engagementId)
			.filter((r) => !r.proposed)
			.map((r) => [
				r.findingId,
				{
					decision:
						r.decision === 'disputed'
							? `${lv ? 'Apstrīdēts' : 'Disputed'}: ${r.disputeReason ?? ''}${
									r.disputeOutcome
										? ` (${r.disputeOutcome === 'upheld' ? (lv ? 'vērtējums paliek' : 'grade upheld') : lv ? 'vērtējums mainīts' : 'grade changed'}: ${r.disputeNote ?? ''})`
										: ''
								}`
							: lv
								? 'Pieņemts'
								: 'Accepted',
					correction: r.correction ?? '',
					rootCause: r.rootCause ?? '',
					action: r.action ?? '',
					owner: r.owner ?? '',
					dueDate: r.dueDate ?? ''
				}
			])
	);
}

/**
 * Issue the next version of the report (#166): the report as it stands, with every accepted answer and
 * the change log, stored as a document. While a check before sending fails, only a lead auditor (or an
 * admin) can issue it, with the reason.
 */
export async function issueReportVersion(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	input: { change: string; format?: FindingsFormat; overrideReason?: string | null },
	today = new Date()
): Promise<ReportVersion> {
	requireHuman(actor, 'Issuing a report version');
	if (actor.channel !== 'ui') throw new ForbiddenError('A report version is issued in the app.');
	const e = getEngagement(app, engagementId);
	const change = str(input.change);
	if (!change) throw new ValidationError('Say what changed in this version.', { change: 'Required' });
	const failing = reportChecks(app, engagementId).filter((c) => !c.ok);
	const override = str(input.overrideReason);
	if (failing.length) {
		const lead =
			isAdmin(app, actor) ||
			listMembers(app, engagementId).some((m) => m.userId === actor.userId && m.role === 'lead_auditor');
		if (!lead || !override)
			throw new ValidationError(
				`${failing.length} ${failing.length === 1 ? 'check fails' : 'checks fail'} before sending. A lead auditor can still issue it, giving the reason.`,
				{ override_reason: 'Required while a check fails' }
			);
	}
	if (!unitCards(app, engagementId).length)
		throw new ValidationError('The engagement has no requirements to report on.');
	const label = nextVersionLabel(app, engagementId);
	const date = today.toISOString().slice(0, 10);
	const changes = [
		...listReportVersions(app, engagementId).map((v) => ({
			version: v.label,
			date: v.issuedOn,
			change: v.change
		})),
		{ version: label, date, change }
	];
	const doc = await exportFindingsReport(
		app,
		actor,
		filesDir,
		engagementId,
		input.format ?? 'docx',
		{ version: label, changes, responses: responsesForReport(app, engagementId, e.reportLanguage) },
		today
	);
	createEntity(app, actor, reportVersionDefinition, {
		engagement_id: engagementId,
		label,
		change,
		artifact_id: doc.id,
		issued_on: date,
		override_reason: failing.length ? override : null
	});
	return listReportVersions(app, engagementId).at(-1)!;
}
