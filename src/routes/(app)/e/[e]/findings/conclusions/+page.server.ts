import { listArtifacts } from '#lib/domain/artifacts.ts';
import {
	buildFindingsReport,
	exportCapTemplate,
	exportFindingsReport,
	reportChecks,
	type ReportFormat
} from '#lib/domain/reports.ts';
import { markdownToHtml } from '#lib/reports/render.ts';
import { getEngagement, listScopes, setReportBasis } from '#lib/domain/engagements.ts';
import { closeEvidence } from '#lib/domain/evidence-closure.ts';
import { excludeUnits, includeUnit, reviewExclusion, unitName } from '#lib/domain/exclusions.ts';
import { nameLimitation, requirementsToReport } from '#lib/domain/report-readiness.ts';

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
	const basis = getEngagement(app, params.e).reportBasis;
	// Before you send it (#165): six checks, each with what fails.
	const checks = reportChecks(app, params.e, { includeDrafts });
	return {
		...d,
		cards: d.cards.filter((c) => c.finding?.status === 'approved'),
		// Written right in the scope check (#194).
		basis: { objective: basis.objective, exclusions: basis.exclusions },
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
	// The objective and the exclusions, from the scope check (#194); only the fields sent change.
	setBasis: async ({ request, locals, params }) => {
		const data = await request.formData();
		const input = Object.fromEntries(
			(['objective', 'exclusions'] as const)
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
	// Requirements to report (#201): name one limitation for the selected Not verified findings.
	nameLimitation: async ({ request, locals, params }) => {
		const data = await request.formData();
		const pick = String(data.get('limitation') ?? '');
		try {
			const r = nameLimitation(
				appDatabase(),
				uiActor(locals),
				params.e,
				data.getAll('finding').map(String),
				pick && pick !== 'new'
					? { limitationId: pick }
					: { text: String(data.get('text') ?? ''), reason: String(data.get('reason') ?? '') }
			);
			return {
				success: `${r.limitation.refCode} named for ${r.named} ${r.named === 1 ? 'requirement' : 'requirements'}.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	// Exclude requirements from the audit scope, with the reason the report prints (#201).
	exclude: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const r = excludeUnits(appDatabase(), uiActor(locals), params.e, data.getAll('unit').map(String), {
				reason: String(data.get('reason') ?? ''),
				closeEvidence: data.get('close_evidence') === 'on'
			});
			const what = r.excluded.length === 1 ? unitName(r.excluded[0]!) : `${r.excluded.length} requirements`;
			return {
				success: `${what} excluded from the audit scope${r.closed ? `; ${r.closed} open evidence closed as will not be provided` : ''}.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	include: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const u = includeUnit(appDatabase(), uiActor(locals), params.e, String(data.get('unit')));
			return { success: `${unitName(u)} is back in the audit scope.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	reviewExclusion: async ({ request, locals, params }) => {
		const data = await request.formData();
		const verdict = data.get('verdict') === 'reject' ? 'reject' : 'accept';
		try {
			const u = reviewExclusion(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('unit')),
				verdict,
				String(data.get('reason') ?? '')
			);
			return {
				success:
					verdict === 'accept'
						? `${unitName(u)} excluded from the audit scope.`
						: `${unitName(u)}: proposed exclusion rejected.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	// The open evidence of one requirement, closed as will not be provided (#193, #201).
	closeOpen: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const r = closeEvidence(appDatabase(), uiActor(locals), params.e, data.getAll('item').map(String), {
				reason: String(data.get('reason') ?? ''),
				limitation: 'none'
			});
			return { success: `${r.closed} evidence closed as will not be provided.` };
		} catch (e) {
			return formFailure(e);
		}
	},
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
