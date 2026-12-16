import { listEngagements } from '#lib/domain/engagements.ts';
import { NotFoundError } from '#lib/domain/errors.ts';
import { libraryGraph } from '#lib/domain/library-graph.ts';
import { appDatabase } from '#lib/server/db.ts';
import type { PageServerLoad } from './$types';

/** Library, Relationships (#266): the whole library graph, plus one engagement's internal requirements. */
export const load: PageServerLoad = ({ url }) => {
	const app = appDatabase();
	const engagementId = url.searchParams.get('e');
	let graph;
	try {
		graph = libraryGraph(app, { engagementId });
	} catch (e) {
		if (!(e instanceof NotFoundError)) throw e;
		graph = libraryGraph(app);
	}
	return {
		graph,
		engagements: listEngagements(app).map((e) => ({ id: e.id, name: e.name, auditee: e.auditeeName }))
	};
};
