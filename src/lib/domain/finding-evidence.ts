import type { AppDatabase } from '#lib/db/client.ts';
import {
	listArtifacts,
	registerTextArtifact,
	uploadArtifacts,
	type Artifact,
	type UploadFile
} from './artifacts';
import { getEngagement } from './engagements';
import { ValidationError } from './errors';
import { addEvidenceLink, addNote, listLinks, type Sufficiency } from './execution';
import { findingDefinition, unitCard, unitCards } from './findings';
import { requireHuman } from './guards';
import { addEvent, addEvidence, listEvents, listEvidence } from './planning';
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
	/** Planned evidence the note mentions (#181): it supports those of this unit too. */
	mentionedItemIds?: string[];
	/** Documents the note mentions (#181): linked as evidence with it. */
	documentIds?: string[];
	/** Or a new planned evidence item, described in a few words. */
	newItem?: string | null;
	sufficiency?: Sufficiency;
	/** It came from a meeting outside the plan (#182): recorded as a held event with its own ID. */
	meeting?: MeetingInput | null;
	/** What the note mentions (#181), kept on the meeting's note. */
	mentions?: { type: string; id: string; label: string }[];
}

export interface MeetingInput {
	title: string;
	date: string;
	/** interview, walkthrough, site_visit or other. */
	format: string;
	participants?: string | null;
}

const MEETING_FORMATS = ['interview', 'walkthrough', 'site_visit', 'other'];

export interface FindingEvidenceResult {
	artifacts: Artifact[];
	itemIds: string[];
	/** Files already in the engagement: the existing document is linked instead. */
	duplicates: string[];
	/** The meeting recorded (#182), with its evidence ID. */
	meeting: { id: string; registerCode: string | null } | null;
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
	const documents = listArtifacts(app, engagementId).filter(
		(a) => (input.documentIds ?? []).includes(a.id) && a.state === 'received'
	);
	const meeting = input.meeting ?? null;
	if (meeting) {
		if (!meeting.title?.trim()) throw new ValidationError('Name the meeting.', { meeting_title: 'Required' });
		if (!/^\d{4}-\d{2}-\d{2}$/.test(meeting.date ?? ''))
			throw new ValidationError('Give the meeting’s date.', { meeting_date: 'A date' });
		if (!MEETING_FORMATS.includes(meeting.format))
			throw new ValidationError('An interview, walkthrough, site visit or other meeting.');
	}
	if (!note && !files.length && !documents.length)
		throw new ValidationError('Write a note or add a file.', { note: 'Required' });
	if (note.length > 20_000) throw new ValidationError('Keep the note under 20,000 characters.');
	const own = new Set(card.evidence.map((x) => x.id));
	const chosen = [
		...new Set([...(input.itemIds ?? []), ...(input.mentionedItemIds ?? []).filter((id) => own.has(id))])
	];
	if (chosen.some((id) => !own.has(id)))
		throw new ValidationError('Choose planned evidence of this requirement.', { items: 'Unknown' });
	const newItem = (input.newItem ?? '').trim();
	if (!chosen.length && !newItem && !meeting && card.evidence.length)
		throw new ValidationError('Choose the planned evidence it supports, or describe new planned evidence.', {
			items: 'Required'
		});
	const sufficiency = input.sufficiency ?? 'supports';
	const ref = `${card.refCode} ${card.title}`;

