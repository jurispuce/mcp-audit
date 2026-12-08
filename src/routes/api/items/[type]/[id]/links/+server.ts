import { json } from '@sveltejs/kit';
import { ValidationError } from '#lib/domain/errors.ts';
import { itemLinks, unlinkItem } from '#lib/domain/item-links.ts';
import { appDatabase } from '#lib/server/db.ts';
import { assertItemInContext, httpError, uiActor } from '#lib/server/http.ts';
import type { RequestHandler } from './$types';

/** Remove one link of the item (#187), from whichever end it is held. Inside an engagement only. */
export const DELETE: RequestHandler = async ({ params, request, locals, url }) => {
	try {
		const body = (await request.json()) as { key?: string };
		const app = appDatabase();
		assertItemInContext(app, url, params.type, params.id);
		const engagementId = url.searchParams.get('engagement');
		if (!engagementId) throw new ValidationError('Links are changed inside an engagement.');
		const key = String(body.key ?? '');
		// Only a link this item has: the key is not trusted on its own.
		if (!itemLinks(app, params.type, params.id, engagementId).some((l) => l.key === key && l.removable))
			throw new ValidationError('This link cannot be removed here.');
		unlinkItem(app, uiActor(locals), key, engagementId);
		return json({ links: itemLinks(app, params.type, params.id, engagementId) });
	} catch (e) {
		httpError(e);
	}
};
