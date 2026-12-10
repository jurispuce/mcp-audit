import type { AppDatabase } from '#lib/db/client.ts';
import {
	pathProgress,
	type PathProgress,
	type SubstepFact,
	type SubstepKey,
	type SubstepProgress
} from '#lib/guide/content.ts';
import { listArtifacts } from './artifacts';
import { getEngagement, listScopes, type Engagement } from './engagements';
import { inbox } from './execution';
import { OWN_OR_CARRIED } from './internal';
import { coverage } from './planning';
import { documentFindings } from './recognition';

/**
 * The audit path on Home (#115): five steps, each with its substeps, in the order the work is done
 * (src/lib/guide/content.ts). Each substep gets a state and one fact, computed from counts. Substeps are
 * guidance, not gates. Drafted (proposed) events and evidence do not count until a person accepts them.
 */

export interface Overview {
	engagement: Engagement;
	counts: {
		selected: number;
		units: number;
		scopes: number;
		people: number;
		proposedPeople: number;
		risks: number;
		documents: number;
		internalConfirmed: number;
		internalProposed: number;
	};
	path: PathProgress;
	/** The first substep not done, or null when all are. */
	current: SubstepProgress | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function engagementOverview(app: AppDatabase, engagementId: string): Overview {
	const e = getEngagement(app, engagementId);
	const n = (sql: string, ...args: unknown[]) => (app.sqlite.prepare(sql).get(...args) as { n: number }).n;
	const scopes = listScopes(app, e.id).length;
	const counts = {
		selected: n(
			'SELECT count(*) AS n FROM engagement_requirement WHERE engagement_id = ? AND deleted = 0',
			e.id
		),
		units: n(
			`SELECT count(*) AS n FROM assessment_unit u JOIN engagement_requirement er ON er.id = u.engagement_requirement_id
			  WHERE er.engagement_id = ? AND u.deleted = 0 AND er.deleted = 0`,
			e.id
		),
		scopes,
		people: n(
			`SELECT count(*) AS n FROM person WHERE auditee_id = ? AND deleted = 0 AND status = 'confirmed'`,
			e.auditeeId
		),
		proposedPeople: n(
			`SELECT count(*) AS n FROM person WHERE auditee_id = ? AND deleted = 0 AND status = 'proposed'`,
			e.auditeeId
		),
		risks: n('SELECT count(*) AS n FROM risk WHERE engagement_id = ? AND deleted = 0 AND proposed = 0', e.id),
		documents: n('SELECT count(*) AS n FROM artifact WHERE engagement_id = ? AND deleted = 0', e.id),
		internalConfirmed: 0,
		internalProposed: 0
	};
	const internal = app.sqlite
		.prepare(
			`SELECT r.status, count(*) AS n FROM requirement r JOIN source s ON s.id = r.source_id
			  WHERE r.deleted = 0 AND s.deleted = 0 AND r.origin = 'internal' AND s.auditee_id = ?
			    AND ${OWN_OR_CARRIED} GROUP BY r.status`
		)
		.all(e.auditeeId, e.id, e.carryOverInternal ? 1 : 0) as { status: string; n: number }[];
	for (const row of internal) {
		if (row.status === 'confirmed') counts.internalConfirmed = row.n;
		else counts.internalProposed = row.n;
	}

	const events = n(
		'SELECT count(*) AS n FROM event WHERE engagement_id = ? AND deleted = 0 AND proposed = 0 AND post_audit = 0',
		e.id
	);
	const drafts = n(
		'SELECT count(*) AS n FROM event WHERE engagement_id = ? AND deleted = 0 AND proposed = 1',
		e.id
	);
	const evidence = n(
		'SELECT count(*) AS n FROM evidence_item WHERE engagement_id = ? AND deleted = 0 AND proposed = 0',
		e.id
	);
	// Still expected: planned or promised (#193). Will not be provided closes an item, with its reason.
	const stillPlanned = n(
		`SELECT count(*) AS n FROM evidence_item WHERE engagement_id = ? AND deleted = 0 AND proposed = 0 AND status IN ('planned', 'promised')`,
		e.id
	);
	const approved = n(
		`SELECT count(*) AS n FROM finding f JOIN assessment_unit u ON u.id = f.assessment_unit_id
		  WHERE f.engagement_id = ? AND f.deleted = 0 AND u.deleted = 0 AND f.status = 'approved'`,
		e.id
	);
	const held = n(
		`SELECT count(*) AS n FROM event WHERE engagement_id = ? AND deleted = 0 AND proposed = 0 AND post_audit = 0 AND status = 'held'`,
		e.id
	);

	const found = documentFindings(app, e.id);
	const mentioned = n(
		`SELECT count(*) AS n FROM artifact WHERE engagement_id = ? AND deleted = 0 AND state = 'mentioned'`,
		e.id
	);
	counts.documents = found.total;
	const cov = coverage(app, e.id);
	const uncovered = cov.total - cov.covered;
	const reports = listArtifacts(app, e.id).filter((a) => a.kind === 'generated_report');
	const postEventReports = reports.filter((a) => (a.filename ?? '').startsWith('post-event-report')).length;
	const findingsReport = reports.some((a) => /^findings-report-\d/.test(a.filename ?? ''));
	const waiting = inbox(app, e.id).filter(
		(a) => a.eventId || ['transcript', 'photo', 'evidence'].includes(a.kind ?? '')
	).length;
	const withFinding = n(
		`SELECT count(DISTINCT f.assessment_unit_id) AS n FROM finding f JOIN assessment_unit u ON u.id = f.assessment_unit_id
		  WHERE f.engagement_id = ? AND f.deleted = 0 AND u.deleted = 0 AND f.status != 'proposed'`,
		e.id
	);
	const register = found.reused.find((d) => d.kind === 'risk_register');
	const reusedNames = [...new Set(found.reused.map((d) => d.kindLabel.toLowerCase()))];
	const roleOf = selectedRoles(app, e.id);

	const facts: Record<SubstepKey, SubstepFact> = {
		details: { done: true, fact: `${e.auditeeName} · from ${e.startDate}` },
		documents: {
			done: found.total > 0 && found.withoutKind === 0 && found.toConfirm === 0,
			fact: found.total
				? [
						plural(found.total, 'document'),
						found.toConfirm ? `${found.toConfirm} kind${found.toConfirm === 1 ? '' : 's'} to confirm` : '',
						found.withoutKind ? `${found.withoutKind} without a kind` : '',
						mentioned ? `${mentioned} mentioned, not received` : '',
						reusedNames.length ? `${reusedNames.join(', ')} found` : ''
					]
						.filter(Boolean)
						.join(' · ')
				: 'None yet'
		},
		requirements: {
			done: counts.selected > 0,
			fact: counts.selected
				? `${plural(counts.selected, 'requirement')} selected${roleOf ? ` · ${roleOf}` : ''}`
				: found.references.some((r) => !r.inLibrary)
					? 'None selected · the documents refer to rules not in the library'
					: 'None selected'
		},
		scopes: {
			done: counts.selected > 0 && (e.scopeMode === 'single' || scopes >= 2),
			fact:
				(e.scopeMode === 'single'
					? `Single scope · ${plural(counts.units, 'assessment unit')}`
					: `${plural(scopes, 'scope')} · ${plural(counts.units, 'assessment unit')}`) +
				(found.sites.length ? ` · the documents name ${found.sites.map((x) => x.name).join(', ')}` : '')
		},
		roles: {
			done: counts.people > 0,
			fact: `${plural(counts.people, 'role')}${counts.proposedPeople ? ` · ${counts.proposedPeople} proposed` : ''}`
		},
		risks: {
			done: counts.risks > 0,
			fact: counts.risks
				? plural(counts.risks, 'risk')
				: register
					? `None yet · risk register found: ${register.name}`
					: 'None yet'
		},
		extract: {
			done: counts.internalConfirmed + counts.internalProposed > 0,
			fact: `${counts.internalConfirmed + counts.internalProposed} internal requirements from ${plural(counts.documents, 'document')}`
		},
		review: {
			done: counts.internalConfirmed > 0 && counts.internalProposed === 0,
			fact: `${counts.internalConfirmed} confirmed${counts.internalProposed ? `, ${counts.internalProposed} proposed` : ''}`
		},
		inputs: {
			done: !!e.planInputs,
			fact: e.planInputs
				? `${e.planInputs.from} to ${e.planInputs.to}, ${e.planInputs.dayStart}–${e.planInputs.dayEnd}`
				: 'Not entered yet'
		},
		draft: {
			done: events > 0 && drafts === 0 && evidence > 0,
			fact: `${plural(events, 'event')}${drafts ? ` (+${drafts} drafted)` : ''}, ${plural(evidence, 'evidence item')}`
		},
		coverage: {
			done: cov.total > 0 && uncovered === 0,
			fact: cov.total
				? `${cov.covered} of ${plural(cov.total, 'requirement')} in an event`
				: 'Nothing selected'
		},
		agree: {
			done: e.planStatus === 'agreed',
			fact: `Plan ${e.planStatus === 'sent' ? 'sent to auditee' : e.planStatus}`
		},
		hold: {
			done: events > 0 && held >= events,
			fact: events ? `${held} of ${plural(events, 'event')} held` : 'Nothing planned yet'
		},
		inbox: {
			done: held > 0 && waiting === 0,
			fact: waiting ? `${plural(waiting, 'item')} waiting in the inbox` : 'Nothing waiting'
		},
		report: {
			// Post-event reports are optional (#224): what closes the step is that no evidence is still open.
			done: evidence > 0 && stillPlanned === 0 && held > 0,
			fact: held
				? `${stillPlanned} evidence still open · ${postEventReports} of ${plural(held, 'post-event report')} exported, optional`
				: `${stillPlanned} evidence still open`,
			...(stillPlanned ? { screen: '/run/evidence?status=waiting' } : {})
		},
		propose: {
			done: counts.units > 0 && withFinding >= counts.units,
			fact: `${withFinding} of ${plural(counts.units, 'assessment unit')} with a finding`
		},
		approve: {
			done: counts.units > 0 && approved >= counts.units,
			fact: `${approved} of ${plural(counts.units, 'assessment unit')} approved`
		},
		export: {
			done: findingsReport,
			fact: findingsReport ? 'Findings report exported' : 'Not exported yet'
		}
	};
	const path = pathProgress(facts);
	return { engagement: e, counts, path, current: path.current };
}

/** The roles chosen when selecting (#110): "important entity", from the selected requirements' roles. */
function selectedRoles(app: AppDatabase, engagementId: string): string | null {
	const rows = app.sqlite
		.prepare(
			`SELECT DISTINCT s.roles AS source_roles, r.roles AS roles FROM engagement_requirement er
			   JOIN requirement r ON r.id = er.requirement_id JOIN source s ON s.id = r.source_id
			  WHERE er.engagement_id = ? AND er.deleted = 0 AND r.roles IS NOT NULL`
		)
		.all(engagementId) as { source_roles: string | null; roles: string | null }[];
	const labels = new Set<string>();
	for (const row of rows) {
		try {
			const keys = JSON.parse(row.roles ?? '[]') as string[];
			const all = JSON.parse(row.source_roles ?? '[]') as { key: string; label: string }[];
			for (const k of keys) {
				const l = all.find((x) => x.key === k)?.label;
				if (l) labels.add(l.toLowerCase());
			}
		} catch {
			// A malformed roles list names nothing.
		}
	}
	return labels.size === 1 ? [...labels][0]! : null;
}
