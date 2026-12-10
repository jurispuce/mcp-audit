import type { AppDatabase } from '#lib/db/client.ts';
import {
	listArtifacts,
	registerTextArtifact,
	setReceipt,
	uploadArtifacts,
	type Artifact,
	type UploadFile
} from './artifacts';
import { getEngagement } from './engagements';
import { ValidationError } from './errors';
import { addEvidenceLink, addNote, listLinks, type Sufficiency } from './execution';
import { findingDefinition, unitCard, unitCards } from './findings';
import { requireHuman } from './guards';
import { addEvent, addEvidence, listEvents, listEvidence, postAuditEvent, type PlanEvent } from './planning';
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
	/**
	 * Where the note belongs (#206): a held event it was seen at, or "post_audit" for the Post-audit review.
	 * The note is saved there, with received evidence of its own at that event.
	 */
	eventId?: string | null;
	/** What the note is (#206): what the auditor saw, was told, or a record they were shown. */
	noteKind?: 'observation' | 'testimony' | 'record';
	/** New evidence goes to the Post-audit review rather than the requirement's last held event (#206). */
	afterFieldwork?: boolean;
	/** When the auditee sent the files (#206), as the auditor records it; and whether the report says so. */
	receivedAt?: number | null;
	reportLate?: boolean;
}

export const NOTE_KINDS = ['observation', 'testimony', 'record'] as const;

/** The event a note belongs to (#206): a held event of the engagement, or the Post-audit review. */
function noteEvent(app: AppDatabase, actor: Actor, engagementId: string, eventId: string): PlanEvent {
	if (eventId === 'post_audit') return postAuditEvent(app, actor, engagementId);
	const ev = listEvents(app, engagementId).find((x) => x.id === eventId && !x.proposed);
	if (!ev) throw new ValidationError('Choose an event of this engagement.', { event: 'Unknown' });
	return ev;
}

/**
 * The received date and report choice (#206). The report choice goes on every document just added or
 * chosen; the date only on a new upload: a document received before keeps the date it was received.
 */
