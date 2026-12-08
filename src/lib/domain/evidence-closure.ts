import type { AppDatabase } from '#lib/db/client.ts';
import { ValidationError } from './errors';
import { findingDefinition, fillFindingGap, unitCards } from './findings';
import { requireHuman } from './guards';
import { addLimitation, listLimitations, type Limitation } from './limitations';
import { listEvidence, updateEvidence } from './planning';
import { updateEntity, type Actor } from './write';

/**
 * Evidence the auditee will not provide (#193): closed with the reason, so nothing is expected any more,
 * and optionally recorded as a limitation that the Not verified findings on its requirements name.
 */

export interface CloseInput {
	reason: string;
	/** No limitation, a new one made from the items and the reason, or an existing one by id. */
	limitation?: 'none' | 'new' | string;
}

export interface CloseResult {
	closed: number;
	limitation: Limitation | null;
	/** Not verified findings that now name the limitation. */
	named: number;
}

/** Still expected: what step 4.3 counts. A partly received item stays partly received. */
const OPEN = new Set(['planned', 'promised']);

export function closeEvidence(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	ids: string[],
	input: CloseInput
): CloseResult {
	requireHuman(actor, 'Closing planned evidence');
	const reason = (input.reason ?? '').trim();
	if (!reason) throw new ValidationError('Say why it will not be provided.', { reason: 'Required' });
	const wanted = new Set(ids.filter(Boolean));
	if (!wanted.size) throw new ValidationError('Select the planned evidence to close.');
	const items = listEvidence(app, engagementId).filter((x) => wanted.has(x.id) && !x.proposed);
	if (items.length !== wanted.size) throw new ValidationError('Select planned evidence of this engagement.');
	const open = items.filter((x) => OPEN.has(x.status));
	if (!open.length)
		throw new ValidationError(
			'The selected evidence is no longer expected: received, partly received or closed.'
		);

	return app.sqlite.transaction(() => {
		for (const x of open)
			updateEvidence(app, actor, engagementId, x.id, x.version, { status: 'missing', closed_reason: reason });

		let limitation: Limitation | null = null;
		const choice = input.limitation ?? 'none';
		if (choice === 'new') {
			const what = open.map((x) => `${x.refCode} ${x.text}`.trim()).join('; ');
			limitation = addLimitation(app, actor, engagementId, {
				text: `Not provided: ${what}`.slice(0, 2000),
				reason: reason.slice(0, 2000)
			});
		} else if (choice !== 'none') {
			limitation = listLimitations(app, engagementId).find((l) => l.id === choice) ?? null;
			if (!limitation) throw new ValidationError('Choose a limitation of this engagement.');
		}

		let named = 0;
		if (limitation) {
			// Not verified findings on these requirements name it: drafts get it added, approved ones
			// that name none get it as their gap filled (#194). AI's proposals are left to the auditor.
			const requirements = new Set(open.flatMap((x) => x.requirementIds));
			for (const c of unitCards(app, engagementId)) {
				const f = c.finding;
				if (!f || f.value?.code !== 'na' || !requirements.has(c.requirementId)) continue;
				if (f.limitationIds.includes(limitation.id)) continue;
				if (f.status === 'draft') {
					updateEntity(
						app,
						actor,
						findingDefinition,
						f.id,
						f.version,
						{ limitation_ids: [...f.limitationIds, limitation.id] },
						`Limitation ${limitation.refCode} named`
					);
					named++;
				} else if (f.status === 'approved' && !f.limitationIds.length) {
					fillFindingGap(app, actor, engagementId, f.id, { limitationIds: [limitation.id] });
					named++;
				}
			}
		}
		return { closed: open.length, limitation, named };
	})();
}
