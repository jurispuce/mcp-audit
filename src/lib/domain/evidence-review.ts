import type { AppDatabase } from '#lib/db/client.ts';
import { NotFoundError, ValidationError } from './errors';
import {
	acceptAllLinks,
	addEvidenceLink,
	addNote,
	listLinks,
	type Note,
	type Sufficiency
} from './execution';
import { requireHuman } from './guards';
import { resolveInternal } from './internal';
import { resolveRequirementRef } from './library';
import {
	addEvidence,
	EVIDENCE_KINDS,
	getEvent,
	listEvents,
	evidenceDefinition,
	listEvidence,
	removeEvidence,
	STATUS_LABELS,
	type EvidenceItem,
	type EvidenceKind,
	type EvidenceRewrite
} from './planning';
import { listSelected } from './selection';
import { updateEntity, type Actor } from './write';

/**
 * Reviewing planned evidence while the audit runs (#121): marking an item not needed, and AI's proposal
 * to reword an unclear item or drop it. The proposal is stored on the item and changes nothing until a
 * person accepts it.
 */

const str = (v: unknown) => (v == null ? '' : String(v)).trim();

function itemOf(app: AppDatabase, engagementId: string, id: string): EvidenceItem {
	const x = listEvidence(app, engagementId).find((e) => e.id === id);
	if (!x) throw new NotFoundError('Planned evidence not found');
	return x;
}

export interface NotNeededPreview {
	/** Document links that go with the item. */
	links: number;
	/** Requirements of the item that no other planned evidence covers, by reference. */
	uncovered: string[];
}

/** What marking each item of an event not needed takes with it, for the confirmation, by item id. */
export function notNeededPreviews(
	app: AppDatabase,
	engagementId: string,
	eventId: string
): Record<string, NotNeededPreview> {
	const all = listEvidence(app, engagementId);
	const links = listLinks(app, engagementId, { eventId });
	return Object.fromEntries(
		all
			.filter((x) => x.eventId === eventId)
			.map((x) => [
				x.id,
				{
					links: links.filter((l) => l.evidenceItemId === x.id).length,
					uncovered: x.requirementIds
						.filter((r) => !all.some((o) => o.id !== x.id && o.requirementIds.includes(r)))
						.map((r) => x.requirementRefs[x.requirementIds.indexOf(r)]!)
				}
			])
	);
}

export interface NotNeededResult {
	linksRemoved: number;
	note: Note | null;
}

/**
 * Mark planned evidence not needed: it is removed (a delete flag, the reason in its history) with its
 * evidence links. A note, when given, is added to the item's event and mentions its requirements, so
 * the point stays on record.
 */
export function markNotNeeded(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	input: { reason?: string | null; note?: string | null } = {}
): NotNeededResult {
	requireHuman(actor, 'Marking planned evidence not needed');
	const x = itemOf(app, engagementId, id);
	const reason = str(input.reason);
	const noteText = str(input.note);
	return app.sqlite.transaction(() => {
		const note = noteText
			? addNote(app, actor, engagementId, x.eventId, {
					type: 'note',
					text: noteText,
					mentions: x.requirementIds.map((r, i) => ({
						type: 'requirement' as const,
						id: r,
						label: x.requirementRefs[i]!
					}))
				}).note
			: null;
		const { linksRemoved } = removeEvidence(
			app,
			actor,
			engagementId,
			id,
			reason ? `Not needed: ${reason}` : 'Not needed'
		);
		return { linksRemoved, note };
	})();
}

export interface RewriteInput {
	action: 'rewrite' | 'not_needed' | 'status';
	explanation: string;
	/** For action status (#128): what the event's notes show. */
	status?: 'received' | 'partial' | 'missing' | null;
	text?: string | null;
	kind?: string | null;
	/** Requirement ids or references; only the engagement's selected requirements. */
	requirements?: string[] | null;
	/** Internal requirements by INT code or id. */
	internal_requirements?: string[] | null;
	note?: string | null;
}

