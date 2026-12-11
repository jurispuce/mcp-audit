import { error } from '@sveltejs/kit';
import { readCimdPolicy, saveCimdPolicy } from '#lib/domain/oauth-cimd.ts';
import { isAdmin } from '#lib/domain/users.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

/** Which assistants may connect by their metadata document (#255). Admins only. */
export const load: PageServerLoad = ({ locals, url }) => {
	const app = appDatabase();
	if (!isAdmin(app, uiActor(locals)))
		error(403, { message: 'Only an admin changes which connectors may sign in.' });
	return { policy: readCimdPolicy(app), mcpUrl: `${url.origin}/mcp` };
};

export const actions: Actions = {
	save: async ({ request, locals }) => {
		const data = await request.formData();
		try {
			saveCimdPolicy(appDatabase(), uiActor(locals), {
				mode: String(data.get('mode') ?? 'any'),
				hosts: String(data.get('hosts') ?? '')
			});
			return { success: 'Saved.' };
		} catch (e) {
			return formFailure(e);
		}
	}
};
