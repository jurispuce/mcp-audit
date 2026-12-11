import { randomUUID } from 'node:crypto';
import { assertProfileUsable } from './ai-settings';
import { isHuman, requireHuman } from './guards';
import { readSetting, saveSetting } from './app-settings';
import { isAdmin } from './users';
import type { AppDatabase } from '#lib/db/client.ts';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import { normalizeLanguage } from './library';
import { registerEntity } from './registry';
import { validatePlanInputs, type PlanInputs } from './plan-inputs';
import { ENGAGEMENT_ROLES, type EngagementRole } from './roles';
import {
	createEntity,
	deleteEntity,
	readRow,
	updateEntity,
	type Actor,
	type EntityDefinition,
	type Row,
	type WriteOp
} from './write';

/**
 * Engagement set-up: auditee, engagement, members, scopes and the engagement's own finding scale.
 * All versioned through the write function. AI may not touch plan status, the AI switch, the model
 * profile or carry-over; and nothing at all on an engagement whose AI switch is off.
 */

const str = (v: unknown) => (v == null ? '' : String(v)).trim();
const optional = (v: unknown) => str(v) || null;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function date(v: unknown, field: string, required: boolean): string | null {
	const s = str(v);
	if (!s) {
		if (required) throw new ValidationError('Choose a date.', { [field]: 'Required' });
		return null;
	}
	if (!ISO_DATE.test(s) || Number.isNaN(Date.parse(s)))
		throw new ValidationError('Use a date such as 2026-11-16.', { [field]: 'Not a date' });
	return s;
}

/** The engagement a row belongs to, with its AI switch, for the write path's guard rails. */
export function engagementGuard(
	app: AppDatabase,
	engagementId: unknown
): { id: string; aiAllowed: boolean } | null {
	if (!engagementId) return null;
	const e = app.sqlite
		.prepare('SELECT id, ai_allowed FROM engagement WHERE id = ?')
		.get(String(engagementId)) as { id: string; ai_allowed: number } | undefined;
	return e ? { id: e.id, aiAllowed: e.ai_allowed === 1 } : null;
}

const byEngagement = (app: AppDatabase, row: Row) => engagementGuard(app, row.engagement_id);

export const auditeeDefinition: EntityDefinition = registerEntity({
	type: 'auditee',
	table: 'auditee',
	columns: ['name', 'description'],
	fieldLabels: { name: 'Name', description: 'Description' },
	parse(input, existing) {
		const out: Row = {};
		if ('name' in input || !existing) {
			const name = str(input.name);
			if (!name) throw new ValidationError('Name the auditee.', { auditee: 'Required' });
			out.name = name;
		}
		if ('description' in input) out.description = optional(input.description);
		return out;
	},
	search: (row) => ({ name: row.name as string }),
	label: (row) => String(row.name),
	refLine: () => 'Auditee'
});

