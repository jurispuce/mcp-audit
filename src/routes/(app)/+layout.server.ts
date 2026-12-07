import { budgetLine, cachedGatewayUsage } from '#lib/domain/ai-budget.ts';
import { getUser, isAdmin } from '#lib/domain/users.ts';
import { appDatabase } from '#lib/server/db.ts';
import { requireUser, uiActor } from '#lib/server/http.ts';
import { APP_VERSION, versionLine } from '#lib/version.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	const user = requireUser(locals);
	const app = appDatabase();
	return {
		// The AI budget left, for admins only, at the foot of the rail (#158); a minute old at most.
		aiBudget: isAdmin(app, uiActor(locals)) ? budgetLine(await cachedGatewayUsage(app)) : null,
		user,
		version: APP_VERSION,
		// Shown at the foot of the rail and on Settings, so anyone can say which build they use (#153).
		versionLine: versionLine(),
		// The first-time welcome (#84), until the person dismisses it.
		welcome: !getUser(app, user.id).welcomed
	};
};
