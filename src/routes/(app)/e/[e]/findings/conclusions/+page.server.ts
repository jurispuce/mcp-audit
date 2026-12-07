import { listArtifacts } from '#lib/domain/artifacts.ts';
import {
	buildFindingsReport,
	exportCapTemplate,
	exportFindingsReport,
	reportChecks,
	type ReportFormat
} from '#lib/domain/reports.ts';
import { markdownToHtml } from '#lib/reports/render.ts';
import { getEngagement } from '#lib/domain/engagements.ts';
import {
	issueReportVersion,
	listReportVersions,
	nextVersionLabel,
	responsesForReport
} from '#lib/domain/responses.ts';
import { loadConfig } from '#lib/server/config.ts';
import { appDatabase } from '#lib/server/db.ts';
import { findingActions, findingsData } from '#lib/server/findings.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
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
	return {
		...d,
		cards: d.cards.filter((c) => c.finding?.status === 'approved'),
		includeDrafts,
		versions,
		next,
		// Before you send it (#165): six checks, each with what fails.
		checks: reportChecks(appDatabase(), params.e, { includeDrafts }),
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
				format: data.get('format') === 'pdf' ? 'pdf' : 'docx',
				overrideReason: values.override_reason || null
			});
			return { success: `Version ${v.label} issued.`, issued: v.label };
		} catch (e) {
			return formFailure(e, { ...values, action: 'issue' });
		}
	},
	export: async ({ request, locals, params }) => {
		const data = await request.formData();
		const format = (data.get('format') === 'pdf' ? 'pdf' : 'docx') as ReportFormat;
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
