import {
	acceptAllLimitations,
	acceptLimitation,
	addLimitation,
	listLimitations,
	rejectLimitation,
	removeLimitation,
	updateLimitation
} from '#lib/domain/limitations.ts';
import { listFindings, unitCards } from '#lib/domain/findings.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

/** Limitations of the audit (#162): what could not be verified, and the findings that name each. */
export const load: PageServerLoad = ({ params }) => {
	const app = appDatabase();
	const units = new Map(unitCards(app, params.e).map((c) => [c.unitId, `${c.refCode} ${c.title}`]));
	const findings = listFindings(app, params.e);
	return {
		limitations: listLimitations(app, params.e).map((l) => ({
			...l,
			findings: findings.filter((f) => f.limitationIds.includes(l.id)).map((f) => units.get(f.unitId) ?? '')
		}))
	};
};

export const actions: Actions = {
	add: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = { text: String(data.get('text') ?? ''), reason: String(data.get('reason') ?? '') };
		try {
			const l = addLimitation(appDatabase(), uiActor(locals), params.e, {
				text: values.text,
				reason: values.reason || null
			});
			return { success: `${l.refCode} added.` };
		} catch (e) {
			return formFailure(e, { ...values, action: 'add' });
		}
	},
	save: async ({ request, locals, params }) => {
		const data = await request.formData();
		const id = String(data.get('id'));
		const values = { text: String(data.get('text') ?? ''), reason: String(data.get('reason') ?? ''), id };
		try {
			const l = updateLimitation(
				appDatabase(),
				uiActor(locals),
				params.e,
				id,
				Number(data.get('base_version')),
				{
					text: values.text,
					reason: values.reason || null
				}
			);
			return { success: `${l.refCode} saved.` };
		} catch (e) {
			return formFailure(e, { ...values, action: 'save' });
		}
	},
	remove: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			removeLimitation(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Limitation removed.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	accept: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			acceptLimitation(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Limitation accepted.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	reject: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			rejectLimitation(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Proposal rejected.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	acceptAll: async ({ locals, params }) => {
		try {
			const n = acceptAllLimitations(appDatabase(), uiActor(locals), params.e);
			return { success: `${n} ${n === 1 ? 'limitation' : 'limitations'} accepted.` };
		} catch (e) {
			return formFailure(e);
		}
	}
};
