import type { RequestEvent } from '@sveltejs/kit';
import { startJob } from '#lib/ai/runner.ts';
import { listArtifacts } from '#lib/domain/artifacts.ts';
import { listEvents } from '#lib/domain/planning.ts';
import { addFindingEvidence, addUnitsEvidence, NOTE_KINDS } from '#lib/domain/finding-evidence.ts';
import { acceptRevision, rejectRevision } from '#lib/domain/findings.ts';
import type { Sufficiency } from '#lib/domain/execution.ts';
import type { AppDatabase } from '#lib/db/client.ts';
import { loadConfig } from '#lib/server/config.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';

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
	}
};