export const engagementDefinition: EntityDefinition = registerEntity({
	type: 'engagement',
	table: 'engagement',
	columns: [
		'name',
		'auditee_id',
		'start_date',
		'end_date',
		'description',
		'status',
		'scope_mode',
		'finding_scale_id',
		'working_language',
		'report_language',
		'carry_over_internal',
		'ai_allowed',
		'llm_profile',
		'plan_status',
		'plan_status_at',
		'plan_inputs',
		'report_basis'
	],
	detailColumns: [
		'name',
		'start_date',
		'end_date',
		'working_language',
		'report_language',
		'scope_mode',
		'plan_status',
		'ai_allowed',
		'carry_over_internal',
		'description'
	],
	fieldLabels: {
		name: 'Name',
		auditee_id: 'Auditee',
		start_date: 'Start date',
		end_date: 'End date',
		description: 'Description',
		status: 'Status',
		scope_mode: 'Scopes',
		working_language: 'Working language',
		report_language: 'Report language',
		carry_over_internal: 'Carry over internal requirements',
		ai_allowed: 'AI allowed',
		llm_profile: 'Model',
		plan_status: 'Plan status',
		plan_status_at: 'Plan status set',
		plan_inputs: 'Planning inputs',
		report_basis: 'Report basis'
	},
	formatValue(column, value) {
		if (['carry_over_internal', 'ai_allowed', 'deleted'].includes(column))
			return Number(value) === 1 ? 'Yes' : 'No';
		if (column === 'scope_mode') return value === 'multiple' ? 'Several scopes' : 'One scope';
		if (column === 'working_language' || column === 'report_language')
			return String(value ?? '').toUpperCase();
		if (column === 'plan_status')
			return (
				({ draft: 'Draft', sent: 'Sent to auditee', agreed: 'Agreed' } as Record<string, string>)[
					String(value)
				] ?? ''
			);
		if (column === 'plan_status_at')
			return value ? new Date(Number(value)).toISOString().slice(0, 16).replace('T', ' ') : '';
		if (column === 'report_basis') {
			if (!value) return '';
			const b = JSON.parse(String(value)) as ReportBasis;
			return REPORT_BASIS_FIELDS.filter((k) => b[k])
				.map((k) => `${REPORT_BASIS_LABELS[k]}: ${b[k]}`)
				.join(' · ');
		}
		if (column === 'plan_inputs') {
			if (!value) return '';
			const p = JSON.parse(String(value)) as PlanInputs;
			return `${p.from} to ${p.to}, ${p.dayStart}–${p.dayEnd}${p.meetings ? `, about ${p.meetings} meetings` : ''}${p.exceptions ? `; ${p.exceptions}` : ''}`;
		}
		return value == null ? '' : String(value);
	},
	humanOnly: ['plan_status', 'plan_status_at', 'ai_allowed', 'llm_profile', 'carry_over_internal'],
	engagementOf: (_app, row) =>
		row.id ? { id: String(row.id), aiAllowed: Number(row.ai_allowed ?? 1) === 1 } : null,
	parse(input, existing) {
		const out: Row = {};
		const fields: Record<string, string> = {};
		const set = (col: string, fn: () => unknown) => {
			try {
				out[col] = fn() as Row[string];
			} catch (e) {
				if (e instanceof ValidationError)
					Object.assign(fields, Object.keys(e.fields).length ? e.fields : { [col]: e.message });
				else throw e;
			}
		};
		if ('name' in input || !existing)
			set('name', () => {
				const n = str(input.name);
				if (!n) throw new ValidationError('Name the engagement.', { name: 'Required' });
				return n;
			});
		if (!existing) out.auditee_id = str(input.auditee_id);
		if ('start_date' in input || !existing)
			set('start_date', () => date(input.start_date, 'start_date', true));
		if ('end_date' in input) set('end_date', () => date(input.end_date, 'end_date', false));
		if ('description' in input) out.description = optional(input.description);
		if ('status' in input || !existing) out.status = input.status === 'closed' ? 'closed' : 'active';
		if ('scope_mode' in input || !existing)
			out.scope_mode = input.scope_mode === 'multiple' ? 'multiple' : 'single';
		if ('finding_scale_id' in input) out.finding_scale_id = optional(input.finding_scale_id);
		if ('working_language' in input || !existing)
			set('working_language', () => normalizeLanguage(input.working_language ?? 'en'));
		if ('report_language' in input || !existing)
			set('report_language', () => normalizeLanguage(input.report_language ?? 'en'));
		for (const col of ['carry_over_internal', 'ai_allowed'] as const) {
			if (col in input)
				out[col] =
					input[col] === true || input[col] === 1 || input[col] === 'true' || input[col] === 'on' ? 1 : 0;
		}
		if (!existing && !('ai_allowed' in input)) out.ai_allowed = 1;
		if (!existing && !('carry_over_internal' in input)) out.carry_over_internal = 0;
		if ('llm_profile' in input) out.llm_profile = optional(input.llm_profile);
		if ('plan_status' in input || !existing) {
			const ps = str(input.plan_status || 'draft');
			if (!['draft', 'sent', 'agreed'].includes(ps)) fields.plan_status = 'Draft, sent or agreed';
			out.plan_status = ps;
		}
		if ('plan_inputs' in input)
			set('plan_inputs', () =>
				input.plan_inputs == null ? null : JSON.stringify(validatePlanInputs(input.plan_inputs))
			);
		if ('report_basis' in input)
			set('report_basis', () =>
				input.report_basis == null ? null : JSON.stringify(validateReportBasis(input.report_basis))
			);
		if ('plan_status_at' in input)
			out.plan_status_at = input.plan_status_at == null ? null : Number(input.plan_status_at);
		if (Object.keys(fields).length) throw new ValidationError('Check the highlighted fields.', fields);
		return out;
	},
	afterWrite(_app, _actor, row) {
		if (row.end_date && String(row.end_date) < String(row.start_date)) {
			throw new ValidationError('The end date is before the start date.', {
				end_date: 'Before the start date'
			});
		}
	},
	search: (row) => ({ name: row.name as string, description: row.description as string | null }),
	label: (row) => String(row.name),
	refLine: (row) => `Engagement · from ${row.start_date}`
});

export const memberDefinition: EntityDefinition = registerEntity({
	type: 'engagement_member',
	table: 'engagement_member',
	columns: ['engagement_id', 'user_id', 'role'],
	fieldLabels: { role: 'Role', user_id: 'User' },
	engagementOf: byEngagement,
	parse(input, existing) {
		const out: Row = {};
		if (!existing) {
			out.engagement_id = str(input.engagement_id);
			out.user_id = str(input.user_id);
		}
		if ('role' in input || !existing) {
			if (!(ENGAGEMENT_ROLES as readonly unknown[]).includes(input.role))
				throw new ValidationError('Role is lead auditor, auditor or reviewer.');
			out.role = String(input.role);
		}
		return out;
	},
	label: (row) => String(row.role)
});

