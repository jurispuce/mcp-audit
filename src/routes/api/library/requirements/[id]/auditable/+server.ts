import { setAuditable } from '#lib/domain/library.ts';
import { appDatabase } from '#lib/server/db.ts';
import { uiActor } from '#lib/server/http.ts';
import { answer, body } from '#lib/server/json.ts';
import type { RequestHandler } from './$types';

/** Mark this requirement as auditable, or as a heading only that is not audited (#243). */
export const PUT: RequestHandler = async (event) => {
	const b = await body<{ auditable: boolean; baseVersion: number }>(event);
	return answer(() => ({
		requirement: setAuditable(
			appDatabase(),
			uiActor(event.locals),
			event.params.id,
			Number(b.baseVersion),
			b.auditable !== false
		).row
	}));
};