function recordReceipt(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	artifacts: Artifact[],
	uploaded: { artifact?: Artifact | null }[],
	input: { receivedAt?: number | null; reportLate?: boolean }
): void {
	const fresh = new Set(uploaded.flatMap((u) => (u.artifact ? [u.artifact.id] : [])));
	for (const a of new Map(artifacts.map((x) => [x.id, x])).values()) {
		const receivedAt = fresh.has(a.id) ? input.receivedAt : undefined;
		if (receivedAt === undefined && input.reportLate === undefined) continue;
		setReceipt(app, actor, engagementId, a.id, {
			...(receivedAt !== undefined ? { receivedAt } : {}),
			...(input.reportLate !== undefined ? { reportLate: input.reportLate } : {})
		});
	}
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

/**
 * Where new planned evidence for a requirement goes: its latest held event, or the Post-audit review
 * (#206), always the latter for evidence after fieldwork.
 */
function eventFor(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	requirementId: string,
	afterFieldwork = false
): string {
	const held = afterFieldwork
		? []
		: listEvents(app, engagementId)
				.filter(
					(x) =>
						!x.proposed && !x.postAudit && x.status === 'held' && x.requirementIds.includes(requirementId)
				)
				.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
	if (held[0]) return held[0].id;
	return postAuditEvent(app, actor, engagementId).id;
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
	// An approved finding takes evidence without being reopened (#206): it stays as approved, and a redraft
	// from the new evidence waits beside it for a person to accept.
	const approved = card.finding?.status === 'approved';
	const note = (input.note ?? '').trim();
	const files = (input.files ?? []).filter((f) => f.bytes.length > 0);
	const documents = listArtifacts(app, engagementId).filter(
		(a) => (input.documentIds ?? []).includes(a.id) && a.state === 'received'
	);
	const meeting = input.eventId ? null : (input.meeting ?? null);
	if (input.noteKind && !(NOTE_KINDS as readonly string[]).includes(input.noteKind))
		throw new ValidationError('An observation, testimony or a record shown.');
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
	// On Conclusions (#206) a document needs no choice: it becomes evidence of its own, named after it,
	// and AI reads it to decide how it applies. Elsewhere the auditor says what it answers.
	const documentOnly = input.afterFieldwork && (files.length > 0 || documents.length > 0);
	if (
		!chosen.length &&
		!newItem &&
		!meeting &&
		!(input.eventId && note) &&
		!documentOnly &&
		card.evidence.length
	)
		throw new ValidationError('Choose the planned evidence it supports, or describe new planned evidence.', {
			items: 'Required'
		});
	const sufficiency = input.sufficiency ?? 'supports';
	const ref = `${card.refCode} ${card.title}`;

	// A meeting outside the plan (#182) is a held event first, so the files are captured at it. A note
	// seen at an event, or after fieldwork, belongs to that event or the Post-audit review (#206).
	const event = input.eventId
		? noteEvent(app, actor, engagementId, input.eventId)
		: meeting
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
		// At a meeting the note is the meeting's note; otherwise a note document with its own ID. A note
		// always names the requirement it was added for, so the finding finds it (#206).
		if (note && event) {
			const mentions = (input.mentions ?? []).filter((m) => m.id);
			if (!mentions.some((m) => m.type === 'requirement' && m.id === card.requirementId))
				mentions.push({ type: 'requirement', id: card.requirementId, label: card.refCode });
			addNote(app, actor, engagementId, event.id, { type: 'note', text: note, mentions: mentions as never });
		} else if (note)
			artifacts.push(
				registerTextArtifact(app, actor, filesDir, engagementId, {
					title: `Auditor's note on ${ref} (${new Date().toISOString().slice(0, 10)})`,
					text: note,
					kind: 'record'
				})
			);
		const items = [...chosen];
		if (event && (meeting || note))
			// What the meeting showed is received evidence of its own, cited by the meeting's ID.
			items.push(
				addEvidence(app, actor, engagementId, event.id, {
					text:
						newItem || (input.eventId ? noteLine(note, ref) : `${event.title}: what it showed about ${ref}`),
					kind:
						input.noteKind ??
						(meeting?.format === 'interview' || event.format === 'interview' ? 'testimony' : 'observation'),
					requirement_ids: [card.requirementId],
					scope_id: card.scopeId,
					status: 'received'
				}).id
			);
		else if (newItem || !items.length) {
			const eventId =
				event?.id ?? eventFor(app, actor, engagementId, card.requirementId, input.afterFieldwork);
			items.push(
				addEvidence(app, actor, engagementId, eventId, {
					text:
						newItem ||
						(documentOnly
							? `${artifacts.map((a) => a.registerCode ?? a.displayName).join(', ')}, received for ${ref}`
							: `Evidence the auditor added for ${ref}`),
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
		recordReceipt(app, actor, engagementId, artifacts, uploaded, input);
		// The finding now rests on it too; "all of it" (no items named) already includes it. An approved
		// finding is left as it is: the redraft names the evidence it relies on (#206).
		const f = card.finding;
		if (f && !approved && f.evidenceItemIds.length) {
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

/** A note as the text of its evidence item (#206): its first line, short. */
function noteLine(note: string, ref: string): string {
	const first = note.split(/\r?\n/)[0]!.trim();
	const short = first.length > 160 ? `${first.slice(0, 157)}…` : first;
	return `${ref}: ${short}`;
}

// ---- Evidence for several requirements at once, from Conclusions (#206)

export interface UnitsEvidenceInput {
	note?: string | null;
	files?: UploadFile[];
	documentIds?: string[];
	mentions?: { type: string; id: string; label: string }[];
	/** A held event it was seen at, or "post_audit" (the default). */
	eventId?: string | null;
	noteKind?: 'observation' | 'testimony' | 'record';
	sufficiency?: Sufficiency;
	receivedAt?: number | null;
	reportLate?: boolean;
}

/**
 * One document or note for several requirements (#206): saved once at the event it belongs to (the
 * Post-audit review unless another is chosen), as received evidence of all of them, linked to its files.
 * The findings stay as they are; a redraft from it is AI's to propose.
 */
export async function addUnitsEvidence(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	unitIds: string[],
	input: UnitsEvidenceInput
): Promise<{ artifacts: Artifact[]; itemId: string; event: PlanEvent; duplicates: string[] }> {
	requireHuman(actor, 'Adding evidence');
	getEngagement(app, engagementId);
	const ids = [...new Set(unitIds.filter(Boolean))];
	const cards = unitCards(app, engagementId).filter((c) => ids.includes(c.unitId));
	if (!cards.length || cards.length !== ids.length)
		throw new ValidationError('Select requirements in scope.');
	const note = (input.note ?? '').trim();
	const files = (input.files ?? []).filter((f) => f.bytes.length > 0);
	const documents = listArtifacts(app, engagementId).filter(
		(a) => (input.documentIds ?? []).includes(a.id) && a.state === 'received'
	);
	if (!note && !files.length && !documents.length)
		throw new ValidationError('Write a note or add a file.', { note: 'Required' });
	if (note.length > 20_000) throw new ValidationError('Keep the note under 20,000 characters.');
	if (input.noteKind && !(NOTE_KINDS as readonly string[]).includes(input.noteKind))
		throw new ValidationError('An observation, testimony or a record shown.');
	const event = noteEvent(app, actor, engagementId, input.eventId || 'post_audit');
	const uploaded = files.length
		? await uploadArtifacts(app, actor, filesDir, engagementId, files, {
				eventId: event.id,
				kind: 'evidence'
			})
		: [];
	const failed = uploaded.filter((u) => u.error);
	if (failed.length) throw new ValidationError(failed.map((u) => `${u.filename}: ${u.error}`).join(' '));
	const artifacts = [...uploaded.map((u) => (u.artifact ?? u.duplicateOf)!).filter(Boolean), ...documents];
	const requirementIds = [...new Set(cards.map((c) => c.requirementId))];
	const scopes = new Set(cards.map((c) => c.scopeId));
	const refs = cards.map((c) => c.refCode).join(', ');
	return app.sqlite.transaction(() => {
		if (note) {
			const mentions = (input.mentions ?? []).filter((m) => m.id);
			for (const c of cards)
				if (!mentions.some((m) => m.type === 'requirement' && m.id === c.requirementId))
					mentions.push({ type: 'requirement', id: c.requirementId, label: c.refCode });
			addNote(app, actor, engagementId, event.id, { type: 'note', text: note, mentions: mentions as never });
		}
		const item = addEvidence(app, actor, engagementId, event.id, {
			text: note
				? noteLine(note, refs)
				: `${refs}: ${artifacts.map((a) => a.registerCode ?? a.displayName).join(', ')}`,
			kind: input.noteKind ?? (note && !artifacts.length ? 'observation' : 'record'),
			requirement_ids: requirementIds,
			scope_id: scopes.size === 1 ? [...scopes][0]! : null,
			status: artifacts.length ? 'planned' : 'received'
		});
		for (const a of artifacts)
			addEvidenceLink(app, actor, engagementId, {
				artifactId: a.id,
				evidenceItemId: item.id,
				sufficiency: input.sufficiency ?? 'supports'
			});
		recordReceipt(app, actor, engagementId, artifacts, uploaded, input);
		return {
			artifacts,
			itemId: item.id,
			event,
			duplicates: uploaded.filter((u) => u.duplicateOf).map((u) => u.filename)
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