/**
 * Propose rewording planned evidence, or dropping it as not needed (#121). Written by AI (Clarify with
 * AI, or an assistant over MCP) or a person; a newer proposal replaces the one waiting.
 */
export function proposeRewrite(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	input: RewriteInput
): EvidenceItem {
	const x = itemOf(app, engagementId, id);
	const explanation = str(input.explanation);
	if (!explanation)
		throw new ValidationError('Explain what to ask for, from whom, and what good evidence looks like.', {
			explanation: 'Required'
		});
	const action = input.action === 'not_needed' || input.action === 'status' ? input.action : 'rewrite';
	const p: EvidenceRewrite = { action, explanation };
	if (action === 'status') {
		if (input.status !== 'received' && input.status !== 'partial' && input.status !== 'missing')
			throw new ValidationError('Status is received, partial or missing (will not be provided).', {
				status: 'Invalid'
			});
		if (input.status === x.status)
			throw new ValidationError(`Its status is already ${STATUS_LABELS[x.status]}.`);
		p.status = input.status;
	} else if (action === 'not_needed') {
		if (str(input.note)) p.note = str(input.note);
	} else {
		const text = str(input.text);
		if (text && text !== x.text) p.text = text;
		if (input.kind && input.kind !== x.kind) {
			if (!EVIDENCE_KINDS.includes(input.kind as EvidenceKind))
				throw new ValidationError('Kind is rule, record, observation, testimony or technical.');
			p.kind = input.kind as EvidenceKind;
		}
		if (input.requirements) {
			const selected = new Set(listSelected(app, engagementId).map((s) => s.requirementId));
			const ids = [
				...new Set(input.requirements.map((r) => resolveRequirementRef(app, r, { engagementId })))
			];
			const unknown = ids.filter((r) => !selected.has(r));
			if (unknown.length)
				throw new ValidationError('Planned evidence can only point at the selected requirements.');
			if (ids.join() !== x.requirementIds.join()) p.requirement_ids = ids;
		}
		if (input.internal_requirements) {
			const ids = resolveInternal(app, engagementId, input.internal_requirements);
			if (ids.join() !== x.internalIds.join()) p.internal_ids = ids;
		}
		if (!p.text && !p.kind && !p.requirement_ids && !p.internal_ids)
			throw new ValidationError(
				'The rewrite changes nothing: give a new text, kind, requirements or internal requirements.'
			);
	}
	updateEntity(
		app,
		actor,
		evidenceDefinition,
		id,
		x.version,
		{ rewrite_proposal: JSON.stringify(p) },
		p.action === 'status'
			? `Proposed ${STATUS_LABELS[p.status!].toLowerCase()}`
			: p.action === 'not_needed'
				? 'Proposed as not needed'
				: 'Rewrite proposed'
	);
	return itemOf(app, engagementId, id);
}

/** Accept the proposal: the rewrite becomes a new version, or the item is marked not needed with its note. */
export function acceptRewrite(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string
): { item: EvidenceItem | null; notNeeded: NotNeededResult | null } {
	requireHuman(actor, 'Accepting a proposed rewrite');
	const x = itemOf(app, engagementId, id);
	const p = x.rewrite;
	if (!p) throw new ValidationError('There is no proposal to accept.');
	if (p.action === 'status') {
		updateEntity(
			app,
			actor,
			evidenceDefinition,
			id,
			x.version,
			{
				status: p.status,
				rewrite_proposal: null,
				// What AI read in the notes is why it will not be provided (#193).
				...(p.status === 'missing' ? { closed_reason: p.explanation } : {})
			},
			`${STATUS_LABELS[p.status!]}, as proposed`
		);
		return { item: itemOf(app, engagementId, id), notNeeded: null };
	}
	if (p.action === 'not_needed')
		return {
			item: null,
			notNeeded: markNotNeeded(app, actor, engagementId, id, { reason: p.explanation, note: p.note })
		};
	const text = p.text ?? x.text;
	updateEntity(
		app,
		actor,
		evidenceDefinition,
		id,
		x.version,
		{
			text,
			...(p.kind ? { kind: p.kind } : {}),
			...(p.requirement_ids ? { requirement_ids: p.requirement_ids } : {}),
			// INT codes in a new text link too (#117), as when a person edits it.
			internal_ids: resolveInternal(app, engagementId, p.internal_ids ?? x.internalIds, text),
			rewrite_proposal: null
		},
		'Rewrite accepted'
	);
	return { item: itemOf(app, engagementId, id), notNeeded: null };
}

