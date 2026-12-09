import { listArtifacts } from '#lib/domain/artifacts.ts';
import {
	buildFindingsReport,
	exportCapTemplate,
	exportFindingsReport,
	reportChecks,
	type ReportFormat
} from '#lib/domain/reports.ts';
import { markdownToHtml } from '#lib/reports/render.ts';
import { getEngagement, setReportBasis } from '#lib/domain/engagements.ts';
import { listLimitations, setLimitationTreatment } from '#lib/domain/limitations.ts';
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
	const gapIds = new Set(checks.flatMap((c) => c.gaps.map((g) => g.findingId)));
	return {
		...d,
		cards: d.cards.filter((c) => c.finding?.status === 'approved'),
		// Written right in the scope check (#194).
		basis: { objective: basis.objective, exclusions: basis.exclusions },
		// What could not be verified, per limitation with its requirements: excluded or not verifiable (#194).
		notVerified: listLimitations(app, params.e)
			.filter((l) => !l.proposed)
			.map((l) => ({
				id: l.id,
				refCode: l.refCode,
				text: l.text,
				reason: l.reason,
				excluded: l.excluded,
				requirements: d.cards
					.filter((c) => c.finding?.value?.code === 'na' && c.finding.limitationIds.includes(l.id))
					.map((c) => c.refCode)
			}))
			.filter((l) => l.requirements.length),
		includeDrafts,
		versions,
		next,
		checks,
		// The findings those checks list, each opened in the check with its evidence and requirement (#200).
		gapCards: d.cards.filter((c) => !!c.finding && gapIds.has(c.finding.id)),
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
	// Exclude what a limitation covers from the audit scope, or report it as not verifiable (#194).
	treatment: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const l = setLimitationTreatment(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				data.get('treatment') === 'excluded' ? 'excluded' : 'not_verifiable'
			);
			return {
				success: `${l.refCode} ${l.excluded ? 'is excluded from the audit scope' : 'is reported as not verifiable'}.`
			};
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
