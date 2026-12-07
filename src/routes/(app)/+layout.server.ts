import { getUser } from '#lib/domain/users.ts';
import { appDatabase } from '#lib/server/db.ts';
import { requireUser } from '#lib/server/http.ts';
import { APP_VERSION, versionLine } from '#lib/version.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => {
	const user = requireUser(locals);
	return {
		user,
		version: APP_VERSION,
		// Shown at the foot of the rail and on Settings, so anyone can say which build they use (#153).
		versionLine: versionLine(),
		// The first-time welcome (#84), until the person dismisses it.
		welcome: !getUser(appDatabase(), user.id).welcomed
	};
};