/** Reject the proposal; the history keeps it. */
export function rejectRewrite(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string
): EvidenceItem {
	requireHuman(actor, 'Rejecting a proposed rewrite');
	const x = itemOf(app, engagementId, id);
	if (!x.rewrite) throw new ValidationError('There is no proposal to reject.');
	updateEntity(app, actor, evidenceDefinition, id, x.version, { rewrite_proposal: null }, 'Rewrite rejected');
	return itemOf(app, engagementId, id);
}

/**
 * Accept all on the event screen (#128): the event's proposed evidence links and the statuses AI
 * proposed from its notes. Rewrites and not needed are reviewed one by one.
 */
export function acceptEventProposals(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	eventId: string
): { links: number; statuses: number } {
	requireHuman(actor, 'Accepting proposals');
	return app.sqlite.transaction(() => {
		const links = acceptAllLinks(app, actor, engagementId, { eventId });
		const waiting = listEvidence(app, engagementId).filter(
			(x) => x.eventId === eventId && x.rewrite?.action === 'status'
		);
		for (const x of waiting) acceptRewrite(app, actor, engagementId, x.id);
		return { links, statuses: waiting.length };
	})();
}

export interface LinkDetails {
	locator?: string | null;
	excerpt?: string | null;
	sufficiency?: Sufficiency;
}

/**
 * Link one artifact to several planned evidence items at once (#126): one evidence link each, with the
 * same where, excerpt and sufficiency. Items it is already linked to are left as they are.
 */
export function linkToMany(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	artifactId: string,
	evidenceItemIds: string[],
	details: LinkDetails = {}
): { linked: number; already: number } {
	const ids = [...new Set(evidenceItemIds.filter(Boolean))];
	if (!ids.length)
		throw new ValidationError('Choose the planned evidence it shows.', { evidence: 'Required' });
	return app.sqlite.transaction(() => {
		const existing = new Set(listLinks(app, engagementId, { artifactId }).map((l) => l.evidenceItemId));
		let linked = 0;
		for (const id of ids) {
			if (existing.has(id)) continue;
			addEvidenceLink(app, actor, engagementId, {
				artifactId,
				evidenceItemId: id,
				locator: details.locator ?? null,
				excerpt: details.excerpt ?? null,
				sufficiency: details.sufficiency ?? 'supports'
			});
			linked++;
		}
		return { linked, already: ids.length - linked };
	})();
}

/**
 * Nothing fits (#126): add planned evidence to an event and link the artifact to it, in one step. A
 * person's link is confirmed, so the new item is received (or partly) at once.
 */
export function addEvidenceAndLink(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	eventId: string,
	artifactId: string,
	input: { text: string; requirement_ids?: string[] },
	details: LinkDetails = {}
): EvidenceItem {
	getEvent(app, engagementId, eventId);
	return app.sqlite.transaction(() => {
		const x = addEvidence(app, actor, engagementId, eventId, {
			text: input.text,
			requirement_ids: input.requirement_ids ?? []
		});
		linkToMany(app, actor, engagementId, artifactId, [x.id], details);
		return itemOf(app, engagementId, x.id);
	})();
}

// ---- Run, Evidence (#132): all planned evidence across events

export interface EvidenceFilter {
	/** A status, or "open" for all but received. */
	status?: string | null;
	event?: string | null;
	/** A selected requirement's id. */
	requirement?: string | null;
	criticality?: string | null;
	kind?: string | null;
	/** Only items with a proposal waiting: a proposed link, status, rewrite or not needed. */
	proposals?: boolean;
	/** EV code, text, requirement reference or INT code. */
	q?: string | null;
	sort?: 'open' | 'event' | 'ref';
}

