import type { AppDatabase } from '#lib/db/client.ts';
import { engagementGuard, getEngagement } from './engagements';
import { NotFoundError, ValidationError } from './errors';
import { requireHuman } from './guards';
import { entityDefinition, registerEntity } from './registry';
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
 * Limitations of the audit (#162): what could not be verified, and why. "Not verified" is a status with
 * a reason and never quietly becomes "Conforms": every Not verified finding names at least one limitation,
 * and the report lists them. Numbered L-1, L-2, … per engagement, given once and never reused.
 */

/** How the report treats what could not be verified (#194). */
export const TREATMENTS = ['not_verifiable', 'excluded'] as const;
export type Treatment = (typeof TREATMENTS)[number];

const str = (v: unknown) => (v == null ? '' : String(v)).trim();

export const limitationDefinition: EntityDefinition = registerEntity({
	type: 'limitation',
	table: 'limitation',
	columns: ['engagement_id', 'ref_code', 'text', 'reason', 'proposed', 'treatment'],
	detailColumns: ['ref_code', 'text', 'reason', 'treatment'],
	fieldLabels: {
		ref_code: 'Identifier',
		text: 'What could not be verified',
		reason: 'Why',
		proposed: 'Proposed',
		treatment: 'In the report as'
	},
	formatValue(column, value) {
		if (column === 'deleted' || column === 'proposed') return Number(value) === 1 ? 'Yes' : 'No';
		if (column === 'treatment')
			return value === 'excluded' ? 'Excluded from the audit scope' : 'Not verifiable';
		return value == null ? '' : String(value);
	},
	engagementOf: (app, row) => engagementGuard(app, row.engagement_id),
	/** A limitation shapes the conclusion: AI writes stay proposed until a person accepts them. */
	judgement: () => ({ column: 'proposed', proposed: 1 }),
	parse(input, existing) {
		const out: Row = {};
		if (!existing) {
			out.engagement_id = str(input.engagement_id);
			out.ref_code = str(input.ref_code);
		}
		if ('treatment' in input) {
			const t = str(input.treatment);
			if (!(TREATMENTS as readonly string[]).includes(t))
				throw new ValidationError('A limitation is not verifiable or excluded from the scope.');
			out.treatment = t;
		}
		if ('proposed' in input) out.proposed = input.proposed === true || Number(input.proposed) === 1 ? 1 : 0;
		else if (!existing) out.proposed = 0;
		if ('text' in input || !existing) {
			const t = str(input.text);
			if (!t) throw new ValidationError('Say what could not be verified.', { text: 'Required' });
			if (t.length > 2000) throw new ValidationError('Keep it under 2,000 characters.', { text: 'Too long' });
			out.text = t;
		}
		if ('reason' in input) {
			const r = str(input.reason);
			if (r.length > 2000)
				throw new ValidationError('Keep it under 2,000 characters.', { reason: 'Too long' });
			out.reason = r || null;
		}
		return out;
	},
	search: (row) => ({ text: row.text as string, reason: row.reason as string | null }),
	label: (row) => `${row.ref_code} ${String(row.text).slice(0, 80)}`,
	refLine: (row) => `${row.ref_code} · Limitation`
});

export interface Limitation {
	id: string;
	refCode: string;
	text: string;
	reason: string | null;
	/** Written by AI and not accepted yet. */
	proposed: boolean;
	/** Excluded from the audit scope rather than reported as not verifiable (#194). */
	excluded: boolean;
	version: number;
}

function toLimitation(r: Row): Limitation {
	return {
		id: String(r.id),
		refCode: String(r.ref_code),
		text: String(r.text),
		reason: (r.reason as string | null) ?? null,
		proposed: Number(r.proposed) === 1,
		excluded: r.treatment === 'excluded',
		version: Number(r.current_version)
	};
}

const num = (code: string) => Number(code.replace(/^L-/, '')) || 0;

export function listLimitations(app: AppDatabase, engagementId: string): Limitation[] {
	return (
		app.sqlite
			.prepare('SELECT * FROM limitation WHERE engagement_id = ? AND deleted = 0')
			.all(engagementId) as Row[]
	)
		.map(toLimitation)
		.sort((a, b) => num(a.refCode) - num(b.refCode));
}

/** Next L-n of the engagement: removed limitations keep theirs, so a number is never reused. */
function nextCode(app: AppDatabase, engagementId: string): string {
	const row = app.sqlite
		.prepare(
			`SELECT max(CAST(substr(ref_code, 3) AS INTEGER)) AS n FROM limitation
			  WHERE engagement_id = ? AND ref_code LIKE 'L-%'`
		)
		.get(engagementId) as { n: number | null };
	return `L-${(row.n ?? 0) + 1}`;
}

export interface LimitationInput {
	text: string;
	reason?: string | null;
}

export function addLimitation(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	input: LimitationInput
): Limitation {
	getEngagement(app, engagementId);
	return toLimitation(
		createEntity(app, actor, limitationDefinition, {
			...input,
			engagement_id: engagementId,
			ref_code: nextCode(app, engagementId)
		}).row
	);
}

function limitationOf(app: AppDatabase, engagementId: string, id: string): Row {
	const row = readRow(app, limitationDefinition, id);
	if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
		throw new NotFoundError('Limitation not found');
	return row;
}

/** A limitation named by its id or its L code, within the engagement. */
export function resolveLimitation(app: AppDatabase, engagementId: string, ref: string): Limitation {
	const v = str(ref);
	const found = listLimitations(app, engagementId).find((l) => l.id === v || l.refCode === v.toUpperCase());
	if (!found) throw new NotFoundError(`No limitation ${v} in this engagement.`);
	return found;
}

export function updateLimitation(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	baseVersion: number,
	input: Partial<LimitationInput>
): Limitation {
	limitationOf(app, engagementId, id);
	return toLimitation(updateEntity(app, actor, limitationDefinition, id, baseVersion, input).row);
}

function findingsNaming(app: AppDatabase, engagementId: string, id: string) {
	return app.sqlite
		.prepare(
			`SELECT f.id, f.ref_code, f.status, f.current_version, f.limitation_ids FROM finding f
			  WHERE f.engagement_id = ? AND f.deleted = 0
			    AND EXISTS (SELECT 1 FROM json_each(f.limitation_ids) j WHERE j.value = ?)`
		)
		.all(engagementId, id) as {
		id: string;
		ref_code: string | null;
		status: string;
		current_version: number;
		limitation_ids: string;
	}[];
}

/** Remove a limitation. One a finding still names cannot go: the finding would lose its reason. */
export function removeLimitation(app: AppDatabase, actor: Actor, engagementId: string, id: string): void {
	const row = limitationOf(app, engagementId, id);
	const used = findingsNaming(app, engagementId, id);
	if (used.length > 0)
		throw new ValidationError(
			`${row.ref_code} is named by ${used.map((f) => f.ref_code ?? 'a finding').join(', ')}. Take it off ${used.length === 1 ? 'that finding' : 'those findings'} first (Links on ${row.ref_code}).`
		);
	deleteEntity(
		app,
		actor,
		limitationDefinition,
		id,
		Number(row.current_version),
		Number(row.proposed) === 1 ? 'Proposal rejected' : 'Limitation removed'
	);
}

export function acceptLimitation(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string
): Limitation {
	requireHuman(actor, 'Accepting a proposed limitation');
	const row = limitationOf(app, engagementId, id);
	if (Number(row.proposed) !== 1) return toLimitation(row);
	return toLimitation(
		updateEntity(
			app,
			actor,
			limitationDefinition,
			id,
			Number(row.current_version),
			{ proposed: 0 },
			'Accepted'
		).row
	);
}

export function rejectLimitation(app: AppDatabase, actor: Actor, engagementId: string, id: string): void {
	const row = limitationOf(app, engagementId, id);
	if (Number(row.proposed) !== 1) throw new ValidationError('Only a proposed limitation can be rejected.');
	// Rejecting it takes it off findings still open (#187); an approved finding is locked until reopened.
	const used = findingsNaming(app, engagementId, id);
	const locked = used.filter((f) => f.status === 'approved');
	if (locked.length)
		throw new ValidationError(
			`${row.ref_code} is named by approved ${locked.map((f) => f.ref_code ?? 'finding').join(', ')}. Reopen ${locked.length === 1 ? 'it' : 'them'} first.`
		);
	app.sqlite.transaction(() => {
		for (const f of used) {
			const ids = (JSON.parse(f.limitation_ids || '[]') as string[]).filter((x) => x !== id);
			updateEntity(
				app,
				actor,
				entityDefinition('finding'),
				f.id,
				f.current_version,
				{ limitation_ids: ids },
				`Limitation ${row.ref_code} rejected`
			);
		}
		removeLimitation(app, actor, engagementId, id);
	})();
}

export function acceptAllLimitations(app: AppDatabase, actor: Actor, engagementId: string): number {
	requireHuman(actor, 'Accepting proposed limitations');
	return app.sqlite.transaction(() => {
		const proposed = listLimitations(app, engagementId).filter((l) => l.proposed);
		for (const l of proposed) acceptLimitation(app, actor, engagementId, l.id);
		return proposed.length;
	})();
}

/**
 * Exclude what a limitation covers from the audit scope, or report it as not verifiable (#194). The
 * auditor's decision: the report lists excluded ones under Exclusions with their requirements.
 */
export function setLimitationTreatment(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	treatment: Treatment
): Limitation {
	requireHuman(actor, 'Deciding how a limitation is reported');
	const row = limitationOf(app, engagementId, id);
	if (row.treatment === treatment) return toLimitation(row);
	return toLimitation(
		updateEntity(
			app,
			actor,
			limitationDefinition,
			id,
			Number(row.current_version),
			{ treatment },
			treatment === 'excluded' ? 'Excluded from the audit scope' : 'Reported as not verifiable'
		).row
	);
}
