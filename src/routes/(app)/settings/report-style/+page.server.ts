import { error } from '@sveltejs/kit';
import { defaultScale } from '#lib/domain/engagements.ts';
import { LOGO_LIMIT, readStoredStyle, resetReportStyle, saveReportStyle } from '#lib/domain/report-style.ts';
import { isAdmin } from '#lib/domain/users.ts';
import { COLOUR_KEYS, TONES } from '#lib/reports/style.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/** How this instance's reports look (#239): logo, fonts, colours. Admins only. */
export const load: PageServerLoad = ({ locals }) => {
	const app = appDatabase();
	if (!isAdmin(app, uiActor(locals))) error(403, { message: 'Only an admin can change the report style.' });
	const stored = readStoredStyle(app);
	return {
		...stored,
		logoLimitKb: Math.round(LOGO_LIMIT / 1024),
		// Which grades of the default scale use each colour, so the labels name them.
		scale: defaultScale(app)
			.filter((v) => v.active)
			.map((v) => ({ label: v.label, tone: v.tone }))
	};
};

function guard({ locals }: RequestEvent) {
	const app = appDatabase();
	if (!isAdmin(app, uiActor(locals))) error(403, { message: 'Only an admin can change the report style.' });
	return app;
}

export const actions: Actions = {
	save: async (event) => {
		const app = guard(event);
		const data = await event.request.formData();
		const file = data.get('logo');
		try {
			const logo =
				data.get('remove_logo') === '1'
					? null
					: file instanceof File && file.size
						? { mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }
						: undefined;
			saveReportStyle(
				app,
				uiActor(event.locals),
				{
					colours: Object.fromEntries(COLOUR_KEYS.map((k) => [k, String(data.get(k) ?? '')])),
					tones: Object.fromEntries(TONES.map((t) => [t, String(data.get(`tone_${t}`) ?? '')])),
					striped: data.get('striped') === '1',
					bodyFont: String(data.get('bodyFont') ?? ''),
					headingFont: String(data.get('headingFont') ?? ''),
					logo
				},
				event.locals.user?.name ?? 'An admin'
			);
			return { success: 'Report style saved. New reports use it.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	reset: async (event) => {
		const app = guard(event);
		resetReportStyle(app, uiActor(event.locals), event.locals.user?.name ?? 'An admin');
		return { success: 'Back to the default style; the logo is removed.' };
	}
};