export const scopeDefinition: EntityDefinition = registerEntity({
	type: 'scope',
	table: 'scope',
	columns: ['engagement_id', 'name', 'description', 'position'],
	fieldLabels: { name: 'Name', description: 'Description', position: 'Position' },
	detailColumns: ['name', 'description'],
	engagementOf: byEngagement,
	parse(input, existing) {
		const out: Row = {};
		if (!existing) out.engagement_id = str(input.engagement_id);
		if ('name' in input || !existing) {
			const name = str(input.name);
			if (!name) throw new ValidationError('Name the scope.', { name: 'Required' });
			if (name.length > 120) throw new ValidationError('At most 120 characters.', { name: 'Too long' });
			out.name = name;
		}
		if ('description' in input) out.description = optional(input.description);
		if ('position' in input) out.position = Number(input.position) || 0;
		return out;
	},
	afterWrite(app, _actor, row) {
		if (Number(row.deleted) === 1) {
			const left = app.sqlite
				.prepare('SELECT count(*) AS n FROM scope WHERE engagement_id = ? AND deleted = 0')
				.get(row.engagement_id) as { n: number };
			if (left.n === 0) throw new ValidationError('An engagement always has at least one scope.');
			return;
		}
		const clash = app.sqlite
			.prepare(
				'SELECT id FROM scope WHERE engagement_id = ? AND deleted = 0 AND lower(name) = lower(?) AND id <> ?'
			)
			.get(row.engagement_id, row.name, row.id);
		if (clash)
			throw new ValidationError('There is already a scope with this name.', { name: 'Already used' });
	},
	search: (row) => ({ name: row.name as string }),
	label: (row) => String(row.name),
	refLine: () => 'Scope'
});

export const findingScaleDefinition: EntityDefinition = registerEntity({
	type: 'finding_scale',
	table: 'finding_scale',
	columns: ['engagement_id', 'name'],
	engagementOf: byEngagement,
	parse(input, existing) {
		const out: Row = {};
		if (!existing) out.engagement_id = optional(input.engagement_id);
		if ('name' in input || !existing) out.name = str(input.name) || 'Finding scale';
		return out;
	},
	label: (row) => String(row.name)
});

export const TONES = ['neutral', 'ok', 'info', 'warn', 'danger'] as const;

