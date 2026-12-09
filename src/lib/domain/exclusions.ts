import type { AppDatabase } from '#lib/db/client.ts';
import { NotFoundError, ValidationError } from './errors';
import { closeEvidence } from './evidence-closure';
import { unitCard } from './findings';
import { requireHuman } from './guards';
import { assessmentUnitDefinition, listAssessmentUnits, type AssessmentUnit } from './selection';
import { updateEntity, type Actor, type Row } from './write';

/**
 * Excluding a requirement from the audit scope (#201): per requirement (assessment unit), with the reason
 * the report prints under Exclusions. Outside the conformity opinion; a limitation is never excluded itself.
 * The auditor decides; AI proposes an exclusion for a person to accept.
 */

const OPEN = new Set(['planned', 'promised']);

function unitRow(app: AppDatabase, engagementId: string, unitId: string): Row {
	const row = app.sqlite
		.prepare('SELECT * FROM assessment_unit WHERE id = ? AND engagement_id = ? AND deleted = 0')
		.get(unitId, engagementId) as Row | undefined;
	if (!row) throw new NotFoundError('Requirement not found in this engagement');
	return row;
}

const unitOf = (app: AppDatabase, engagementId: string, unitId: string): AssessmentUnit =>
	listAssessmentUnits(app, engagementId).find((u) => u.id === unitId)!;

/** A requirement as people name it: "A.5.1" or "A.5.1 @ Head office". */
export const unitName = (u: Pick<AssessmentUnit, 'refCode' | 'scopeId' | 'scopeName'>) =>
	u.scopeId ? `${u.refCode} @ ${u.scopeName}` : u.refCode;

export interface ExcludeResult {
	excluded: AssessmentUnit[];
	/** Planned or promised evidence closed as will not be provided with them. */
	closed: number;
}

/** Exclude requirements from the audit scope with the reason. People only. */
export function excludeUnits(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	unitIds: string[],
	input: { reason: string; closeEvidence?: boolean }
): ExcludeResult {
	requireHuman(actor, 'Excluding a requirement from the audit scope');
	const reason = (input.reason ?? '').trim();
	if (!reason)
		throw new ValidationError('Say why it is excluded; the report prints it.', { reason: 'Required' });
	const ids = [...new Set(unitIds.filter(Boolean))];
	if (!ids.length) throw new ValidationError('Select the requirements to exclude.');
	return app.sqlite.transaction(() => {
		const open: string[] = [];
		for (const id of ids) {
			const row = unitRow(app, engagementId, id);
			updateEntity(
				app,
				actor,
				assessmentUnitDefinition,
				id,
				Number(row.current_version),
				{ excluded_reason: reason, proposed_exclusion_reason: null },
				'Excluded from the audit scope'
			);
			if (input.closeEvidence)
				for (const x of unitCard(app, engagementId, id).evidence) if (OPEN.has(x.status)) open.push(x.id);
		}
		const closed = open.length
			? closeEvidence(app, actor, engagementId, [...new Set(open)], { reason, limitation: 'none' }).closed
			: 0;
		return { excluded: ids.map((id) => unitOf(app, engagementId, id)), closed };
	})();
}

/** Bring an excluded requirement back into the audit scope. People only. */
export function includeUnit(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	unitId: string
): AssessmentUnit {
	requireHuman(actor, 'Bringing a requirement back into the audit scope');
	const row = unitRow(app, engagementId, unitId);
	if (!row.excluded_reason) throw new ValidationError('It is in the audit scope already.');
	updateEntity(
		app,
		actor,
		assessmentUnitDefinition,
		unitId,
		Number(row.current_version),
		{ excluded_reason: null },
		'Brought back into the audit scope'
	);
	return unitOf(app, engagementId, unitId);
}

/** AI (or a person) proposes excluding a requirement, with the reason; a person accepts or rejects it. */
export function proposeExclusion(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	unitId: string,
	reason: string
): AssessmentUnit {
	const row = unitRow(app, engagementId, unitId);
	if (row.excluded_reason) throw new ValidationError('It is excluded from the audit scope already.');
	const r = (reason ?? '').trim();
	if (!r) throw new ValidationError('Give the reason the report would print.');
	updateEntity(
		app,
		actor,
		assessmentUnitDefinition,
		unitId,
		Number(row.current_version),
		{ proposed_exclusion_reason: r },
		'Exclusion from the audit scope proposed'
	);
	return unitOf(app, engagementId, unitId);
}

/** Accept (the reason as proposed, or as the auditor edited it) or reject a proposed exclusion. People only. */
export function reviewExclusion(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	unitId: string,
	verdict: 'accept' | 'reject',
	reason?: string
): AssessmentUnit {
	requireHuman(actor, 'Reviewing a proposed exclusion');
	const row = unitRow(app, engagementId, unitId);
	const proposed = (row.proposed_exclusion_reason as string | null) ?? null;
	if (!proposed) throw new ValidationError('No exclusion is proposed for it.');
	if (verdict === 'accept')
		return excludeUnits(app, actor, engagementId, [unitId], { reason: reason?.trim() || proposed })
			.excluded[0]!;
	updateEntity(
		app,
		actor,
		assessmentUnitDefinition,
		unitId,
		Number(row.current_version),
		{ proposed_exclusion_reason: null },
		'Proposed exclusion rejected'
	);
	return unitOf(app, engagementId, unitId);
}
