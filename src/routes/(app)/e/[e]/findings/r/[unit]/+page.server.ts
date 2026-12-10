import { relatedUnits } from '#lib/domain/findings.ts';
import { requirementPage } from '#lib/domain/report-readiness.ts';
import { listScopes } from '#lib/domain/engagements.ts';
import { addEvidenceOptions, conclusionActions } from '#lib/server/conclusions.ts';
import { appDatabase } from '#lib/server/db.ts';
import { findingActions, findingsData } from '#lib/server/findings.ts';
import { error } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

/**
 * One requirement as a page (#212): its conclusion and AI's redraft, the clause it sits in as a tree, its
 * sub-requirements, evidence, the requirement and criteria, and the notes it rests on. Opened from the
 * requirement's name on Conclusions; back keeps the list as it was.
 */
export const load: PageServerLoad = ({ params }) => {
	const app = appDatabase();
	const d = findingsData(params.e);
	const card = d.cards.find((c) => c.unitId === params.unit);
	if (!card) error(404, 'This requirement is not in the engagement.');
	const page = requirementPage(app, params.e, params.unit);
	const { noteEvents, received } = addEvidenceOptions(app, params.e);
	const related = relatedUnits(
		app,
		params.e,
		params.unit,
		card.evidence.map((x) => x.id)
	);
	return {
		card,
		scale: d.scale,
		mentions: d.mentions,
		limitations: d.limitations,
		...page,
		related,
		noteEvents,
		received,
		multipleScopes: listScopes(app, params.e).length > 1
	};
};

export const actions: Actions = { ...findingActions, ...conclusionActions };