export const findingValueDefinition: EntityDefinition = registerEntity({
	type: 'finding_value',
	table: 'finding_value',
	columns: [
		'finding_scale_id',
		'code',
		'label',
		'position',
		'tone',
		'is_nonconformity',
		'mark',
		'meaning',
		'active'
	],
	fieldLabels: {
		label: 'Label',
		tone: 'Tone',
		is_nonconformity: 'Non-conformity',
		position: 'Position',
		code: 'Code',
		mark: 'Report mark',
		meaning: 'Meaning',
		active: 'Offered'
	},
	formatValue(column, value) {
		if (['is_nonconformity', 'active', 'deleted'].includes(column)) return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	parse(input, existing) {
		const out: Row = {};
		if (!existing) out.finding_scale_id = str(input.finding_scale_id);
		if ('code' in input || !existing) out.code = str(input.code) || randomUUID().slice(0, 8);
		if ('label' in input || !existing) {
			const label = str(input.label);
			if (!label) throw new ValidationError('Give the value a label.', { label: 'Required' });
			out.label = label;
		}
		if ('position' in input || !existing) out.position = Number(input.position) || 0;
		if ('tone' in input || !existing) {
			const tone = str(input.tone || 'neutral');
			if (!(TONES as readonly string[]).includes(tone))
				throw new ValidationError('Tone is neutral, ok, info, warn or danger.');
			out.tone = tone;
		}
		if ('is_nonconformity' in input || !existing) out.is_nonconformity = input.is_nonconformity ? 1 : 0;
		if ('mark' in input) {
			const m = str(input.mark);
			if (m.length > 8)
				throw new ValidationError('Keep the mark short, for example MiN.', { mark: 'Too long' });
			out.mark = m || null;
		}
		if ('meaning' in input) {
			const m = str(input.meaning);
			if (m.length > 500)
				throw new ValidationError('Keep the meaning under 500 characters.', { meaning: 'Too long' });
			out.meaning = m || null;
		}
		if ('active' in input || !existing)
			out.active = input.active === false || input.active === 0 || input.active === '0' ? 0 : 1;
		return out;
	},
	label: (row) => String(row.label)
});

/**
 * The default scale (docs/data-model.md). Missing evidence gives the first value, never a non-conformity.
 * An opportunity for improvement and an observation (#145) are not non-conformities.
 */
export const DEFAULT_FINDING_SCALE: readonly DefaultValue[] = [
	{
		code: 'na',
		label: 'No reasonable assurance',
		tone: 'neutral',
		is_nonconformity: false,
		mark: 'NV',
		meaning: 'Not verified: could not be assessed. The reason is stated under limitations.'
	},
	{
		code: 'c',
		label: 'Conformity',
		tone: 'ok',
		is_nonconformity: false,
		mark: 'C',
		meaning: 'Evidence is sufficient to conclude the requirement is met.'
	},
	{
		code: 'cp',
		label: 'Conformity with positive note',
		tone: 'ok',
		is_nonconformity: false,
		mark: 'C',
		meaning: 'Met, and something is done notably well.'
	},
	{
		code: 'cn',
		label: 'Conformity with auditor note',
		tone: 'info',
		is_nonconformity: false,
		mark: 'C',
		meaning: 'Met, with a remark worth recording.'
	},
	{
		code: 'ofi',
		label: 'Opportunity for improvement',
		tone: 'info',
		is_nonconformity: false,
		mark: 'OFI',
		meaning: 'Met; a change would make it more effective. No action required.'
	},
	{
		code: 'obs',
		label: 'Observation',
		tone: 'warn',
		is_nonconformity: false,
		mark: 'O',
		meaning: 'Met today; likely to become a non-conformity if left as it is.'
	},
	{
		code: 'minor',
		label: 'Minor non-conformity',
		tone: 'warn',
		is_nonconformity: true,
		mark: 'MiN',
		meaning: 'Obtained evidence shows a requirement is not met, in a limited way.'
	},
	{
		code: 'major',
		label: 'Major non-conformity',
		tone: 'danger',
		is_nonconformity: true,
		mark: 'MaN',
		meaning: 'A failure that puts the management system’s results in doubt.'
	}
];

/** One value of a scale as Settings keeps the default and as a new engagement gets it (#164). */
export interface DefaultValue {
	code: string;
	label: string;
	tone: (typeof TONES)[number];
	is_nonconformity: boolean;
	mark: string | null;
	meaning: string | null;
	active?: boolean;
}

// ---- Read models

export interface Auditee {
	id: string;
	name: string;
	description: string | null;
	version: number;
}

export interface Engagement {
	id: string;
	name: string;
	auditeeId: string;
	auditeeName: string;
	startDate: string;
	endDate: string | null;
	description: string | null;
	status: string;
	scopeMode: 'single' | 'multiple';
	findingScaleId: string | null;
	workingLanguage: string;
	reportLanguage: string;
	carryOverInternal: boolean;
	aiAllowed: boolean;
	llmProfile: string | null;
	planStatus: 'draft' | 'sent' | 'agreed';
	planStatusAt: Date | null;
	/** Set on Plan, Events (or by the plan-builder skill) before the plan is drafted. */
	planInputs: PlanInputs | null;
	/** What the report states about the audit itself (#162). */
	reportBasis: ReportBasis;
	version: number;
}

/** What the report says about the audit itself (#162), as ISO 19011 cl. 6.5 asks. */
export interface ReportBasis {
	/** Why the audit is done, and which decision it supports. */
	objective: string | null;
	/** What was out of scope, and why. */
	exclusions: string | null;
	/** That nobody audited their own work, and the team's competence. */
	independence: string | null;
	/** Methods, and how evidence was sampled. */
	method: string | null;
	/** Who may receive the report. */
	distribution: string | null;
	/** For example Confidential. */
	classification: string | null;
	/** Page one (#165): the overall verdict, in one sentence. */
	verdict: string | null;
	/** Part 8 (#165): the conformity opinion, and what happens next. */
	conclusion: string | null;
	/** What AI drafted for the verdict and the conclusion (#167), until the lead auditor accepts it. */
	proposedVerdict?: string | null;
	proposedConclusion?: string | null;
	/** And for every other field (#230). */
	proposedObjective?: string | null;
	proposedExclusions?: string | null;
	proposedIndependence?: string | null;
	proposedMethod?: string | null;
	proposedDistribution?: string | null;
	proposedClassification?: string | null;
}

/** What AI writes to the report basis is proposed (#167, #230): the lead auditor's words, accepted on Findings, Report (#249). */
export const PROPOSABLE_FIELDS = [
	'objective',
	'exclusions',
	'independence',
	'method',
	'distribution',
	'classification',
	'verdict',
	'conclusion'
] as const;
export type ProposableField = (typeof PROPOSABLE_FIELDS)[number];
type ProposedKey = `proposed${Capitalize<ProposableField>}`;
export const proposedKey = (f: ProposableField): ProposedKey =>
	`proposed${f[0]!.toUpperCase()}${f.slice(1)}` as ProposedKey;
export const isProposable = (f: string): f is ProposableField =>
	(PROPOSABLE_FIELDS as readonly string[]).includes(f);

export const REPORT_BASIS_FIELDS = [
	'objective',
	'exclusions',
	'independence',
	'method',
	'distribution',
	'classification',
	'verdict',
	'conclusion'
] as const;

export const REPORT_BASIS_LABELS: Record<(typeof REPORT_BASIS_FIELDS)[number], string> = {
	objective: 'Objective',
	exclusions: 'Exclusions',
	independence: 'Independence',
	method: 'Method and sampling',
	distribution: 'Distribution',
	classification: 'Classification',
	verdict: 'Verdict',
	conclusion: 'Conclusion and next steps'
};

/** The independence statement offered until the team writes its own. */
export const DEFAULT_INDEPENDENCE =
	'The auditors were not involved in designing or operating the activities audited, and nobody audited their own work.';

export function emptyReportBasis(): ReportBasis {
	return {
		objective: null,
		exclusions: null,
		independence: null,
		method: null,
		distribution: null,
		classification: null,
		verdict: null,
		conclusion: null
	};
}

export function validateReportBasis(value: unknown): ReportBasis {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new ValidationError('The report basis is a set of named texts.');
	const v = value as Record<string, unknown>;
	const out = emptyReportBasis();
	for (const k of PROPOSABLE_FIELDS.map(proposedKey)) {
		const t = v[k] == null ? '' : String(v[k]).trim();
		if (t) out[k] = t.slice(0, 4000);
	}
	for (const k of REPORT_BASIS_FIELDS) {
		const t = v[k] == null ? '' : String(v[k]).trim();
		if (t.length > 4000)
			throw new ValidationError(`Keep ${REPORT_BASIS_LABELS[k].toLowerCase()} under 4,000 characters.`, {
				[k]: 'Too long'
			});
		out[k] = t || null;
	}
	return out;
}

function toEngagement(r: Row): Engagement {
	return {
		id: String(r.id),
		name: String(r.name),
		auditeeId: String(r.auditee_id),
		auditeeName: String(r.auditee_name ?? ''),
		startDate: String(r.start_date),
		endDate: (r.end_date as string | null) ?? null,
		description: (r.description as string | null) ?? null,
		status: String(r.status),
		scopeMode: r.scope_mode === 'multiple' ? 'multiple' : 'single',
		findingScaleId: (r.finding_scale_id as string | null) ?? null,
		workingLanguage: String(r.working_language),
		reportLanguage: String(r.report_language),
		carryOverInternal: Number(r.carry_over_internal) === 1,
		aiAllowed: Number(r.ai_allowed) === 1,
		llmProfile: (r.llm_profile as string | null) ?? null,
		planStatus: r.plan_status as Engagement['planStatus'],
		planStatusAt: r.plan_status_at ? new Date(Number(r.plan_status_at)) : null,
		planInputs: r.plan_inputs ? (JSON.parse(String(r.plan_inputs)) as PlanInputs) : null,
		reportBasis: r.report_basis
			? { ...emptyReportBasis(), ...(JSON.parse(String(r.report_basis)) as Partial<ReportBasis>) }
			: emptyReportBasis(),
		version: Number(r.current_version)
	};
}

const ENG_SELECT =
	'SELECT e.*, a.name AS auditee_name FROM engagement e JOIN auditee a ON a.id = e.auditee_id';

export function listEngagements(app: AppDatabase): Engagement[] {
	return (
		app.sqlite
			.prepare(`${ENG_SELECT} WHERE e.deleted = 0 ORDER BY e.start_date DESC, e.created_at DESC`)
			.all() as Row[]
	).map(toEngagement);
}

export function getEngagement(app: AppDatabase, id: string): Engagement {
	const row = app.sqlite.prepare(`${ENG_SELECT} WHERE e.id = ? AND e.deleted = 0`).get(id) as Row | undefined;
	if (!row) throw new NotFoundError('Engagement not found');
	return toEngagement(row);
}

export function listAuditees(app: AppDatabase): Auditee[] {
	return (
		app.sqlite.prepare('SELECT * FROM auditee WHERE deleted = 0 ORDER BY name COLLATE NOCASE').all() as Row[]
	).map((r) => ({
		id: String(r.id),
		name: String(r.name),
		description: (r.description as string | null) ?? null,
		version: Number(r.current_version)
	}));
}

export function getAuditee(app: AppDatabase, id: string): Auditee {
	const r = readRow(app, auditeeDefinition, id);
	if (!r || Number(r.deleted) === 1) throw new NotFoundError('Auditee not found');
	return {
		id: String(r.id),
		name: String(r.name),
		description: (r.description as string | null) ?? null,
		version: Number(r.current_version)
	};
}

export interface Scope {
	id: string;
	name: string;
	description: string | null;
	position: number;
	version: number;
}

export function listScopes(app: AppDatabase, engagementId: string): Scope[] {
	return (
		app.sqlite
			.prepare('SELECT * FROM scope WHERE engagement_id = ? AND deleted = 0 ORDER BY position, created_at')
			.all(engagementId) as Row[]
	).map((r) => ({
		id: String(r.id),
		name: String(r.name),
		description: (r.description as string | null) ?? null,
		position: Number(r.position),
		version: Number(r.current_version)
	}));
}

export interface FindingValue {
	id: string;
	code: string;
	label: string;
	position: number;
	tone: (typeof TONES)[number];
	isNonconformity: boolean;
	/** C, OFI, O, MiN, MaN, NV (#164). */
	mark: string | null;
	meaning: string | null;
	active: boolean;
	version: number;
}

/**
 * The engagement's finding scale, in order: the values offered (#164), or with `all` the ones switched
 * off too, for the scale editor.
 */
export function findingScaleOf(
	app: AppDatabase,
	engagementId: string,
	options: { all?: boolean } = {}
): FindingValue[] {
	const e = getEngagement(app, engagementId);
	if (!e.findingScaleId) return [];
	return (
		app.sqlite
			.prepare('SELECT * FROM finding_value WHERE finding_scale_id = ? AND deleted = 0 ORDER BY position')
			.all(e.findingScaleId) as Row[]
	)
		.map((r) => ({
			id: String(r.id),
			code: String(r.code),
			label: String(r.label),
			position: Number(r.position),
			tone: r.tone as FindingValue['tone'],
			isNonconformity: Number(r.is_nonconformity) === 1,
			mark: (r.mark as string | null) ?? null,
			meaning: (r.meaning as string | null) ?? null,
			active: Number(r.active ?? 1) === 1,
			version: Number(r.current_version)
		}))
		.filter((v) => options.all || v.active);
}

export interface Member {
	id: string;
	userId: string;
	name: string;
	role: EngagementRole;
}

export function listMembers(app: AppDatabase, engagementId: string): Member[] {
	return (
		app.sqlite
			.prepare(
				`SELECT m.id, m.user_id, m.role, u.name FROM engagement_member m JOIN "user" u ON u.id = m.user_id
				  WHERE m.engagement_id = ? AND m.deleted = 0 ORDER BY u.name COLLATE NOCASE`
			)
			.all(engagementId) as Row[]
	).map((r) => ({
		id: String(r.id),
		userId: String(r.user_id),
		name: String(r.name),
		role: r.role as EngagementRole
	}));
}

// ---- The audit team (#245): who the reports name as authors, team and sign-off

/** The lead auditor of the engagement or an admin changes the team; never AI, as it decides who signs. */
export function canManageTeam(app: AppDatabase, actor: Actor, engagementId: string): boolean {
	if (!isHuman(actor)) return false;
	return (
		isAdmin(app, actor) ||
		listMembers(app, engagementId).some((m) => m.userId === actor.userId && m.role === 'lead_auditor')
	);
}

function assertCanManageTeam(app: AppDatabase, actor: Actor, engagementId: string) {
	requireHuman(actor, 'Changing the audit team');
	if (!canManageTeam(app, actor, engagementId))
		throw new ForbiddenError('Only the lead auditor or an admin changes the audit team.');
}

/** Hand the lead to someone else: the current lead auditor becomes an auditor. */
function demoteLead(app: AppDatabase, actor: Actor, engagementId: string, except: string) {
	for (const m of listMembers(app, engagementId))
		if (m.role === 'lead_auditor' && m.id !== except) {
			const row = readRow(app, memberDefinition, m.id)!;
			updateEntity(
				app,
				actor,
				memberDefinition,
				m.id,
				Number(row.current_version),
				{ role: 'auditor' },
				'Lead handed over'
			);
		}
}

/** Add a user of this instance to the team with a role; there is always exactly one lead auditor. */
export function addMember(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	userId: string,
	role: EngagementRole
): Member {
	assertCanManageTeam(app, actor, engagementId);
	return app.sqlite.transaction(() => {
		const user = app.sqlite
			.prepare('SELECT id, active FROM "user" WHERE id = ? AND deleted = 0')
			.get(userId) as { id: string; active: number } | undefined;
		if (!user) throw new NotFoundError('User not found');
		if (!Number(user.active)) throw new ValidationError('This user is deactivated; reactivate them first.');
		if (listMembers(app, engagementId).some((m) => m.userId === userId))
			throw new ValidationError('Already on the team; change their role instead.');
		// One who was removed comes back as a new version of the same member.
		const old = app.sqlite
			.prepare(
				'SELECT id, current_version FROM engagement_member WHERE engagement_id = ? AND user_id = ? AND deleted = 1'
			)
			.get(engagementId, userId) as { id: string; current_version: number } | undefined;
		const id = old
			? (updateEntity(app, actor, memberDefinition, old.id, Number(old.current_version), {
					role,
					deleted: false
				}),
				old.id)
			: String(
					createEntity(app, actor, memberDefinition, { engagement_id: engagementId, user_id: userId, role })
						.row.id
				);
		if (role === 'lead_auditor') demoteLead(app, actor, engagementId, id);
		return listMembers(app, engagementId).find((m) => m.id === id)!;
	})();
}

/** Change a member's role; making someone lead auditor hands the lead over. */
export function setMemberRole(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	memberId: string,
	role: EngagementRole
): Member {
	assertCanManageTeam(app, actor, engagementId);
	return app.sqlite.transaction(() => {
		const m = listMembers(app, engagementId).find((x) => x.id === memberId);
		if (!m) throw new NotFoundError('Team member not found');
		if (m.role === role) return m;
		if (m.role === 'lead_auditor')
			throw new ValidationError('Make someone else lead auditor first; the lead then becomes an auditor.');
		const row = readRow(app, memberDefinition, memberId)!;
		updateEntity(app, actor, memberDefinition, memberId, Number(row.current_version), { role });
		if (role === 'lead_auditor') demoteLead(app, actor, engagementId, memberId);
		return listMembers(app, engagementId).find((x) => x.id === memberId)!;
	})();
}

/** Remove a member; the lead auditor stays until someone else leads. */
export function removeMember(app: AppDatabase, actor: Actor, engagementId: string, memberId: string): void {
	assertCanManageTeam(app, actor, engagementId);
	const m = listMembers(app, engagementId).find((x) => x.id === memberId);
	if (!m) throw new NotFoundError('Team member not found');
	if (m.role === 'lead_auditor')
		throw new ValidationError('The lead auditor stays on the team. Make someone else lead auditor first.');
	const row = readRow(app, memberDefinition, memberId)!;
	deleteEntity(app, actor, memberDefinition, memberId, Number(row.current_version), 'Removed from the team');
}

// ---- Commands

export interface CreateEngagementInput {
	name: string;
	auditeeId?: string | null;
	auditeeName?: string | null;
	auditeeDescription?: string | null;
	startDate: string;
	endDate?: string | null;
	workingLanguage?: string;
	reportLanguage?: string;
	description?: string | null;
}

/**
 * Create an engagement with everything it starts with: the auditee (new or existing), one default
 * scope named after the auditee, its own copy of the default six-value finding scale, and the creator
 * as lead auditor. One transaction.
 */
export function createEngagement(app: AppDatabase, actor: Actor, input: CreateEngagementInput): Engagement {
	return app.sqlite.transaction(() => {
		let auditeeId = str(input.auditeeId);
		if (auditeeId) getAuditee(app, auditeeId);
		else {
			const name = str(input.auditeeName);
			if (!name) throw new ValidationError('Name the auditee.', { auditee: 'Required' });
			const same = app.sqlite
				.prepare('SELECT id FROM auditee WHERE deleted = 0 AND lower(name) = lower(?)')
				.get(name) as { id: string } | undefined;
			auditeeId =
				same?.id ??
				String(
					createEntity(app, actor, auditeeDefinition, { name, description: input.auditeeDescription ?? null })
						.row.id
				);
		}
		const scaleId = randomUUID();
		const eng = createEntity(app, actor, engagementDefinition, {
			name: input.name,
			auditee_id: auditeeId,
			start_date: input.startDate,
			end_date: input.endDate ?? null,
			description: input.description ?? null,
			working_language: input.workingLanguage ?? 'en',
			report_language: input.reportLanguage ?? 'en',
			finding_scale_id: scaleId
		}).row;
		const engagementId = String(eng.id);
		createEntity(
			app,
			actor,
			findingScaleDefinition,
			{ engagement_id: engagementId, name: 'Default finding scale' },
			{ id: scaleId }
		);
		// The default scale as an admin set it on Settings (#164), else the built-in one.
		defaultScale(app).forEach((v, position) =>
			createEntity(app, actor, findingValueDefinition, { finding_scale_id: scaleId, position, ...v })
		);
		createEntity(app, actor, scopeDefinition, {
			engagement_id: engagementId,
			name: getAuditee(app, auditeeId).name,
			position: 0
		});
		createEntity(app, actor, memberDefinition, {
			engagement_id: engagementId,
			user_id: actor.userId,
			role: 'lead_auditor'
		});
		return getEngagement(app, engagementId);
	})();
}

export function updateEngagement(
	app: AppDatabase,
	actor: Actor,
	id: string,
	baseVersion: number,
	data: Record<string, unknown>
): Engagement {
	// AI may not set it at all (humanOnly); for a person, it must be a model that passed the check.
	if ('llm_profile' in data && isHuman(actor)) {
		const profile = typeof data.llm_profile === 'string' ? data.llm_profile.trim() : '';
		if (profile && profile !== getEngagement(app, id).llmProfile) assertProfileUsable(app, profile);
	}
	updateEntity(app, actor, engagementDefinition, id, baseVersion, data);
	return getEngagement(app, id);
}

export function updateAuditee(
	app: AppDatabase,
	actor: Actor,
	id: string,
	baseVersion: number,
	data: { name?: string; description?: string | null }
): Auditee {
	updateEntity(app, actor, auditeeDefinition, id, baseVersion, data);
	return getAuditee(app, id);
}

export type { WriteOp };

/** Set what the report states about the audit (#162): only the fields given change. */
export function setReportBasis(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	input: Partial<ReportBasis>,
	baseVersion?: number
): Engagement {
	const e = getEngagement(app, engagementId);
	const next = { ...e.reportBasis };
	for (const k of REPORT_BASIS_FIELDS) {
		if (!(k in input)) continue;
		// The verdict, conclusion, objective, distribution and classification are the lead auditor's words
		// (#167, #230): AI's are proposals, and never replace what a person wrote.
		if (!isHuman(actor) && isProposable(k)) next[proposedKey(k)] = input[k] ?? null;
		else next[k] = input[k] ?? null;
	}
	return updateEngagement(app, actor, e.id, baseVersion ?? e.version, { report_basis: next });
}

/** Accept or reject what AI drafted for one of the proposable fields (#167, #230). People only. */
export function reviewReportProposal(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	which: ProposableField,
	verdict: 'accept' | 'reject'
): Engagement {
	requireHuman(actor, 'Reviewing the drafted report text');
	if (!isProposable(which)) throw new ValidationError('Nothing drafted to review.');
	const e = getEngagement(app, engagementId);
	const key = proposedKey(which);
	const text = e.reportBasis[key];
	if (!text) throw new ValidationError('Nothing drafted to review.');
	const next = { ...e.reportBasis, [key]: null, ...(verdict === 'accept' ? { [which]: text } : {}) };
	return updateEngagement(app, actor, e.id, e.version, { report_basis: next });
}

// ---- The finding scale per engagement and the default for new ones (#164)

const DEFAULT_SCALE_KEY = 'finding_scale.default';

/** The scale new engagements get: as an admin set it on Settings, else the built-in one. */
export function defaultScale(app: AppDatabase): DefaultValue[] {
	const saved = readSetting<DefaultValue[] | null>(app, DEFAULT_SCALE_KEY, null);
	return saved?.length ? saved : DEFAULT_FINDING_SCALE.map((v) => ({ ...v }));
}

/** Who may change a scale: a lead auditor of the engagement, or an admin. */
function requireScaleEditor(app: AppDatabase, actor: Actor, engagementId: string): void {
	requireHuman(actor, 'Changing the finding scale');
	if (isAdmin(app, actor)) return;
	const lead = listMembers(app, engagementId).some(
		(m) => m.userId === actor.userId && m.role === 'lead_auditor'
	);
	if (!lead)
		throw new ForbiddenError(
			'Only a lead auditor of this engagement or an admin can change its finding scale.'
		);
}

function valueUsed(app: AppDatabase, valueId: string): number {
	return (
		app.sqlite
			.prepare('SELECT count(*) AS n FROM finding WHERE finding_value_id = ? AND deleted = 0')
			.get(valueId) as { n: number }
	).n;
}

export interface ScaleValueInput {
	label?: string;
	mark?: string | null;
	meaning?: string | null;
	tone?: string;
	is_nonconformity?: boolean;
	active?: boolean;
}

/** Change one value of an engagement's scale. Its code never changes; Not verified always stays. */
export function updateScaleValue(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	valueId: string,
	baseVersion: number,
	input: ScaleValueInput
): FindingValue {
	requireScaleEditor(app, actor, engagementId);
	const v = findingScaleOf(app, engagementId, { all: true }).find((x) => x.id === valueId);
	if (!v) throw new NotFoundError('Value not found in this engagement’s scale.');
	if (v.code === 'na' && (input.active === false || input.is_nonconformity === true))
		throw new ValidationError(
			'No reasonable assurance (Not verified) always stays, and is never a non-conformity.'
		);
	if (input.active === false && v.active) {
		const n = valueUsed(app, v.id);
		if (n)
			throw new ValidationError(
				`${v.label} is the finding of ${n} ${n === 1 ? 'unit' : 'units'}. Change those first.`
			);
	}
	if (
		input.is_nonconformity !== undefined &&
		input.is_nonconformity !== v.isNonconformity &&
		valueUsed(app, v.id)
	)
		throw new ValidationError(`${v.label} is in use: whether it is a non-conformity cannot change now.`);
	updateEntity(app, actor, findingValueDefinition, v.id, baseVersion, input as Record<string, unknown>);
	return findingScaleOf(app, engagementId, { all: true }).find((x) => x.id === v.id)!;
}

/** Add a value to an engagement's scale, after the others; its code is made from the label. */
export function addScaleValue(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	input: ScaleValueInput & { label: string }
): FindingValue {
	requireScaleEditor(app, actor, engagementId);
	const e = getEngagement(app, engagementId);
	const all = findingScaleOf(app, engagementId, { all: true });
	const base =
		input.label
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9]+/g, '_')
			.replace(/^_|_$/g, '')
			.slice(0, 20) || 'value';
	let code = base;
	for (let i = 2; all.some((v) => v.code === code); i++) code = `${base}_${i}`;
	const row = createEntity(app, actor, findingValueDefinition, {
		finding_scale_id: e.findingScaleId,
		code,
		position: (all.at(-1)?.position ?? -1) + 1,
		...input
	}).row;
	return findingScaleOf(app, engagementId, { all: true }).find((x) => x.id === String(row.id))!;
}

