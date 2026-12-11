import { listArtifacts } from '#lib/domain/artifacts.ts';
import {
	buildFindingsReport,
	exportCapTemplate,
	exportFindingsReport,
	reportChecks,
	type FindingsFormat
} from '#lib/domain/reports.ts';
import { markdownToHtml } from '#lib/reports/render.ts';
import { getEngagement, listScopes, setReportBasis } from '#lib/domain/engagements.ts';
import { requirementsToReport } from '#lib/domain/report-readiness.ts';
import { listEvidence } from '#lib/domain/planning.ts';
import { listNotes } from '#lib/domain/execution.ts';

import {
	issueReportVersion,
	listReportVersions,
	nextVersionLabel,
	responsesForReport
} from '#lib/domain/responses.ts';
import { loadConfig } from '#lib/server/config.ts';
import { appDatabase } from '#lib/server/db.ts';
import { addEvidenceOptions, conclusionActions } from '#lib/server/conclusions.ts';
import { findingActions, findingsData } from '#lib/server/findings.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import { reportBasisTemplates } from '#lib/domain/report-basis.ts';
import { reportProposalAction } from '#lib/server/report-basis.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, url }) => {
	const d = findingsData(params.e);
	const includeDrafts = url.searchParams.get('drafts') === '1';
	const app = appDatabase();
	// The preview is the next version as it would be issued (#166): its label, the change log so far, the answers.
	const versions = listReportVersions(app, params.e);
	const next = nextVersionLabel(app, params.e);
	const report = buildFindingsReport(app, params.e, {
		includeDrafts,
		version: next,
		changes: [
			...versions.map((v) => ({ version: v.label, date: v.issuedOn, change: v.change })),
			{ version: next, date: new Date().toISOString().slice(0, 10), change: '…' }
		],
		responses: responsesForReport(app, params.e, getEngagement(app, params.e).reportLanguage)
	});
	const basis = getEngagement(app, params.e).reportBasis;
	// Before you send it (#165): six checks, each with what fails.
	const checks = reportChecks(app, params.e, { includeDrafts });
	// Add evidence (#206): the held events a note can belong to, and the documents already received.
	const { postAudit, noteEvents, received } = addEvidenceOptions(app, params.e);
	// What came after fieldwork (#206): the Post-audit review's notes and evidence.
	const afterFieldwork = postAudit
		? listNotes(app, params.e, { eventId: postAudit.id }).length +
			listEvidence(app, params.e, { eventId: postAudit.id }).length
		: 0;
	return {
		...d,
		noteEvents,
		received,
		postAudit: postAudit && { id: postAudit.id, title: postAudit.title },
		afterFieldwork,
		cards: d.cards.filter((c) => c.finding?.status === 'approved'),
		// Written right in the scope check (#194).
		basis,
		// Templates for the report basis, filled from the engagement (#230).
		reportTemplates: reportBasisTemplates(app, params.e),
		// Requirements to report (#201): each requirement, what the report says, what is missing.
		rows: requirementsToReport(app, params.e),
		allCards: d.cards,
		multipleScopes: listScopes(app, params.e).length > 1,
		includeDrafts,
		versions,
		next,
		checks,
		report: {
			html: markdownToHtml(report.markdown),
			approved: report.approved,
			drafts: report.drafts,
			units: report.units,
			nonconformities: report.cap.length,
			translated: report.translated,
			language: report.language
		},
		exports: listArtifacts(appDatabase(), params.e)
			.filter(
				(a) =>
					a.kind === 'generated_report' && /^(findings-report|corrective-action-plan)/.test(a.filename ?? '')
			)
			.reverse()
			.map((a) => ({ id: a.id, filename: a.filename }))
	};
};

export const actions: Actions = {
	...findingActions,
	reportProposal: reportProposalAction,
	// The objective and the exclusions, from the scope check (#194); only the fields sent change.
	setBasis: async ({ request, locals, params }) => {
		const data = await request.formData();
		const input = Object.fromEntries(
			(['objective', 'exclusions', 'independence', 'method', 'distribution', 'classification'] as const)
				.filter((k) => data.has(k))
				.map((k) => [k, String(data.get(k) ?? '').trim() || null])
		);
		try {
			setReportBasis(appDatabase(), uiActor(locals), params.e, input);
			return { success: 'Saved.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	// Add evidence on the row or for the selected (#206): a document, or a note of what the auditor saw or
	// was told, then, if asked, AI redrafts their findings from it.
	...conclusionActions,
	// The corrective action plan to send the auditee (#165), as a spreadsheet they fill in.
	exportCap: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const a = await exportCapTemplate(appDatabase(), uiActor(locals), loadConfig().filesDir, params.e, {
				includeDrafts: data.get('drafts') === '1'
			});
			return { success: `${a.filename} is ready.`, exported: { id: a.id, filename: a.filename } };
		} catch (e) {
			return formFailure(e);
		}
	},
	// Issue the next version of the report (#166), with what changed.
	issue: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = {
			change: String(data.get('change') ?? ''),
			override_reason: String(data.get('override_reason') ?? '')
		};
		try {
			const v = await issueReportVersion(appDatabase(), uiActor(locals), loadConfig().filesDir, params.e, {
				change: values.change,
				format: formatOf(data.get('format')),
				overrideReason: values.override_reason || null
			});
			return { success: `Version ${v.label} issued.`, issued: v.label };
		} catch (e) {
			return formFailure(e, { ...values, action: 'issue' });
		}
	},
	export: async ({ request, locals, params }) => {
		const data = await request.formData();
		const format = formatOf(data.get('format'));
		try {
			const a = await exportFindingsReport(
				appDatabase(),
				uiActor(locals),
				loadConfig().filesDir,
				params.e,
				format,
				{ includeDrafts: data.get('drafts') === '1' }
			);
			return { success: `${a.filename} is ready.`, exported: { id: a.id, filename: a.filename } };
		} catch (e) {
			return formFailure(e);
		}
	}
};

/** DOCX, PDF or one HTML file (#238). */
function formatOf(v: FormDataEntryValue | null): FindingsFormat {
	return v === 'pdf' ? 'pdf' : v === 'html' ? 'html' : 'docx';
}
