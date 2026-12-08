import type { AppDatabase } from '#lib/db/client.ts';
import { getEngagementArtifact } from './artifacts';
import { ValidationError } from './errors';
import { linkToMany } from './evidence-review';
import { SUFFICIENCY, type Sufficiency } from './execution';
import { listInternal, type InternalRequirement } from './internal';
import { joinCandidates } from './mentioned';
import { addEvidence, listEvents, listEvidence } from './planning';
import { entityDefinition } from './registry';
import { listSelected } from './selection';
import { readRow, updateEntity, type Actor } from './write';

/**
 * Evidence for an internal requirement (#191), from its own sheet: the planned evidence that tests
 * it, the documents linked to that evidence with how well they support it, and two ways to add one.
 * A document is always linked through planned evidence, so coverage and findings see it as before.
 */

export interface InternalEvidence {
	internal: { id: string; refCode: string; title: string };
	/** Planned evidence that tests it, with the documents linked to each. */
	testing: {
		id: string;
		label: string;
		documents: {
			id: string;
			label: string;
			sufficiency: Sufficiency;
			locator: string | null;
			proposed: boolean;
		}[];
	}[];
	/** What the forms offer. */
	options: {
		documents: { id: string; label: string }[];
		evidence: { id: string; label: string }[];
		events: { id: string; label: string }[];
	};
}

function internalOf(app: AppDatabase, engagementId: string, id: string): InternalRequirement | null {
	return listInternal(app, engagementId).find((r) => r.id === id) ?? null;
}

/** Null when the requirement is not an internal requirement of this engagement. */
export function internalEvidence(
	app: AppDatabase,
	engagementId: string,
	id: string
): InternalEvidence | null {
	const r = internalOf(app, engagementId, id);
	if (!r) return null;
	const evidence = listEvidence(app, engagementId).filter((x) => !x.proposed);
	const label = (x: { refCode: string; text: string }) => `${x.refCode} ${x.text}`;
	const testing = evidence
		.filter((x) => x.internalIds.includes(id))
		.map((x) => {
			const links = app.sqlite
				.prepare(
					`SELECT l.artifact_id, l.sufficiency, l.locator, l.status, a.register_code, a.title, a.filename
					   FROM evidence_link l JOIN artifact a ON a.id = l.artifact_id
					  WHERE l.deleted = 0 AND a.deleted = 0 AND l.evidence_item_id = ?`
				)
				.all(x.id) as {
				artifact_id: string;
				sufficiency: Sufficiency;
				locator: string | null;
				status: string;
				register_code: string | null;
				title: string | null;
				filename: string | null;
			}[];
			return {
				id: x.id,
				label: label(x),
				documents: links.map((l) => ({
					id: l.artifact_id,
					label: [l.register_code, l.title || l.filename].filter(Boolean).join(' '),
					sufficiency: l.sufficiency,
					locator: l.locator,
					proposed: l.status === 'proposed'
				}))
			};
		});
	return {
		internal: { id: r.id, refCode: r.refCode, title: r.title },
		testing,
		options: {
			documents: joinCandidates(app, engagementId),
			evidence: evidence
				.filter((x) => !x.internalIds.includes(id))
				.map((x) => ({ id: x.id, label: label(x) })),
			events: listEvents(app, engagementId)
				.filter((ev) => !ev.proposed)
				.map((ev) => ({ id: ev.id, label: [ev.title, ev.date].filter(Boolean).join(' · ') }))
		}
	};
}

function requireInternal(app: AppDatabase, engagementId: string, id: string): InternalRequirement {
	const r = internalOf(app, engagementId, id);
	if (!r) throw new ValidationError('Choose an internal requirement of this engagement.');
	return r;
}

/** Planned evidence now tests the internal requirement too. */
export function addTestingEvidence(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	internalId: string,
	evidenceItemId: string
): void {
	requireInternal(app, engagementId, internalId);
	const def = entityDefinition('evidence_item');
	const row = readRow(app, def, evidenceItemId);
	if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
		throw new ValidationError('Choose planned evidence of this engagement.', { evidence: 'Unknown' });
	const ids = JSON.parse(String(row.internal_ids || '[]')) as string[];
	if (ids.includes(internalId)) return;
	updateEntity(app, actor, def, evidenceItemId, Number(row.current_version), {
		internal_ids: [...ids, internalId]
	});
}

/**
 * A document shows the internal requirement is met (or partly, or not): linked through planned
 * evidence that tests it, an existing one or a new one on the chosen event.
 */
export function linkDocumentToInternal(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	internalId: string,
	input: {
		artifactId: string;
		sufficiency: string;
		locator?: string | null;
		evidenceItemId?: string | null;
		eventId?: string | null;
	}
): { evidenceItemId: string } {
	const r = requireInternal(app, engagementId, internalId);
	getEngagementArtifact(app, engagementId, input.artifactId);
	if (!(SUFFICIENCY as readonly string[]).includes(input.sufficiency))
		throw new ValidationError('Say how well it supports it.', { sufficiency: 'Required' });
	const details = { sufficiency: input.sufficiency as Sufficiency, locator: input.locator || null };
	return app.sqlite.transaction(() => {
		let itemId = input.evidenceItemId || null;
		if (itemId) addTestingEvidence(app, actor, engagementId, internalId, itemId);
		else {
			if (!input.eventId)
				throw new ValidationError('Choose the event the evidence belongs to.', { event: 'Required' });
			// The new planned evidence serves the selected requirements the internal one implements.
			const selected = new Set(listSelected(app, engagementId).map((s) => s.requirementId));
			itemId = addEvidence(app, actor, engagementId, input.eventId, {
				text: `${r.refCode} ${r.title}`,
				internal_ids: [internalId],
				requirement_ids: r.implements.map((l) => l.other.id).filter((x) => selected.has(x))
			}).id;
		}
		linkToMany(app, actor, engagementId, input.artifactId, [itemId], details);
		return { evidenceItemId: itemId };
	})();
}