export interface EvidenceRow {
	item: EvidenceItem;
	event: { id: string; title: string; date: string | null };
	links: {
		id: string;
		artifactId: string;
		title: string;
		status: 'proposed' | 'confirmed';
		sufficiency: string;
		locator: string | null;
		excerpt: string | null;
		version: number;
	}[];
	waiting: boolean;
}

const CRIT_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * Every accepted planned evidence item of the engagement with its event and documents, filtered and
 * sorted, and the counts by status for the filter. One read of each list, not one per row (#77).
 */
export function evidenceRegister(
	app: AppDatabase,
	engagementId: string,
	filter: EvidenceFilter = {}
): { rows: EvidenceRow[]; counts: Record<string, number>; total: number } {
	const events = new Map(listEvents(app, engagementId).map((ev) => [ev.id, ev]));
	const links = listLinks(app, engagementId);
	const byItem = new Map<string, EvidenceRow['links']>();
	for (const l of links)
		byItem.set(l.evidenceItemId, [
			...(byItem.get(l.evidenceItemId) ?? []),
			{
				id: l.id,
				artifactId: l.artifactId,
				title: l.artifactTitle,
				status: l.status,
				sufficiency: l.sufficiency,
				locator: l.locator,
				excerpt: l.excerpt,
				version: l.version
			}
		]);
	const q = str(filter.q).toLowerCase();
	const all = listEvidence(app, engagementId)
		.filter((x) => !x.proposed && events.has(x.eventId))
		.map((x): EvidenceRow => {
			const ev = events.get(x.eventId)!;
			const l = byItem.get(x.id) ?? [];
			return {
				item: x,
				event: { id: ev.id, title: ev.title, date: ev.date },
				links: l,
				waiting: !!x.rewrite || l.some((y) => y.status === 'proposed')
			};
		});
	const rows = all.filter(
		({ item: x, waiting }) =>
			(!filter.status ||
				(filter.status === 'open'
					? x.status !== 'received'
					: // Still expected (#193): what step 4.3 counts.
						filter.status === 'waiting'
						? x.status === 'planned' || x.status === 'promised'
						: x.status === filter.status)) &&
			(!filter.event || x.eventId === filter.event) &&
			(!filter.requirement || x.requirementIds.includes(filter.requirement)) &&
			(!filter.criticality || x.criticality === filter.criticality) &&
			(!filter.kind || x.kind === filter.kind) &&
			(!filter.proposals || waiting) &&
			(!q ||
				[x.refCode, x.text, ...x.requirementRefs, ...x.internalRefs].some((s) => s.toLowerCase().includes(q)))
	);
	const date = (r: EvidenceRow) =>
		`${r.event.date ?? '9999-12-31'} ${events.get(r.event.id)?.startTime ?? ''}`;
	const ref = (r: EvidenceRow) => Number(r.item.refCode.slice(3)) || 0;
	const sorts: Record<NonNullable<EvidenceFilter['sort']>, (a: EvidenceRow, b: EvidenceRow) => number> = {
		open: (a, b) =>
			(a.item.status === 'received' ? 1 : 0) - (b.item.status === 'received' ? 1 : 0) ||
			CRIT_RANK[a.item.criticality]! - CRIT_RANK[b.item.criticality]! ||
			date(a).localeCompare(date(b)) ||
			ref(a) - ref(b),
		event: (a, b) =>
			date(a).localeCompare(date(b)) || a.item.eventId.localeCompare(b.item.eventId) || ref(a) - ref(b),
		ref: (a, b) => ref(a) - ref(b)
	};
	rows.sort(sorts[filter.sort ?? 'open'] ?? sorts.open);
	const counts: Record<string, number> = { received: 0, partial: 0, promised: 0, missing: 0, planned: 0 };
	for (const r of rows) counts[r.item.status] = (counts[r.item.status] ?? 0) + 1;
	return { rows, counts, total: all.length };
}
