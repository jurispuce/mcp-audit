import {
	acceptRewrite,
	evidenceRegister,
	rejectRewrite,
	type EvidenceFilter
} from '#lib/domain/evidence-review.ts';
import {
	EVIDENCE_STATUSES,
	KIND_LABELS,
	listEvents,
	STATUS_LABELS,
	updateEvidence
} from '#lib/domain/planning.ts';
import { CRITICALITY, listSelected } from '#lib/domain/selection.ts';
import { closeEvidence } from '#lib/domain/evidence-closure.ts';
import { listLimitations } from '#lib/domain/limitations.ts';
import { mentionOptions, type Sufficiency } from '#lib/domain/execution.ts';
import { addItemEvidence } from '#lib/domain/finding-evidence.ts';
import { startJob } from '#lib/ai/runner.ts';
import { loadConfig } from '#lib/server/config.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, formValues, uiActor } from '#lib/server/http.ts';
import { linkActions } from '#lib/server/run.ts';
import type { Actions, PageServerLoad } from './$types';

/** Run, Evidence (#132): all planned evidence across events, filtered by the address. */
export const load: PageServerLoad = ({ params, url }) => {
	const app = appDatabase();
	const get = (k: string) => url.searchParams.get(k) || null;
	const sort = get('sort');
	const filter: EvidenceFilter = {
		status: get('status'),
		event: get('event'),
		requirement: get('requirement'),
		criticality: get('criticality'),
		kind: get('kind'),
		proposals: get('proposals') === '1',
		q: get('q'),
		sort: sort === 'event' || sort === 'ref' ? sort : 'open'
	};
	const r = evidenceRegister(app, params.e, filter);
	return {
		filter,
		counts: r.counts,
		total: r.total,
		rows: r.rows.map((x) => ({ ...x, item: { ...x.item } })),
		events: listEvents(app, params.e)
			.filter((ev) => !ev.proposed)
			.map((ev) => ({ id: ev.id, title: ev.title, date: ev.date })),
		requirements: listSelected(app, params.e).map((s) => ({ id: s.requirementId, ref: s.refCode })),
		statuses: EVIDENCE_STATUSES.map((s) => [s, STATUS_LABELS[s]] as [string, string]),
		kinds: Object.entries(KIND_LABELS),
		// What a note added on a row can reference with @ or / (#198), as in event notes.
		mentions: mentionOptions(app, params.e),
		// What closing can record the gap as (#193).
		limitations: listLimitations(app, params.e)
			.filter((l) => !l.proposed)
			.map((l) => ({ id: l.id, refCode: l.refCode, text: l.text })),
		criticalities: CRITICALITY.map(
			(c) => [c, `${c.charAt(0).toUpperCase()}${c.slice(1)}`] as [string, string]
		)
	};
};

export const actions: Actions = {
	...linkActions,
	status: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = formValues(data, ['status', 'closed_reason']);
		try {
			updateEvidence(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				Number(data.get('base_version')),
				{
					status: values.status,
					...(values.status === 'missing' ? { closed_reason: values.closed_reason || null } : {})
				}
			);
			return { success: 'Evidence updated.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	// Close what the auditee will not provide (#193), several at once, optionally as a limitation.
	close: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = formValues(data, ['reason', 'limitation']);
		try {
			const r = closeEvidence(appDatabase(), uiActor(locals), params.e, data.getAll('ids').map(String), {
				reason: values.reason ?? '',
				limitation: values.limitation || 'none'
			});
			return {
				success: `${r.closed} closed as will not be provided.${r.limitation ? ` Recorded as limitation ${r.limitation.refCode}${r.named ? `, named by ${r.named} Not verified ${r.named === 1 ? 'finding' : 'findings'}` : ''}.` : ''}`
			};
		} catch (e) {
			return formFailure(e, values);
		}
	},
	// Evidence provided on its row (#198): a note, pasted screenshots and files, judged by the auditor or AI.
	addEvidence: async ({ request, locals, params }) => {
		const data = await request.formData();
		const itemId = String(data.get('id'));
		try {
			const files = await Promise.all(
				data
					.getAll('files')
					.filter((f): f is File => f instanceof File && f.size > 0)
					.map(async (f) => ({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) }))
			);
			let mentions: { type?: string; id?: string }[] = [];
			try {
				const parsed = JSON.parse(String(data.get('mentions') ?? '[]'));
				if (Array.isArray(parsed)) mentions = parsed;
			} catch {
				mentions = [];
			}
			const how = String(data.get('sufficiency') ?? 'ai');
			const sufficiency = (['supports', 'partial', 'contradicts'].includes(how) ? how : 'ai') as
				Sufficiency | 'ai';
			const app = appDatabase();
			const actor = uiActor(locals);
			const r = await addItemEvidence(app, actor, loadConfig().filesDir, params.e, itemId, {
				note: String(data.get('text') ?? ''),
				files,
				documentIds: mentions.filter((m) => m.type === 'artifact' && m.id).map((m) => String(m.id)),
				sufficiency
			});
			const ids = r.artifacts.map((a) => a.registerCode ?? a.displayName).join(', ');
			let checking = '';
			if (sufficiency === 'ai' && r.artifacts.length) {
				try {
					startJob(app, actor, {
						action: 'assess_evidence',
						context: {
							engagement_id: params.e,
							evidence_item_id: itemId,
							artifact_ids: r.artifacts.map((a) => a.id).join(',')
						}
					});
					checking = ' AI is checking it; its proposals appear on this row.';
				} catch (e) {
					checking = ` AI could not check it (${(e as Error).message}); link it yourself.`;
				}
			}
			const look = r.findings.length
				? ` Findings that may need another look: ${r.findings
						.map(
							(f) =>
								`${f.refCode ?? f.requirement}${f.status === 'approved' ? ' (approved: reopen it to change it)' : ''}`
						)
						.join(', ')}.`
				: '';
			return { success: `Added as evidence: ${ids}.${checking}${look}` };
		} catch (e) {
			return formFailure(e, { add_evidence: itemId });
		}
	},
	acceptRewrite: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const r = acceptRewrite(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: r.notNeeded ? 'Planned evidence marked not needed.' : 'Proposal accepted.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	rejectRewrite: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			rejectRewrite(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Proposal rejected.' };
		} catch (e) {
			return formFailure(e);
		}
	}
};
