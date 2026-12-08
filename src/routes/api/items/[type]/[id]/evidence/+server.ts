import { json } from '@sveltejs/kit';
import { ValidationError } from '#lib/domain/errors.ts';
import {
	addTestingEvidence,
	internalEvidence,
	linkDocumentToInternal
} from '#lib/domain/internal-evidence.ts';
import { appDatabase } from '#lib/server/db.ts';
import { assertItemInContext, httpError, uiActor } from '#lib/server/http.ts';
import type { RequestHandler } from './$types';

function engagementOf(url: URL): string {
	const id = url.searchParams.get('engagement');
	if (!id) throw new ValidationError('Evidence is linked inside an engagement.');
	return id;
}

/** Evidence for an internal requirement (#191): what tests it, the documents found, what can be linked. */
export const GET: RequestHandler = ({ params, url }) => {
	try {
		const app = appDatabase();
		assertItemInContext(app, url, params.type, params.id);
		if (params.type !== 'requirement' || !url.searchParams.get('engagement')) return json({ evidence: null });
		return json({ evidence: internalEvidence(app, engagementOf(url), params.id) });
	} catch (e) {
		httpError(e);
	}
};

/** Link a document (with how well it supports it) or planned evidence to the internal requirement. */
export const POST: RequestHandler = async ({ params, request, locals, url }) => {
	try {
		const app = appDatabase();
		assertItemInContext(app, url, params.type, params.id);
		const engagementId = engagementOf(url);
		const body = (await request.json()) as Record<string, string | undefined>;
		if (body.mode === 'planned') {
			if (!body.evidenceItemId) throw new ValidationError('Choose the planned evidence.');
			addTestingEvidence(app, uiActor(locals), engagementId, params.id, body.evidenceItemId);
		} else {
			if (!body.artifactId) throw new ValidationError('Choose the document.');
			linkDocumentToInternal(app, uiActor(locals), engagementId, params.id, {
				artifactId: body.artifactId,
				sufficiency: String(body.sufficiency ?? ''),
				locator: body.locator ?? null,
				evidenceItemId: body.evidenceItemId || null,
				eventId: body.eventId || null
			});
		}
		return json({ evidence: internalEvidence(app, engagementId, params.id) });
	} catch (e) {
		httpError(e);
	}
};
