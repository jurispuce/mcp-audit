import type { RequestEvent } from '@sveltejs/kit';
import { startJob } from '#lib/ai/runner.ts';
import { listArtifacts } from '#lib/domain/artifacts.ts';
import { dropEvidenceFor, listEvents, setEvidenceRequirement, updateEvidence } from '#lib/domain/planning.ts';
import { addFindingEvidence, addUnitsEvidence, NOTE_KINDS } from '#lib/domain/finding-evidence.ts';
import { acceptRevision, rejectRevision } from '#lib/domain/findings.ts';
import { closeEvidence } from '#lib/domain/evidence-closure.ts';
import { excludeUnits, includeUnit, reviewExclusion, unitName } from '#lib/domain/exclusions.ts';
import { nameLimitation } from '#lib/domain/report-readiness.ts';
import type { Sufficiency } from '#lib/domain/execution.ts';
import { ValidationError } from '#lib/domain/errors.ts';
import type { AppDatabase } from '#lib/db/client.ts';
import { loadConfig } from '#lib/server/config.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, formValues, uiActor } from '#lib/server/http.ts';

/**
 * Adding evidence after fieldwork and reviewing AI's redraft (#206), shared by Conclusions and the
 * requirement page (#212).
 */

/** The held events a note can belong to, the Post-audit review, and the documents already received. */
export function addEvidenceOptions(app: AppDatabase, engagementId: string) {
	const events = listEvents(app, engagementId).filter((x) => !x.proposed);
	const postAudit = events.find((x) => x.postAudit) ?? null;
	const noteEvents = events
		.filter((x) => !x.postAudit && x.status === 'held')
		.map((x) => ({ id: x.id, title: x.title, date: x.date, code: x.registerCode }))
		.reverse();
	const received = listArtifacts(app, engagementId)
		.filter((a) => a.state === 'received' && a.kind !== 'generated_report')
		.map((a) => ({
			id: a.id,
			code: a.registerCode,
			name: a.displayName,
			// When it was received (#206): reusing it keeps this date.
			receivedAt: (a.receivedAt ?? a.createdAt).toISOString()
		}))
		.reverse();
	return { events, postAudit, noteEvents, received };
}

export const conclusionActions = {
	lateEvidence: async ({ request, locals, params }: RequestEvent) => {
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
				const r = await addFindingEvidence(app, actor, loadConfig().filesDir, String(params.e), units[0]!, {
					...common,
					itemIds: data.getAll('item').map(String),
					mentionedItemIds: mentions.filter((m) => m.type === 'evidence_item').map((m) => m.id),
					newItem: String(data.get('new_item') ?? ''),
					afterFieldwork: true
				});
				ids = [...r.artifacts.map((a) => a.registerCode ?? a.displayName)].join(', ');
			} else {
				const r = await addUnitsEvidence(app, actor, loadConfig().filesDir, String(params.e), units, common);
				ids = [r.event.title, ...r.artifacts.map((a) => a.registerCode ?? a.displayName)].join(', ');
			}
			let redraft = '';
			if (data.get('redraft') === '1') {
				try {
					startJob(app, actor, {
						action: 'propose_findings',
						context: { engagement_id: String(params.e), units: units.join(','), redraft: '1' }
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
	acceptRedraft: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const f = acceptRevision(appDatabase(), uiActor(locals), String(params.e), String(data.get('id')), {
				...(data.has('statement') ? { statement: String(data.get('statement') ?? '') } : {}),
				...(data.has('rationale') ? { rationale: String(data.get('rationale') ?? '') } : {}),
				...(data.get('finding_value_id') ? { findingValueId: String(data.get('finding_value_id')) } : {})
			});
			return { success: `${f.refCode ?? 'The finding'} is approved as you concluded it.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	rejectRedraft: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const f = rejectRevision(appDatabase(), uiActor(locals), String(params.e), String(data.get('id')));
			return { success: `${f.refCode ?? 'The finding'}: redraft rejected; the approved finding stays.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	// The evidence of one requirement, worked on from its page (#214): edit what to obtain and its status.
	evidenceEdit: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const values = formValues(data, ['text', 'status', 'promised_by', 'promised_due', 'closed_reason', 'id']);
		try {
			const status = values.status;
			const x = updateEvidence(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				String(data.get('id')),
				Number(data.get('base_version')),
				{
					// Only what the form sent: closing one as will not be provided sends no text (#216).
					...(data.has('text') ? { text: values.text } : {}),
					status,
					...(status === 'promised'
						? { promised_by: values.promised_by || null, promised_due: values.promised_due || null }
						: {}),
					...(status === 'missing' ? { closed_reason: values.closed_reason || null } : {})
				}
			);
			return { success: `${x.refCode ?? 'The evidence'} saved.`, evidence: x.id };
		} catch (e) {
			return formFailure(e, values);
		}
	},
	// Link planned evidence to the requirement, or unlink it (#214).
	evidenceLink: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const id = String(data.get('evidence') ?? '');
			if (!id) return formFailure(new ValidationError('Choose the planned evidence to link.'));
			const x = setEvidenceRequirement(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				id,
				String(data.get('requirement')),
				true
			);
			return { success: `${x.refCode ?? 'The evidence'} linked.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	evidenceUnlink: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const x = setEvidenceRequirement(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				String(data.get('id')),
				String(data.get('requirement')),
				false
			);
			return { success: `${x.refCode ?? 'The evidence'} unlinked; it stays on its event.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	// Evidence the requirement does not need (#216): unlinked, or removed when nothing else uses it.
	evidenceNotNeeded: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const r = dropEvidenceFor(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				String(data.get('id')),
				String(data.get('requirement'))
			);
			const code = r.item.refCode ?? 'The evidence';
			return {
				success: r.removed
					? `${code} removed from the plan: nothing else needs it.`
					: `${code} is no longer needed here; it stays for the other requirements.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	// The fixes of a requirement to report (#201), on Conclusions and on its own page (#225).
	// Requirements to report (#201): name one limitation for the selected Not verified findings.
	nameLimitation: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const pick = String(data.get('limitation') ?? '');
		try {
			const r = nameLimitation(
				appDatabase(),
				uiActor(locals),
				String(params.e),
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
	exclude: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const r = excludeUnits(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				data.getAll('unit').map(String),
				{
					reason: String(data.get('reason') ?? ''),
					closeEvidence: data.get('close_evidence') === 'on'
				}
			);
			const what = r.excluded.length === 1 ? unitName(r.excluded[0]!) : `${r.excluded.length} requirements`;
			return {
				success: `${what} excluded from the audit scope${r.closed ? `; ${r.closed} open evidence closed as will not be provided` : ''}.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	include: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const u = includeUnit(appDatabase(), uiActor(locals), String(params.e), String(data.get('unit')));
			return { success: `${unitName(u)} is back in the audit scope.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	reviewExclusion: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const verdict = data.get('verdict') === 'reject' ? 'reject' : 'accept';
		try {
			const u = reviewExclusion(
				appDatabase(),
				uiActor(locals),
				String(params.e),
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
	closeOpen: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const r = closeEvidence(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				data.getAll('item').map(String),
				{
					reason: String(data.get('reason') ?? ''),
					limitation: 'none'
				}
			);
			return { success: `${r.closed} evidence closed as will not be provided.` };
		} catch (e) {
			return formFailure(e);
		}
	}
};
