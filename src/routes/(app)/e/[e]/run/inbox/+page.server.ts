import { artifactExtra } from '#lib/domain/artifacts.ts';
import { inbox } from '#lib/domain/execution.ts';
import { listEvents } from '#lib/domain/planning.ts';
import { appDatabase } from '#lib/server/db.ts';
import { captureAction, earlierVersions, linkActions, pickerData, versionActions } from '#lib/server/run.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => {
	const app = appDatabase();
	const events = new Map(listEvents(app, params.e).map((e) => [e.id, e.title]));
	return {
		items: inbox(app, params.e).map((a) => ({
			id: a.id,
			title: a.displayName,
			registerCode: a.registerCode,
			filename: a.filename,
			kind: a.kind,
			origin: a.origin,
			eventId: a.eventId,
			eventTitle: a.eventId ? (events.get(a.eventId) ?? null) : null,
			// The image and what it shows (#160).
			...(({ imageUrl, description }) => ({ imageUrl, description }))(artifactExtra(a, params.e))
		})),
		picker: pickerData(params.e),
		earlier: earlierVersions(params.e)
	};
};

export const actions: Actions = { ...linkActions, ...versionActions, capture: captureAction };
