import { listArtifacts } from '#lib/domain/artifacts.ts';
import { findingScaleOf } from '#lib/domain/engagements.ts';
import { unitCards } from '#lib/domain/findings.ts';
import {
	acceptResponse,
	answerable,
	listResponses,
	recordResponse,
	rejectResponse,
	settleDispute
} from '#lib/domain/responses.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

/** The corrective action plan (#166): each approved non-conformity and the auditee's answer to it. */
export const load: PageServerLoad = ({ params }) => {
	const app = appDatabase();
	const cards = new Map(unitCards(app, params.e).map((c) => [c.unitId, c]));
	const answers = new Map(listResponses(app, params.e).map((r) => [r.findingId, r]));
	return {
		items: answerable(app, params.e).map((f) => {
			const c = cards.get(f.unitId);
			return {
				findingId: f.id,
				refCode: f.refCode,
				grade: f.value?.label ?? '',
				valueId: f.value?.id ?? null,
				requirement: c ? `${c.refCode} ${c.title}` : '',
				statement: f.statement ?? f.rationale ?? '',
				answer: answers.get(f.id) ?? null
			};
		}),
		scale: findingScaleOf(app, params.e).map((v) => ({ id: v.id, label: v.label })),
		documents: listArtifacts(app, params.e)
			.filter((a) => a.state === 'received' && a.kind !== 'generated_report')
			.reverse()
			.map((a) => ({ id: a.id, name: `${a.registerCode ? `${a.registerCode} ` : ''}${a.displayName}` }))
	};
};

const FIELDS = [
	'decision',
	'dispute_reason',
	'correction',
	'root_cause',
	'action',
	'owner',
	'due_date',
	'received_on'
];

export const actions: Actions = {
	record: async ({ request, locals, params }) => {
		const data = await request.formData();
		const finding = String(data.get('finding'));
		const values = Object.fromEntries(FIELDS.map((k) => [k, String(data.get(k) ?? '')]));
		try {
			recordResponse(appDatabase(), uiActor(locals), params.e, finding, {
				...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v || null])),
				decision: values.decision || 'accepted'
			});
			return { success: 'Answer saved.', finding };
		} catch (e) {
			return formFailure(e, { ...values, finding });
		}
	},
	accept: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			acceptResponse(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Answer accepted.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	reject: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			rejectResponse(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Proposal rejected.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	settle: async ({ request, locals, params }) => {
		const data = await request.formData();
		const finding = String(data.get('finding'));
		try {
			settleDispute(appDatabase(), uiActor(locals), params.e, finding, {
				outcome: data.get('outcome') === 'changed' ? 'changed' : 'upheld',
				valueId: String(data.get('value') ?? '') || null,
				reason: String(data.get('reason') ?? '')
			});
			return { success: 'Decision on the dispute saved.', finding };
		} catch (e) {
			return formFailure(e, { finding });
		}
	}
};
