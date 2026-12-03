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
		criticalities: CRITICALITY.map(
			(c) => [c, `${c.charAt(0).toUpperCase()}${c.slice(1)}`] as [string, string]
		)
	};
};

export const actions: Actions = {
	...linkActions,
	status: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = formValues(data, ['status']);
		try {
			updateEvidence(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				Number(data.get('base_version')),
				{
					status: values.status
				}
			);
			return { success: 'Evidence updated.' };
		} catch (e) {
			return formFailure(e);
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
