import type { AppDatabase } from '#lib/db/client.ts';
import { registerTextArtifact, uploadArtifacts, type Artifact, type UploadFile } from './artifacts';
import { getEngagement } from './engagements';
import { ValidationError } from './errors';
import { addEvidenceLink, listLinks, type Sufficiency } from './execution';
import { findingDefinition, unitCard } from './findings';
import { requireHuman } from './guards';
import { addEvent, addEvidence, listEvents } from './planning';
import { updateEntity, type Actor } from './write';

/**
 * Evidence the auditor adds while deciding a finding (#179): a note, screenshots or files, stored as
 * documents of the engagement with their evidence register IDs and linked, as confirmed, to the planned
 * evidence they support. From then on they are evidence like any other: in the evidence list, the
 * documents, the report and what Reword with AI reads.
 */

export interface FindingEvidenceInput {
	note?: string | null;
	files?: UploadFile[];
	/** Planned evidence of the unit this supports. */
	itemIds?: string[];
	/** Or a new planned evidence item, described in a few words. */
	newItem?: string | null;
	sufficiency?: Sufficiency;
}

export interface FindingEvidenceResult {
	artifacts: Artifact[];
	itemIds: string[];
	/** Files already in the engagement: the existing document is linked instead. */
	duplicates: string[];
}

const FINDINGS_REVIEW = 'Findings review';

/** Where new planned evidence for a requirement goes: its latest held event, or a Findings review event. */
function eventFor(app: AppDatabase, actor: Actor, engagementId: string, requirementId: string): string {
	const held = listEvents(app, engagementId)
		.filter((x) => !x.proposed && x.status === 'held' && x.requirementIds.includes(requirementId))
		.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
	if (held[0]) return held[0].id;
	const review = listEvents(app, engagementId).find((x) => !x.proposed && x.title === FINDINGS_REVIEW);
	if (review) return review.id;
	return addEvent(app, actor, engagementId, {
		title: FINDINGS_REVIEW,
		format: 'document_review',
		status: 'held',
		date: new Date().toISOString().slice(0, 10),
		requirement_ids: [requirementId]
	}).id;
}

export async function addFindingEvidence(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	unitId: string,
	input: FindingEvidenceInput
): Promise<FindingEvidenceResult> {
	requireHuman(actor, 'Adding evidence to a finding');
	getEngagement(app, engagementId);
	const card = unitCard(app, engagementId, unitId);
	if (card.finding?.status === 'approved')
		throw new ValidationError('This finding is approved and locked. Reopen it to add evidence.');
	const note = (input.note ?? '').trim();
	const files = (input.files ?? []).filter((f) => f.bytes.length > 0);
	if (!note && !files.length) throw new ValidationError('Write a note or add a file.', { note: 'Required' });
	if (note.length > 20_000) throw new ValidationError('Keep the note under 20,000 characters.');
	const own = new Set(card.evidence.map((x) => x.id));
	const chosen = [...new Set(input.itemIds ?? [])];
	if (chosen.some((id) => !own.has(id)))
		throw new ValidationError('Choose planned evidence of this requirement.', { items: 'Unknown' });
	const newItem = (input.newItem ?? '').trim();
	if (!chosen.length && !newItem && card.evidence.length)
		throw new ValidationError('Choose the planned evidence it supports, or describe new planned evidence.', {
			items: 'Required'
		});
	const sufficiency = input.sufficiency ?? 'supports';
	const ref = `${card.refCode} ${card.title}`;

	// Files first (they may be refused); then the note, the planned evidence and the links together.
	const uploaded = files.length ? await uploadArtifacts(app, actor, filesDir, engagementId, files) : [];
	const failed = uploaded.filter((u) => u.error);
	if (failed.length) throw new ValidationError(failed.map((u) => `${u.filename}: ${u.error}`).join(' '));
	const artifacts = uploaded.map((u) => (u.artifact ?? u.duplicateOf)!).filter(Boolean);
	const duplicates = uploaded.filter((u) => u.duplicateOf).map((u) => u.filename);
	return app.sqlite.transaction(() => {
		if (note)
			artifacts.push(
				registerTextArtifact(app, actor, filesDir, engagementId, {
					title: `Auditor's note on ${ref} (${new Date().toISOString().slice(0, 10)})`,
					text: note,
					kind: 'record'
				})
			);
		const items = [...chosen];
		if (newItem || !items.length) {
			const eventId = eventFor(app, actor, engagementId, card.requirementId);
			items.push(
				addEvidence(app, actor, engagementId, eventId, {
					text: newItem || `Evidence the auditor added for ${ref}`,
					kind: 'record',
					requirement_ids: [card.requirementId],
					scope_id: card.scopeId
				}).id
			);
		}
		const linked = new Set(listLinks(app, engagementId).map((l) => `${l.artifactId}:${l.evidenceItemId}`));
		for (const a of artifacts)
			for (const item of items)
				if (!linked.has(`${a.id}:${item}`))
					addEvidenceLink(app, actor, engagementId, { artifactId: a.id, evidenceItemId: item, sufficiency });
		// The finding now rests on it too; "all of it" (no items named) already includes it.
		const f = card.finding;
		if (f && f.evidenceItemIds.length) {
			const next = [...new Set([...f.evidenceItemIds, ...items])];
			if (next.length !== f.evidenceItemIds.length)
				updateEntity(
					app,
					actor,
					findingDefinition,
					f.id,
					f.version,
					{ evidence_item_ids: next },
					'Evidence added'
				);
		}
		return { artifacts, itemIds: items, duplicates };
	})();
}
