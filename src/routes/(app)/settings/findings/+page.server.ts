import { error } from '@sveltejs/kit';
import { defaultScale, saveDefaultScale, TONES, type DefaultValue } from '#lib/domain/engagements.ts';
import { isAdmin } from '#lib/domain/users.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

/** The finding scale new engagements get (#164). Admins only. */
export const load: PageServerLoad = ({ locals }) => {
	const app = appDatabase();
	if (!isAdmin(app, uiActor(locals)))
		error(403, { message: 'Only an admin can change the default finding scale.' });
	return { values: defaultScale(app), tones: [...TONES] };
};

export const actions: Actions = {
	save: async ({ request, locals }) => {
		const data = await request.formData();
		try {
			const codes = data.getAll('code').map(String);
			const values: DefaultValue[] = codes.map((code, i) => ({
				code,
				label: String(data.getAll('label')[i] ?? ''),
				mark: String(data.getAll('mark')[i] ?? '') || null,
				meaning: String(data.getAll('meaning')[i] ?? '') || null,
				tone: String(data.getAll('tone')[i] ?? 'neutral') as DefaultValue['tone'],
				is_nonconformity: data.getAll('nonconformity').map(String).includes(code),
				active: data.getAll('active').map(String).includes(code)
			}));
			const added = String(data.get('new_label') ?? '').trim();
			if (added)
				values.push({
					code:
						added
							.toLowerCase()
							.replace(/[^a-z0-9]+/g, '_')
							.replace(/^_|_$/g, '')
							.slice(0, 20) || 'value',
					label: added,
					mark: String(data.get('new_mark') ?? '') || null,
					meaning: String(data.get('new_meaning') ?? '') || null,
					tone: 'neutral',
					is_nonconformity: data.get('new_nonconformity') === 'on',
					active: true
				});
			saveDefaultScale(appDatabase(), uiActor(locals), values);
			return { success: 'Default finding scale saved. New engagements get it; existing ones keep theirs.' };
		} catch (e) {
			return formFailure(e);
		}
	}
};
