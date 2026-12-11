import { listArtifacts } from '#lib/domain/artifacts.ts';
import {
	buildFindingsReport,
	exportCapTemplate,
	exportFindingsReport,
	reportChecks,
	type FindingsFormat
} from '#lib/domain/reports.ts';
import { markdownToHtml } from '#lib/reports/render.ts';
import { reportParts, type WrittenField } from '#lib/reports/parts.ts';
import {
	getEngagement,
	isProposable,
	proposedKey,
	reviewReportProposal,
	REPORT_BASIS_FIELDS,
	REPORT_BASIS_LABELS,
	setReportBasis
} from '#lib/domain/engagements.ts';
import { ValidationError } from '#lib/domain/errors.ts';
import {
	issueReportVersion,
	listReportVersions,
	nextVersionLabel,
	responsesForReport
} from '#lib/domain/responses.ts';
import { reportBasisTemplates } from '#lib/domain/report-basis.ts';
import { loadConfig } from '#lib/server/config.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import { reportProposalAction } from '#lib/server/report-basis.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * The Report tab (#249): the findings report part by part as it will print, the fields the auditor writes
 * in each, and what concerns the document: export, the checks before sending, versions, earlier exports.
 */
export const load: PageServerLoad = ({ params, url }) => {
	const app = appDatabase();
	const includeDrafts = url.searchParams.get('drafts') === '1';
	const e = getEngagement(app, params.e);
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
		responses: responsesForReport(app, params.e, e.reportLanguage)
	});
	const basis = e.reportBasis;
	return {
		includeDrafts,
		versions,
		next,
		checks: reportChecks(app, params.e, { includeDrafts }),
		parts: reportParts(
			markdownToHtml(report.markdown),
			basis as Partial<Record<WrittenField, string | null>>
		),
		basis,
		version: e.version,
		templates: reportBasisTemplates(app, params.e),
		report: {
			approved: report.approved,
			drafts: report.drafts,
			units: report.units,
			nonconformities: report.cap.length,
			translated: report.translated,
			language: report.language
		},
		exports: listArtifacts(app, params.e)
			.filter(
				(a) =>
					a.kind === 'generated_report' && /^(findings-report|corrective-action-plan)/.test(a.filename ?? '')
			)
			.reverse()
			.map((a) => ({ id: a.id, filename: a.filename }))
	};
};

/** DOCX, PDF or one HTML file (#238). */
function formatOf(v: FormDataEntryValue | null): FindingsFormat {
	return v === 'pdf' ? 'pdf' : v === 'html' ? 'html' : 'docx';
}

export const actions: Actions = {
	reportProposal: reportProposalAction,
	// One written field of the report, saved where it prints (#249).
	setField: async ({ request, locals, params }) => {
		const data = await request.formData();
		const field = String(data.get('field') ?? '');
		try {
			if (!(REPORT_BASIS_FIELDS as readonly string[]).includes(field))
				throw new ValidationError('Choose a part of the report to write.');
			const k = field as (typeof REPORT_BASIS_FIELDS)[number];
			const app = appDatabase();
			setReportBasis(
				app,
				uiActor(locals),
				params.e,
				{ [k]: String(data.get('value') ?? '').trim() || null },
				Number(data.get('base_version')) || undefined
			);
			// Saved from AI's proposal, edited: the proposal is settled.
			if (
				data.get('from_proposal') === '1' &&
				isProposable(k) &&
				getEngagement(app, params.e).reportBasis[proposedKey(k)]
			)
				reviewReportProposal(app, uiActor(locals), params.e, k, 'reject');
			return { success: `${REPORT_BASIS_LABELS[k]} saved.`, saved: k };
		} catch (e) {
			return formFailure(e, { field, value: String(data.get('value') ?? '') });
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
		try {
			const a = await exportFindingsReport(
				appDatabase(),
				uiActor(locals),
				loadConfig().filesDir,
				params.e,
				formatOf(data.get('format')),
				{ includeDrafts: data.get('drafts') === '1' }
			);
			return { success: `${a.filename} is ready.`, exported: { id: a.id, filename: a.filename } };
		} catch (e) {
			return formFailure(e);
		}
	}
};
