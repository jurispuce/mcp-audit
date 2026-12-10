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
import { addFindingEvidence, addUnitsEvidence, NOTE_KINDS } from '#lib/domain/finding-evidence.ts';
import { acceptRevision, rejectRevision } from '#lib/domain/findings.ts';
import { listEvents, listEvidence } from '#lib/domain/planning.ts';
import { listNotes, type Sufficiency } from '#lib/domain/execution.ts';
import { startJob } from '#lib/ai/runner.ts';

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
	// Add evidence (#206): the held events a note can belong to, and the documents already received.
	const events = listEvents(app, params.e).filter((x) => !x.proposed);
	const postAudit = events.find((x) => x.postAudit) ?? null;
	const noteEvents = events
		.filter((x) => !x.postAudit && x.status === 'held')
		.map((x) => ({ id: x.id, title: x.title, date: x.date, code: x.registerCode }))
		.reverse();
	const received = listArtifacts(app, params.e)
		.filter((a) => a.state === 'received' && a.kind !== 'generated_report')
		.map((a) => ({
			id: a.id,
			code: a.registerCode,
			name: a.displayName,
			// When it was received (#206): reusing it keeps this date.
			receivedAt: (a.receivedAt ?? a.createdAt).toISOString()
		}))
		.reverse();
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
	// Add evidence on the row or for the selected (#206): a document, or a note of what the auditor saw or
	// was told, then, if asked, AI redrafts their findings from it.
	lateEvidence: async ({ request, locals, params }) => {
		const data = await request.formData();
		const units = data.getAll('unit').map(String).filter(Boolean);
		const values = { late_units: units.join(',') };
		try {
			const app = appDatabase();
			const actor = uiActor(locals);
			const files = await Promise.all(
				data
					.getAll('files')
					.filter((f): f is File => f instanceof File && f.size > 0)
					.map(async (f) => ({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) }))
			);
			let mentions: { type: string; id: string; label: string }[] = [];
			try {
				const parsed = JSON.parse(String(data.get('mentions') ?? '[]'));
				if (Array.isArray(parsed)) mentions = parsed.filter((m) => m?.type && m?.id);
			} catch {
				mentions = [];
			}
			const isNote = data.get('tab') === 'note';
			const at = String(data.get('received_at') ?? '');
			const receivedAt = !isNote && at ? Number(at) : undefined;
			const kind = String(data.get('note_kind') ?? '');
			const noteKind = (NOTE_KINDS as readonly string[]).includes(kind)
				? (kind as (typeof NOTE_KINDS)[number])
				: undefined;
			const sufficiency = (
				['supports', 'partial', 'contradicts'].includes(String(data.get('sufficiency')))
					? String(data.get('sufficiency'))
					: 'supports'
			) as Sufficiency;
			const documentIds = [
				...data.getAll('document').map(String).filter(Boolean),
				...mentions.filter((m) => m.type === 'artifact').map((m) => m.id)
			];
			const common = {
				note: String(data.get('text') ?? ''),
				files,
				documentIds,
				mentions,
				sufficiency,
				...(isNote ? { eventId: String(data.get('event') || 'post_audit'), noteKind } : {}),
				...(receivedAt !== undefined && Number.isFinite(receivedAt) ? { receivedAt } : {}),
				...(!isNote ? { reportLate: data.get('report_late') === 'on' } : {})
			};
			let ids: string;
			if (units.length === 1) {
				const r = await addFindingEvidence(app, actor, loadConfig().filesDir, params.e, units[0]!, {
					...common,
					itemIds: data.getAll('item').map(String),
					mentionedItemIds: mentions.filter((m) => m.type === 'evidence_item').map((m) => m.id),
					newItem: String(data.get('new_item') ?? ''),
					afterFieldwork: true
				});
				ids = [...r.artifacts.map((a) => a.registerCode ?? a.displayName)].join(', ');
			} else {
				const r = await addUnitsEvidence(app, actor, loadConfig().filesDir, params.e, units, common);
				ids = [r.event.title, ...r.artifacts.map((a) => a.registerCode ?? a.displayName)].join(', ');
			}
			let redraft = '';
			if (data.get('redraft') === '1') {
				try {
					startJob(app, actor, {
						action: 'propose_findings',
						context: { engagement_id: params.e, units: units.join(','), redraft: '1' }
					});
					redraft = ' AI is redrafting the finding; the redraft appears on the row for you to accept.';
				} catch (e) {
					redraft = ` AI could not redraft it (${(e as Error).message}).`;
				}
			}
			return { success: `Evidence added${ids ? `: ${ids}` : ''}.${redraft}` };
		} catch (e) {
			return formFailure(e, values);
		}
	},
	// AI's redraft of an approved finding (#206): accepted and approved again in one step, or rejected.
	acceptRedraft: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const f = acceptRevision(appDatabase(), uiActor(locals), params.e, String(data.get('id')), {
				...(data.has('statement') ? { statement: String(data.get('statement') ?? '') } : {}),
				...(data.has('rationale') ? { rationale: String(data.get('rationale') ?? '') } : {}),
				...(data.get('finding_value_id') ? { findingValueId: String(data.get('finding_value_id')) } : {})
			});
			return { success: `${f.refCode ?? 'The finding'} is approved as you concluded it.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	rejectRedraft: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const f = rejectRevision(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: `${f.refCode ?? 'The finding'}: redraft rejected; the approved finding stays.` };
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