	// A meeting outside the plan (#182) is a held event first, so the files are captured at it.
	const event = meeting
		? addEvent(app, actor, engagementId, {
				title: meeting.title.trim(),
				format: meeting.format,
				date: meeting.date,
				status: 'held',
				participants_note: meeting.participants?.trim() || null,
				requirement_ids: [card.requirementId]
			})
		: null;
	// Files first (they may be refused); then the note, the planned evidence and the links together.
	const uploaded = files.length
		? await uploadArtifacts(
				app,
				actor,
				filesDir,
				engagementId,
				files,
				// Evidence for a finding, not a document of the auditee's to recognise (#189).
				event ? { eventId: event.id, kind: 'evidence' } : { kind: 'evidence' }
			)
		: [];
	const failed = uploaded.filter((u) => u.error);
	if (failed.length) throw new ValidationError(failed.map((u) => `${u.filename}: ${u.error}`).join(' '));
	const artifacts = [...uploaded.map((u) => (u.artifact ?? u.duplicateOf)!).filter(Boolean), ...documents];
	const duplicates = uploaded.filter((u) => u.duplicateOf).map((u) => u.filename);
	return app.sqlite.transaction(() => {
		// At a meeting the note is the meeting's note; otherwise a note document with its own ID.
		if (note && event)
			addNote(app, actor, engagementId, event.id, {
				type: 'note',
				text: note,
				mentions: (input.mentions ?? []).filter((m) => m.id) as never
			});
		else if (note)
			artifacts.push(
				registerTextArtifact(app, actor, filesDir, engagementId, {
					title: `Auditor's note on ${ref} (${new Date().toISOString().slice(0, 10)})`,
					text: note,
					kind: 'record'
				})
			);
		const items = [...chosen];
		if (event)
			// What the meeting showed is received evidence of its own, cited by the meeting's ID.
			items.push(
				addEvidence(app, actor, engagementId, event.id, {
					text: newItem || `${event.title}: what it showed about ${ref}`,
					kind: meeting!.format === 'interview' ? 'testimony' : 'observation',
					requirement_ids: [card.requirementId],
					scope_id: card.scopeId,
					status: 'received'
				}).id
			);
		else if (newItem || !items.length) {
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
		return {
			artifacts,
			itemIds: items,
			duplicates,
			meeting: event ? { id: event.id, registerCode: event.registerCode } : null
		};
	})();
}

// ---- Evidence provided on its planned evidence row, Run, Evidence (#198)

export interface ItemEvidenceInput {
	note?: string | null;
	files?: UploadFile[];
	/** Documents the note mentions (#181): linked as evidence with it. */
	documentIds?: string[];
	/** How well it supports the item, or "ai": AI judges and proposes the link and the status. */
	sufficiency: Sufficiency | 'ai';
}

export interface ItemEvidenceResult {
	artifacts: Artifact[];
	duplicates: string[];
	/** Findings on the item's requirements that may need another look. */
	findings: { id: string; refCode: string | null; requirement: string; status: string }[];
}

export async function addItemEvidence(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	itemId: string,
	input: ItemEvidenceInput
): Promise<ItemEvidenceResult> {
	requireHuman(actor, 'Adding evidence');
	const item = listEvidence(app, engagementId).find((x) => x.id === itemId && !x.proposed);
	if (!item) throw new ValidationError('Choose planned evidence of this engagement.');
	const note = (input.note ?? '').trim();
	const files = (input.files ?? []).filter((f) => f.bytes.length > 0);
	const documents = listArtifacts(app, engagementId).filter(
		(a) => (input.documentIds ?? []).includes(a.id) && a.state === 'received'
	);
	if (!note && !files.length && !documents.length)
		throw new ValidationError('Write a note or add a file.', { note: 'Required' });
	if (note.length > 20_000) throw new ValidationError('Keep the note under 20,000 characters.');
	const uploaded = files.length
		? await uploadArtifacts(app, actor, filesDir, engagementId, files, {
				eventId: item.eventId,
				kind: 'evidence'
			})
		: [];
	const failed = uploaded.filter((u) => u.error);
	if (failed.length) throw new ValidationError(failed.map((u) => `${u.filename}: ${u.error}`).join(' '));
	const artifacts = [...uploaded.map((u) => (u.artifact ?? u.duplicateOf)!).filter(Boolean), ...documents];
	const duplicates = uploaded.filter((u) => u.duplicateOf).map((u) => u.filename);
	return app.sqlite.transaction(() => {
		if (note)
			artifacts.push(
				registerTextArtifact(app, actor, filesDir, engagementId, {
					title: `Auditor's note on ${item.refCode} (${new Date().toISOString().slice(0, 10)})`,
					text: note,
					kind: 'record',
					eventId: item.eventId
				})
			);
		// A chosen sufficiency is the auditor's judgement: confirmed links, and the status follows. Left
		// to AI, nothing is linked yet; the run proposes the links and the status.
		if (input.sufficiency !== 'ai') {
			const linked = new Set(
				listLinks(app, engagementId)
					.filter((l) => l.evidenceItemId === item.id)
					.map((l) => l.artifactId)
			);
			for (const a of artifacts)
				if (!linked.has(a.id))
					addEvidenceLink(app, actor, engagementId, {
						artifactId: a.id,
						evidenceItemId: item.id,
						sufficiency: input.sufficiency
					});
		}
		const findings = unitCards(app, engagementId)
			.filter((c) => c.finding?.value && item.requirementIds.includes(c.requirementId))
			.map((c) => ({
				id: c.finding!.id,
				refCode: c.finding!.refCode,
				requirement: c.refCode,
				status: c.finding!.status
			}));
		return { artifacts, duplicates, findings };
	})();
}
