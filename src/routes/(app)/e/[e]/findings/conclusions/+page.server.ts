import { listArtifacts } from '#lib/domain/artifacts.ts';
import {
	buildFindingsReport,
	exportCapTemplate,
	exportFindingsReport,
	reportChecks,
	type ReportFormat
} from '#lib/domain/reports.ts';
import { markdownToHtml } from '#lib/reports/render.ts';
import { loadConfig } from '#lib/server/config.ts';
import { appDatabase } from '#lib/server/db.ts';
import { findingActions, findingsData } from '#lib/server/findings.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, url }) => {
	const d = findingsData(params.e);
	const includeDrafts = url.searchParams.get('drafts') === '1';
	const report = buildFindingsReport(appDatabase(), params.e, { includeDrafts });
	return {
		...d,
		cards: d.cards.filter((c) => c.finding?.status === 'approved'),
		includeDrafts,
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
