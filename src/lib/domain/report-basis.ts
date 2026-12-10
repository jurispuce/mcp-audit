import type { AppDatabase } from '#lib/db/client.ts';
import { listArtifacts } from './artifacts';
import { DEFAULT_INDEPENDENCE, getEngagement } from './engagements';
import { listInternal } from './internal';
import { listPeople } from './people';
import { listEvents } from './planning';
import { requirementsToReport } from './report-readiness';
import { listSelected } from './selection';

/**
 * Templates for what the findings report states about the audit (#230), filled from the engagement: the
 * auditee, the criteria, the period, the excluded requirements, the events held, the documents received,
 * its management roles, and the auditee's own classification scheme when its documents define one. The
 * auditor edits them before saving; text in [brackets] is for them to complete.
 */
export interface ReportBasisTemplates {
	objective: string;
	exclusions: string;
	independence: string;
	method: string;
	distribution: string;
	classification: string;
}

/** What is audited against each kind of criteria; the management system unless the source says more. */
function subjectOf(criteria: string[]): string {
	const all = criteria.join(' ');
	if (/27001/.test(all)) return 'the information security management system';
	if (/9001/.test(all)) return 'the quality management system';
	if (/14001/.test(all)) return 'the environmental management system';
	if (/27701/.test(all)) return 'the privacy information management system';
	if (/nis\s*2|2022\/2555/i.test(all)) return 'the cybersecurity risk-management measures';
	if (/dora|2022\/2554/i.test(all)) return 'the ICT risk management framework';
	return 'the management system and controls';
}

const LEVEL = /\b(PUBLIC|INTERNAL|CONFIDENTIAL|RESTRICTED|SECRET|SENSITIVE)\b/gi;

/**
 * The auditee's classification scheme, read from its internal requirements: the rules that name at least
 * three levels or the labels, with the level an audit report belongs at.
 */
export function classificationScheme(
	app: AppDatabase,
	engagementId: string
): { level: string; refs: string[] } | null {
	const rules = listInternal(app, engagementId).filter((r) =>
		/classif|label/i.test(`${r.title} ${r.text ?? ''}`)
	);
	const scheme = rules.filter((r) => {
		const levels = new Set((`${r.title} ${r.text ?? ''}`.match(LEVEL) ?? []).map((x) => x.toUpperCase()));
		return levels.size >= 3;
	});
	if (!scheme.length) return null;
	const levels = new Set(
		scheme.flatMap((r) => (`${r.title} ${r.text ?? ''}`.match(LEVEL) ?? []).map((x) => x.toUpperCase()))
	);
	// An audit report names weaknesses and missing evidence: confidential where the scheme has it.
	const level = levels.has('CONFIDENTIAL')
		? 'CONFIDENTIAL'
		: levels.has('RESTRICTED')
			? 'RESTRICTED'
			: [...levels].pop()!;
	return { level, refs: scheme.map((r) => r.refCode) };
}

const MANAGEMENT = /\b(CEO|CISO|CTO|CIO|COO|CFO|DPO|chief|director|board|managing|head of|top management)\b/i;

export function reportBasisTemplates(app: AppDatabase, engagementId: string): ReportBasisTemplates {
	const e = getEngagement(app, engagementId);
	const criteria = [...new Set(listSelected(app, engagementId).map((r) => r.sourceTitle))];
	const auditee = e.auditeeName;
	const period = e.endDate && e.endDate !== e.startDate ? `${e.startDate} to ${e.endDate}` : e.startDate;
	const roles = [
		...new Set(
			listPeople(app, e.auditeeId)
				.filter((p) => p.status === 'confirmed' && MANAGEMENT.test(p.role))
				.map((p) => p.role)
		)
	].slice(0, 4);
	const scheme = classificationScheme(app, engagementId);
	const excluded = requirementsToReport(app, engagementId).filter((r) => r.excludedReason);
	const held = listEvents(app, engagementId).filter(
		(x) => !x.proposed && x.status === 'held' && !x.postAudit
	);
	const days = [...new Set(held.map((x) => x.date).filter(Boolean))].sort();
	const documents = listArtifacts(app, engagementId).filter(
		(a) => a.state === 'received' && a.kind !== 'generated_report' && !a.eventId
	).length;
	return {
		objective:
			`To determine whether ${subjectOf(criteria)} of ${auditee} ${/measures$/.test(subjectOf(criteria)) ? 'conform' : 'conforms'} to ` +
			`${criteria.length ? criteria.join(' and ') : '[the audit criteria]'}, in the audit held ${period}, ` +
			`and to report the findings and what could not be verified as input to [the management review / the decision on …].`,
		exclusions: excluded.length
			? `${excluded.map((r) => `${r.refCode} ${r.title}: ${r.excludedReason}`).join('; ')}.`
			: `None: every selected requirement of ${criteria.length ? criteria.join(' and ') : '[the audit criteria]'} was in the audit.`,
		independence: `${DEFAULT_INDEPENDENCE} [The lead auditor's qualification, for example ISO/IEC 27001 Lead Auditor, and the team's experience.]`,
		method:
			`Review of ${documents} ${documents === 1 ? 'document' : 'documents'} provided by ${auditee}` +
			(held.length
				? `, and ${held.length} ${held.length === 1 ? 'meeting' : 'meetings'} with ${auditee}${days.length ? ` (${days.length === 1 ? days[0] : `${days[0]} to ${days[days.length - 1]}`})` : ''}: interviews, demonstrations of the systems and observation`
				: '') +
			'. Evidence was sampled [how: for example the most recent records, or a number per control chosen by risk]; what could not be verified is listed under Limitations.',
		distribution:
			`${auditee}: ${roles.length ? roles.join(', ') : '[the audit sponsor and top management]'}. ` +
			`Audit team: the lead auditor. Further distribution within ${auditee} is decided by [the audit sponsor]. ` +
			`Not to be passed outside ${auditee} without its written consent.`,
		classification: scheme
			? `${scheme.level}, under ${auditee}'s classification scheme (${scheme.refs.join(', ')}); handled as that level requires.`
			: 'Confidential. Shared only with the people named under Distribution.'
	};
}
