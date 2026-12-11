import { reportChecks } from '#lib/domain/reports.ts';
import { listScopes } from '#lib/domain/engagements.ts';
import { requirementsToReport } from '#lib/domain/report-readiness.ts';
import { listEvidence } from '#lib/domain/planning.ts';
import { listNotes } from '#lib/domain/execution.ts';
import { listReportVersions } from '#lib/domain/responses.ts';
import { appDatabase } from '#lib/server/db.ts';
import { addEvidenceOptions, conclusionActions } from '#lib/server/conclusions.ts';
import { findingActions, findingsData } from '#lib/server/findings.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * Conclusions (#206): the figures, Requirements to report and the conclusions. What concerns the report as
 * a document is on the Report tab (#249); a banner says where it stands.
 */
export const load: PageServerLoad = ({ params }) => {
	const d = findingsData(params.e);
	const app = appDatabase();
	// Add evidence (#206): the held events a note can belong to, and the documents already received.
	const { postAudit, noteEvents, received } = addEvidenceOptions(app, params.e);
	// What came after fieldwork (#206): the Post-audit review's notes and evidence.
	const afterFieldwork = postAudit
		? listNotes(app, params.e, { eventId: postAudit.id }).length +
			listEvidence(app, params.e, { eventId: postAudit.id }).length
		: 0;
	const checks = reportChecks(app, params.e);
	const versions = listReportVersions(app, params.e);
	return {
		...d,
		noteEvents,
		received,
		postAudit: postAudit && { id: postAudit.id, title: postAudit.title },
		afterFieldwork,
		cards: d.cards.filter((c) => c.finding?.status === 'approved'),
		// Requirements to report (#201): each requirement, what the report says, what is missing.
		rows: requirementsToReport(app, params.e),
		allCards: d.cards,
		multipleScopes: listScopes(app, params.e).length > 1,
		// Where the report stands, for the banner (#249).
		reportState: {
			passing: checks.filter((c) => c.ok).length,
			checks: checks.length,
			issued: versions.at(-1)?.label ?? null
		}
	};
};

export const actions: Actions = {
	...findingActions,
	// Add evidence on the row or for the selected (#206): a document, or a note of what the auditor saw or
	// was told, then, if asked, AI redrafts their findings from it.
	...conclusionActions
};