/** Move a value up or down the scale: the order the dropdown and the report use. */
export function moveScaleValue(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	valueId: string,
	direction: 'up' | 'down'
): void {
	requireScaleEditor(app, actor, engagementId);
	const all = findingScaleOf(app, engagementId, { all: true });
	const i = all.findIndex((v) => v.id === valueId);
	const j = direction === 'up' ? i - 1 : i + 1;
	if (i < 0 || j < 0 || j >= all.length) return;
	app.sqlite.transaction(() => {
		const [a, b] = [all[i]!, all[j]!];
		updateEntity(app, actor, findingValueDefinition, a.id, a.version, { position: b.position });
		updateEntity(app, actor, findingValueDefinition, b.id, b.version, { position: a.position });
	})();
}

/** Set the scale new engagements get (#164). Admins only; Not verified must be in it. */
export function saveDefaultScale(app: AppDatabase, actor: Actor, values: DefaultValue[]): void {
	if (!isAdmin(app, actor)) throw new ForbiddenError('Only an admin can change the default finding scale.');
	if (!values.some((v) => v.code === 'na'))
		throw new ValidationError('The default scale keeps No reasonable assurance (Not verified).');
	const clean = values.map((v) => {
		const label = String(v.label ?? '').trim();
		if (!label) throw new ValidationError('Every value needs a label.');
		if (!(TONES as readonly string[]).includes(v.tone))
			throw new ValidationError('Tone is neutral, ok, info, warn or danger.');
		return {
			code: String(v.code),
			label,
			tone: v.tone,
			is_nonconformity: v.code === 'na' ? false : !!v.is_nonconformity,
			mark: v.mark ? String(v.mark).trim().slice(0, 8) : null,
			meaning: v.meaning ? String(v.meaning).trim().slice(0, 500) : null,
			active: v.code === 'na' ? true : v.active !== false
		};
	});
	saveSetting(app, DEFAULT_SCALE_KEY, clean);
}
