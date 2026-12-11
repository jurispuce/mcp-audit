import type { AppDatabase } from '#lib/db/client.ts';
import { addMentionedDocument, listArtifacts, type Artifact } from './artifacts';
import { engagementGuard, getEngagement } from './engagements';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import { isHuman, requireHuman } from './guards';
import { internalRefs, listInternal, whereWritten, type InternalRequirement } from './internal';
import { listPeople } from './people';
import {
	evidenceDefinition,
	eventDefinition,
	getEvent,
	listEvidence,
	personLabel,
	updateEvent,
	type EvidenceItem,
	type PlanEvent
} from './planning';
import { registerEntity } from './registry';
import { resolveRequirementRef } from './library';
import { idList } from './risks';
import { listSelected } from './selection';
import {
	createEntity,
	deleteEntity,
	readRow,
	updateEntity,
	type Actor,
	type EntityDefinition,
	type Row
} from './write';

/**
 * Running an event: auditor notes with mentions (and what a promise or a mentioned document does),
 * evidence links from artifacts to planned evidence, and marking the event held.
 */

export const NOTE_TYPES = ['note', 'promise', 'issue'] as const;
export type NoteType = (typeof NOTE_TYPES)[number];
/** How a person closed a note (#127). */
export const NOTE_RESOLUTIONS = ['false_positive', 'fulfilled', 'withdrawn'] as const;
export type NoteResolution = (typeof NOTE_RESOLUTIONS)[number];
export const RESOLUTION_LABELS: Record<NoteResolution, string> = {
	false_positive: 'False positive',
	fulfilled: 'Fulfilled',
	withdrawn: 'Withdrawn'
};
export const MENTION_TYPES = [
	'requirement',
	'internal_requirement',
	'artifact',
	'person',
	'evidence_item'
] as const;
export type MentionType = (typeof MENTION_TYPES)[number];
export interface Mention {
	type: MentionType;
	id: string;
	label: string;
}
export const SUFFICIENCY = ['supports', 'partial', 'contradicts'] as const;
export type Sufficiency = (typeof SUFFICIENCY)[number];

const str = (v: unknown) => (v == null ? '' : String(v)).trim();

function parseMentions(v: unknown): Mention[] {
	let list: unknown = v;
	if (typeof v === 'string') {
		try {
			list = JSON.parse(v);
		} catch {
			list = [];
		}
	}
	if (!Array.isArray(list)) return [];
	return list.map((m) => {
		const type = str((m as Mention).type) as MentionType;
		if (!(MENTION_TYPES as readonly string[]).includes(type))
			throw new ValidationError(`Unknown mention type ${type}.`);
		return { type, id: str((m as Mention).id), label: str((m as Mention).label) };
	});
}

// ---- Entity definitions

export const noteDefinition: EntityDefinition = registerEntity({
	type: 'note',
	table: 'note',
	columns: [
		'engagement_id',
		'event_id',
		'type',
		'text',
		'mentions',
		'at',
		'resolution',
		'resolution_reason',
		'resolved_by'
	],
	detailColumns: ['type', 'text', 'resolution', 'resolution_reason'],
	fieldLabels: {
		type: 'Type',
		text: 'Note',
		mentions: 'Mentions',
		at: 'Taken at',
		resolution: 'Closed as',
		resolution_reason: 'Reason',
		resolved_by: 'Closed by'
	},
	// AI may close a promise (#252); the reason a suspected issue is a false positive is a person's (#127).
	humanOnly: ['resolution_reason'],
	formatValue(column, value) {
		if (column === 'type')
			return value === 'promise' ? 'Promise' : value === 'issue' ? 'Suspected issue' : 'Note';
		if (column === 'resolution') return value ? (RESOLUTION_LABELS[value as NoteResolution] ?? '') : 'Open';
		if (column === 'mentions')
			return parseMentions(value)
				.map((m) => m.label)
				.join(', ');
		if (column === 'at') return value ? new Date(Number(value)).toISOString() : '';
		if (column === 'deleted') return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	engagementOf: (app, row) => engagementGuard(app, row.engagement_id),
	parse(input, existing) {
		const out: Row = {};
		if (!existing) {
			out.engagement_id = str(input.engagement_id);
			out.event_id = str(input.event_id);
			out.at = Number(input.at ?? Date.now());
		}
		if ('type' in input || !existing) {
			const t = str(input.type || 'note');
			if (!(NOTE_TYPES as readonly string[]).includes(t))
				throw new ValidationError('A note is a note, a promise or an issue.');
			out.type = t;
		}
		if ('text' in input || !existing) {
			const t = str(input.text);
			if (!t) throw new ValidationError('Write the note.', { text: 'Required' });
			out.text = t;
		}
		if ('mentions' in input || !existing) out.mentions = JSON.stringify(parseMentions(input.mentions));
		if ('resolution' in input) {
			const r = str(input.resolution) || null;
			if (r && !(NOTE_RESOLUTIONS as readonly string[]).includes(r))
				throw new ValidationError('A note is closed as false positive, fulfilled or withdrawn.');
			out.resolution = r;
		}
		if ('resolution_reason' in input) out.resolution_reason = str(input.resolution_reason) || null;
		if ('resolved_by' in input) out.resolved_by = str(input.resolved_by) || null;
		// A false positive carries the reason a person gave (#127); the reason only a person writes, so AI
		// never closes a suspected issue this way, whatever the path (#252).
		if (
			out.resolution === 'false_positive' &&
			!(out.resolution_reason ?? (existing?.resolution_reason as string | null | undefined))
		)
			throw new ForbiddenError('Only a person marks a suspected issue a false positive, with the reason.');
		return out;
	},
	afterWrite(app, _actor, row) {
		if (Number(row.deleted) === 1) return;
		const closedAs = row.resolution as NoteResolution | null;
		if (closedAs && !(closedAs === 'false_positive' ? row.type === 'issue' : row.type === 'promise'))
			throw new ValidationError(
				closedAs === 'false_positive'
					? 'Only a suspected issue can be a false positive.'
					: 'Only a promise is fulfilled or withdrawn.'
			);
		const ev = readRow(app, eventDefinition, String(row.event_id));
		if (!ev || ev.engagement_id !== row.engagement_id)
			throw new ValidationError('Choose an event of this engagement.');
		assertMentionsValid(app, String(row.engagement_id), parseMentions(row.mentions));
	},
	search: (row) => ({ text: row.text as string }),
	label: (row) => String(row.text).slice(0, 80),
	refLine: (row) =>
		row.type === 'promise' ? 'Promise' : row.type === 'issue' ? 'Suspected issue (auditor only)' : 'Note'
});

export const evidenceLinkDefinition: EntityDefinition = registerEntity({
	type: 'evidence_link',
	table: 'evidence_link',
	columns: [
		'engagement_id',
		'artifact_id',
		'evidence_item_id',
		'locator',
		'excerpt',
		'sufficiency',
		'status'
	],
	detailColumns: ['sufficiency', 'locator', 'excerpt', 'status'],
	fieldLabels: {
		locator: 'Where',
		excerpt: 'Excerpt',
		sufficiency: 'Sufficiency',
		status: 'Status',
		artifact_id: 'Artifact',
		evidence_item_id: 'Planned evidence'
	},
	formatValue(column, value) {
		if (column === 'sufficiency')
			return value === 'supports' ? 'Supports' : value === 'partial' ? 'Partly supports' : 'Contradicts';
		if (column === 'status') return value === 'proposed' ? 'Proposed' : 'Confirmed';
		if (column === 'deleted') return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	engagementOf: (app, row) => engagementGuard(app, row.engagement_id),
	/** Linking evidence is a judgement: AI only proposes. */
	judgement: () => ({ column: 'status', proposed: 'proposed' }),
	parse(input, existing) {
		const out: Row = {};
		if (!existing) {
			out.engagement_id = str(input.engagement_id);
			out.artifact_id = str(input.artifact_id);
			out.evidence_item_id = str(input.evidence_item_id);
		}
		if ('locator' in input) out.locator = str(input.locator) || null;
		if ('excerpt' in input) out.excerpt = str(input.excerpt) || null;
		if ('sufficiency' in input || !existing) {
			const s = str(input.sufficiency || 'supports');
			if (!(SUFFICIENCY as readonly string[]).includes(s))
				throw new ValidationError('Sufficiency is supports, partial or contradicts.', {
					sufficiency: 'Invalid'
				});
			out.sufficiency = s;
		}
		if ('status' in input || !existing) {
			const s = str(input.status || 'confirmed');
			if (s !== 'proposed' && s !== 'confirmed')
				throw new ValidationError('A link is proposed or confirmed.');
			out.status = s;
		}
		return out;
	},
	afterWrite(app, _actor, row) {
		if (Number(row.deleted) === 1) return;
		const engagementId = String(row.engagement_id);
		const a = app.sqlite
			.prepare('SELECT engagement_id, state FROM artifact WHERE id = ? AND deleted = 0')
			.get(row.artifact_id) as { engagement_id: string; state: string } | undefined;
		if (!a || a.engagement_id !== engagementId)
			throw new ValidationError('Choose an artifact of this engagement.');
		if (a.state === 'mentioned')
			throw new ValidationError('A mentioned document has not been received yet; it cannot be evidence.');
		const item = readRow(app, evidenceDefinition, String(row.evidence_item_id));
		if (!item || Number(item.deleted) === 1 || item.engagement_id !== engagementId)
			throw new ValidationError('Choose planned evidence of this engagement.');
		const dup = app.sqlite
			.prepare(
				'SELECT id FROM evidence_link WHERE artifact_id = ? AND evidence_item_id = ? AND deleted = 0 AND id <> ?'
			)
			.get(row.artifact_id, row.evidence_item_id, row.id);
		if (dup) throw new ValidationError('This artifact is already linked to that evidence.');
	},
	search: (row) => ({ excerpt: row.excerpt as string | null }),
	label: (row) => `Evidence link${row.locator ? `, ${row.locator}` : ''}`,
	refLine: (row) => `Evidence link · ${row.sufficiency} · ${row.status}`
});

// ---- Mentions

function assertMentionsValid(app: AppDatabase, engagementId: string, mentions: Mention[]) {
	const e = getEngagement(app, engagementId);
	for (const m of mentions) {
		const ok = (() => {
			switch (m.type) {
				case 'requirement':
					return listSelected(app, e.id).some((s) => s.requirementId === m.id);
				case 'internal_requirement':
					return listInternal(app, e.id).some((r) => r.id === m.id);
				case 'artifact':
					return listArtifacts(app, e.id).some((a) => a.id === m.id);
				case 'person':
					return listPeople(app, e.auditeeId).some((p) => p.id === m.id);
				case 'evidence_item':
					return listEvidence(app, e.id).some((x) => x.id === m.id);
			}
		})();
		if (!ok)
			throw new ValidationError(
				`"${m.label || m.id}" is not something this engagement knows. Mention a selected requirement by its id or reference (such as "nis2:Art. 21(2)(b)" or "A.8.23"), an internal requirement by its INT code, a document by its title, a role by its name, or planned evidence by its text.`
			);
	}
}

/**
 * A mention as a model writes it, made into one the engagement knows (#118): a requirement by its
 * reference, alone or with its title ("A.8.23 Web filtering"), an INT code, a document by title, a role
 * by name, planned evidence by its text. A mention that names nothing known stays as given, and is
 * refused with the forms to use.
 */
export function resolveMention(app: AppDatabase, engagementId: string, m: Mention): Mention {
	const text = String(m.id || m.label || '').trim();
	const lower = text.toLowerCase();
	const known = (type: Mention['type'], id: string, label: string): Mention => ({ type, id, label });
	switch (m.type) {
		case 'requirement':
		case 'internal_requirement': {
			const selected = listSelected(app, engagementId);
			const internal = internalRefs(app, engagementId);
			if (m.id && (selected.some((s) => s.requirementId === m.id) || internal.has(m.id))) return m;
			for (const [id, r] of internal)
				if (lower === r.refCode.toLowerCase() || lower.startsWith(`${r.refCode.toLowerCase()} `))
					return known('internal_requirement', id, `${r.refCode} ${r.title}`);
			try {
				const id = resolveRequirementRef(app, m.id || m.label, { engagementId });
				const s = selected.find((x) => x.requirementId === id);
				if (s) return known('requirement', id, `${s.refCode} ${s.pinned.title}`);
			} catch {
				// Not one requirement: refused below with the forms to use.
			}
			return m;
		}
		case 'artifact': {
			if (!m.id) return m;
			const docs = listArtifacts(app, engagementId);
			if (docs.some((a) => a.id === m.id)) return m;
			const a = docs.find(
				(x) => x.displayName.toLowerCase() === lower || (x.filename ?? '').toLowerCase() === lower
			);
			return a ? known('artifact', a.id, a.displayName) : m;
		}
		case 'person': {
			const e = getEngagement(app, engagementId);
			const people = listPeople(app, e.auditeeId);
			if (people.some((p) => p.id === m.id)) return m;
			const p = people.find((x) => x.role.toLowerCase() === lower || (x.name ?? '').toLowerCase() === lower);
			return p ? known('person', p.id, p.name ? `${p.role}: ${p.name}` : p.role) : m;
		}
		case 'evidence_item': {
			const items = listEvidence(app, engagementId);
			if (items.some((x) => x.id === m.id)) return m;
			// By its EV code (#122), alone or followed by its text, else by its text.
			const code = items.find(
				(y) =>
					y.refCode && (lower === y.refCode.toLowerCase() || lower.startsWith(`${y.refCode.toLowerCase()} `))
			);
			if (code) return known('evidence_item', code.id, code.refCode);
			const x = items.find((y) => y.text.toLowerCase() === lower);
			return x ? known('evidence_item', x.id, x.refCode || x.text) : m;
		}
	}
	return m;
}

export interface MentionOption extends Mention {
	/** A short line under the label in the picker. */
	hint: string;
}

/** Everything "@" can mention on an event screen: requirements, internal requirements, documents, roles and this event's planned evidence. */
/** What a note can mention: of one event's planned evidence, or of all of it when no event is given (#181). */
export function mentionOptions(
	app: AppDatabase,
	engagementId: string,
	eventId?: string | null
): MentionOption[] {
	const e = getEngagement(app, engagementId);
	return [
		...listSelected(app, e.id).map((s) => ({
			type: 'requirement' as const,
			id: s.requirementId,
			label: s.refCode,
			hint: s.pinned.title
		})),
		...listInternal(app, e.id)
			.filter((r) => r.status === 'confirmed')
			.map((r) => ({ type: 'internal_requirement' as const, id: r.id, label: r.refCode, hint: r.title })),
		...listArtifacts(app, e.id)
			.filter((a) => a.kind !== 'generated_report')
			.map((a) => ({
				type: 'artifact' as const,
				id: a.id,
				label: a.displayName,
				hint: a.state === 'mentioned' ? 'Document, mentioned' : 'Document'
			})),
		...listPeople(app, e.auditeeId)
			.filter((p) => p.status === 'confirmed')
			.map((p) => ({ type: 'person' as const, id: p.id, label: p.role, hint: p.name ?? 'Role' })),
		// Planned evidence by its EV code (#122), with its text as the hint.
		...listEvidence(app, e.id, eventId ? { eventId } : {}).map((x) => ({
			type: 'evidence_item' as const,
			id: x.id,
			label: x.refCode || x.text,
			hint: x.refCode ? x.text : 'Planned evidence'
		}))
	];
}

// ---- Notes

export interface Note {
	id: string;
	eventId: string;
	type: NoteType;
	text: string;
	mentions: Mention[];
	at: Date;
	version: number;
	/** Closed by a person (#127): how, why and by whom. Null while open. */
	resolution: NoteResolution | null;
	resolutionReason: string | null;
	resolvedBy: string | null;
	/** The AI that wrote it ("<model>"), or null when a person did. */
	writtenBy: string | null;
}

const toNote = (r: Row): Note => ({
	id: String(r.id),
	eventId: String(r.event_id),
	type: r.type as NoteType,
	text: String(r.text),
	mentions: parseMentions(r.mentions),
	at: new Date(Number(r.at)),
	version: Number(r.current_version),
	resolution: (r.resolution as NoteResolution | null) ?? null,
	resolutionReason: (r.resolution_reason as string | null) ?? null,
	resolvedBy: (r.resolver_name as string | null) ?? null,
	writtenBy: (r.written_by as string | null) ?? null
});

/** A note with who wrote it first and who closed it, for toNote. */
const NOTE_SELECT = `SELECT n.*,
	  (SELECT author_agent FROM revision v WHERE v.entity_type = 'note' AND v.entity_id = n.id AND v.version = 1) AS written_by,
	  (SELECT name FROM user u WHERE u.id = n.resolved_by) AS resolver_name
	FROM note n`;

export function listNotes(
	app: AppDatabase,
	engagementId: string,
	options: { eventId?: string; type?: NoteType } = {}
): Note[] {
	const where = ['n.engagement_id = ?', 'n.deleted = 0'];
	const args: unknown[] = [engagementId];
	if (options.eventId) {
		where.push('n.event_id = ?');
		args.push(options.eventId);
	}
	if (options.type) {
		where.push('n.type = ?');
		args.push(options.type);
	}
	return (
		app.sqlite
			.prepare(`${NOTE_SELECT} WHERE ${where.join(' AND ')} ORDER BY n.at, n.created_at`)
			.all(...args) as Row[]
	).map(toNote);
}

export interface NoteInput {
	type?: NoteType;
	text: string;
	mentions?: Mention[];
	at?: number;
	/** For a promise: when it is due (YYYY-MM-DD). Also read from the text when it holds a date. */
	due?: string | null;
}

export interface NoteResult {
	note: Note;
	/** What else the note changed: evidence set to promised, documents recorded as mentioned. */
	effects: string[];
}

/**
 * Add a note. A promise that mentions planned evidence sets it to promised, by the mentioned role.
 * A document mention without an id records that document as mentioned (not received). A suspected
 * issue is kept for the auditor; it shows on the Findings card and never in a shared report.
 */
export function addNote(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	eventId: string,
	input: NoteInput
): NoteResult {
	getEvent(app, engagementId, eventId);
	return app.sqlite.transaction(() => {
		const effects: string[] = [];
		const mentions = (input.mentions ?? []).map((given) => {
			const m = resolveMention(app, engagementId, given);
			if (m.type === 'artifact' && !m.id) {
				const existing = listArtifacts(app, engagementId).find(
					(a) => a.displayName.toLowerCase() === m.label.toLowerCase()
				);
				if (existing) return { ...m, id: existing.id, label: existing.displayName };
				const doc = addMentionedDocument(app, actor, engagementId, m.label, { eventId });
				effects.push(`${doc.displayName} recorded as mentioned, not received`);
				return { ...m, id: doc.id, label: doc.displayName };
			}
			return m;
		});
		// An EV code typed in the text mentions that planned evidence (#122), like INT codes (#117).
		const codes = [...new Set([...input.text.matchAll(/\bEV-\d+\b/gi)].map((c) => c[0].toUpperCase()))];
		if (codes.length) {
			const items = listEvidence(app, engagementId);
			for (const code of codes) {
				const x = items.find((y) => y.refCode.toUpperCase() === code);
				if (x && !mentions.some((m) => m.type === 'evidence_item' && m.id === x.id))
					mentions.push({ type: 'evidence_item', id: x.id, label: x.refCode });
			}
		}
		const type = input.type ?? 'note';
		const row = createEntity(app, actor, noteDefinition, {
			engagement_id: engagementId,
			event_id: eventId,
			type,
			text: input.text,
			mentions,
			at: input.at ?? Date.now()
		}).row;
		if (type === 'promise') {
			const e = getEngagement(app, engagementId);
			const people = listPeople(app, e.auditeeId);
			const who = mentions.find((m) => m.type === 'person');
			const person = who ? people.find((p) => p.id === who.id) : undefined;
			const due = input.due ?? /\b(\d{4}-\d{2}-\d{2})\b/.exec(input.text)?.[1] ?? null;
			for (const m of mentions.filter((x) => x.type === 'evidence_item')) {
				const item = listEvidence(app, engagementId).find((x) => x.id === m.id)!;
				if (item.status === 'received') continue;
				updateEntity(
					app,
					actor,
					evidenceDefinition,
					item.id,
					item.version,
					{
						status: 'promised',
						promised_by: person ? personLabel(person) : (item.promisedBy ?? null),
						promised_due: due ?? item.promisedDue
					},
					'Promised in a note'
				);
				effects.push(`${item.text} set to promised${person ? ` by ${person.role}` : ''}`);
			}
		}
		return { note: getNote(app, String(row.id)), effects };
	})();
}

export function updateNote(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	baseVersion: number,
	input: Partial<NoteInput>
): Note {
	const row = readRow(app, noteDefinition, id);
	if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
		throw new NotFoundError('Note not found');
	updateEntity(app, actor, noteDefinition, id, baseVersion, { ...input });
	return getNote(app, id);
}

function getNote(app: AppDatabase, id: string): Note {
	return toNote(app.sqlite.prepare(`${NOTE_SELECT} WHERE n.id = ?`).get(id) as Row);
}

function noteOf(app: AppDatabase, engagementId: string, id: string): Note & { engagementId: string } {
	const row = readRow(app, noteDefinition, id);
	if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
		throw new NotFoundError('Note not found');
	return { ...getNote(app, id), engagementId };
}

/** Mentions for an edited text: those still named in it, plus the EV and INT codes written in it. */
function mentionsFor(app: AppDatabase, engagementId: string, before: Mention[], text: string): Mention[] {
	const kept = before.filter((m) => text.includes(m.label));
	const add = (m: Mention) => {
		if (!kept.some((k) => k.type === m.type && k.id === m.id)) kept.push(m);
	};
	const codes = (re: RegExp) => [...new Set([...text.matchAll(re)].map((c) => c[0].toUpperCase()))];
	const ev = codes(/\bEV-\d+\b/gi);
	if (ev.length)
		for (const x of listEvidence(app, engagementId))
			if (ev.includes(x.refCode.toUpperCase())) add({ type: 'evidence_item', id: x.id, label: x.refCode });
	const ints = codes(/\bINT-\d+\b/gi);
	if (ints.length)
		for (const [id, r] of internalRefs(app, engagementId))
			if (ints.includes(r.refCode.toUpperCase())) add({ type: 'internal_requirement', id, label: r.refCode });
	return kept;
}

export interface NoteEdit {
	text: string;
	type: NoteType;
	/** For a promise: who promised and by when, applied to the planned evidence it mentions. */
	promisedBy?: string | null;
	due?: string | null;
}

/**
 * Edit a note's text and type (#127), a new version with the history kept. Mentions follow the text.
 * A promise's who and by when go to the planned evidence it mentions, as when it was written.
 */
export function editNote(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	baseVersion: number,
	input: NoteEdit
): Note {
	// AI may edit a note too (#252): a new version, written as Claude on behalf of the user, revertable.
	const n = noteOf(app, engagementId, id);
	if (input.due && !/^\d{4}-\d{2}-\d{2}$/.test(input.due))
		throw new ValidationError('Use a date such as 2026-11-20.', { due: 'Not a date' });
	return app.sqlite.transaction(() => {
		const mentions = mentionsFor(app, engagementId, n.mentions, str(input.text));
		updateEntity(
			app,
			actor,
			noteDefinition,
			id,
			baseVersion,
			{
				text: input.text,
				type: input.type,
				mentions,
				// A note that changes type is no longer closed as the old type was.
				...(input.type !== n.type ? { resolution: null, resolution_reason: null, resolved_by: null } : {})
			},
			'Note edited'
		);
		if (input.type === 'promise' && (input.promisedBy !== undefined || input.due !== undefined))
			for (const m of mentions.filter((x) => x.type === 'evidence_item')) {
				const item = listEvidence(app, engagementId).find((x) => x.id === m.id);
				if (!item || item.status === 'received') continue;
				updateEntity(
					app,
					actor,
					evidenceDefinition,
					item.id,
					item.version,
					{
						status: 'promised',
						promised_by: input.promisedBy ?? item.promisedBy,
						promised_due: input.due ?? item.promisedDue
					},
					'Promise edited in a note'
				);
			}
		return getNote(app, id);
	})();
}

/**
 * Close a note (#127): a suspected issue as a false positive (a reason is required), a promise as
 * fulfilled or withdrawn. It stays in the notes. Withdrawing a promise sets planned evidence it had set
 * to promised back to planned. People only.
 */
export function closeNote(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	resolution: NoteResolution,
	reason?: string | null
): Note {
	// That a suspected issue is a false positive is a person's call (#252): it can clear the way to
	// a conformity. AI may close a promise as fulfilled or withdrawn.
	if (resolution === 'false_positive') requireHuman(actor, 'Marking a suspected issue a false positive');
	const n = noteOf(app, engagementId, id);
	const why = str(reason);
	if (resolution === 'false_positive' && !why)
		throw new ValidationError('Say why it is a false positive.', { reason: 'Required' });
	return app.sqlite.transaction(() => {
		updateEntity(
			app,
			actor,
			noteDefinition,
			id,
			n.version,
			{ resolution, resolution_reason: why || null, resolved_by: actor.userId },
			`${RESOLUTION_LABELS[resolution]}${why ? `: ${why}` : ''}`
		);
		if (resolution === 'withdrawn')
			for (const m of n.mentions.filter((x) => x.type === 'evidence_item')) {
				const item = listEvidence(app, engagementId).find((x) => x.id === m.id);
				if (item?.status !== 'promised') continue;
				updateEntity(
					app,
					actor,
					evidenceDefinition,
					item.id,
					item.version,
					{ status: 'planned', promised_by: null, promised_due: null },
					'Promise withdrawn'
				);
			}
		return getNote(app, id);
	})();
}

/** Open a closed note again. */
export function reopenNote(app: AppDatabase, actor: Actor, engagementId: string, id: string): Note {
	const n = noteOf(app, engagementId, id);
	if (!n.resolution) throw new ValidationError('This note is open.');
	updateEntity(
		app,
		actor,
		noteDefinition,
		id,
		n.version,
		{ resolution: null, resolution_reason: null, resolved_by: null },
		'Reopened'
	);
	return getNote(app, id);
}

export function removeNote(app: AppDatabase, actor: Actor, engagementId: string, id: string): void {
	const row = readRow(app, noteDefinition, id);
	if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
		throw new NotFoundError('Note not found');
	// AI removes only notes AI wrote (#252); a person's note stays unless a person removes it.
	if (!isHuman(actor) && !writtenByAgent(app, 'note', id))
		throw new ForbiddenError('A note a person wrote is removed by a person; edit it or say why it is wrong.');
	deleteEntity(app, actor, noteDefinition, id, Number(row.current_version), 'Note removed');
}

/**
 * Suspected issues for a requirement: issue notes that mention it, or mention planned evidence or an
 * internal requirement that belongs to it. Auditor only.
 */
/**
 * Open suspected issues per requirement, built once for the whole engagement: an issue note counts for a
 * requirement when it mentions the requirement, evidence planned for it or an internal requirement that
 * implements it. Callers that ask for many requirements (Findings cards) use this instead of
 * `suspectedIssues`, which would rebuild the same lists for each one.
 */
export function suspectedIssueIndex(
	app: AppDatabase,
	engagementId: string
): (requirementId: string) => Note[] {
	return issueIndexes(app, engagementId).open;
}

/**
 * Suspected issues per requirement, open and closed as false positives (#127), from one read: a false
 * positive no longer counts, and the Findings card lists it apart.
 */
export function issueIndexes(
	app: AppDatabase,
	engagementId: string,
	/** The engagement's planned evidence and internal requirements, when the caller has read them already. */
	read: { evidence?: EvidenceItem[]; internal?: InternalRequirement[] } = {}
): { open: (requirementId: string) => Note[]; falsePositives: (requirementId: string) => Note[] } {
	const notes = listNotes(app, engagementId, { type: 'issue' }).filter(
		(n) => !n.resolution || n.resolution === 'false_positive'
	);
	if (notes.length === 0) return { open: () => [], falsePositives: () => [] };
	const evidenceReqs = new Map(
		(read.evidence ?? listEvidence(app, engagementId)).map((x) => [x.id, x.requirementIds])
	);
	const internalReqs = new Map(
		(read.internal ?? listInternal(app, engagementId)).map((r) => [r.id, r.implements.map((l) => l.other.id)])
	);
	const open = new Map<string, Note[]>();
	const closed = new Map<string, Note[]>();
	for (const n of notes) {
		const reqs = new Set<string>();
		for (const m of n.mentions) {
			if (m.type === 'requirement') reqs.add(m.id);
			else if (m.type === 'evidence_item') for (const r of evidenceReqs.get(m.id) ?? []) reqs.add(r);
			else if (m.type === 'internal_requirement') for (const r of internalReqs.get(m.id) ?? []) reqs.add(r);
		}
		const into = n.resolution ? closed : open;
		for (const r of reqs) into.set(r, [...(into.get(r) ?? []), n]);
	}
	return {
		open: (requirementId) => open.get(requirementId) ?? [],
		falsePositives: (requirementId) => closed.get(requirementId) ?? []
	};
}

export function suspectedIssues(app: AppDatabase, engagementId: string, requirementId: string): Note[] {
	return suspectedIssueIndex(app, engagementId)(requirementId);
}

// ---- Event held

export function setEventHeld(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	eventId: string,
	held: boolean
): PlanEvent {
	const ev = getEvent(app, engagementId, eventId);
	if ((ev.status === 'held') === held) return ev;
	return updateEvent(app, actor, engagementId, eventId, ev.version, { status: held ? 'held' : 'planned' });
}

// ---- Evidence links

export interface EvidenceLink {
	id: string;
	artifactId: string;
	artifactTitle: string;
	/** DOC-nn or SYS-nn (#163). */
	artifactCode: string | null;
	evidenceItemId: string;
	evidenceText: string;
	locator: string | null;
	excerpt: string | null;
	sufficiency: Sufficiency;
	status: 'proposed' | 'confirmed';
	version: number;
}

export function listLinks(
	app: AppDatabase,
	engagementId: string,
	options: {
		eventId?: string;
		artifactId?: string;
		evidenceItemId?: string;
		/** The engagement's planned evidence, when the caller has read it already. */
		evidence?: EvidenceItem[];
	} = {}
): EvidenceLink[] {
	const items = new Map((options.evidence ?? listEvidence(app, engagementId)).map((x) => [x.id, x]));
	const artifacts = new Map(listArtifacts(app, engagementId).map((a) => [a.id, a]));
	return (
		app.sqlite
			.prepare('SELECT * FROM evidence_link WHERE engagement_id = ? AND deleted = 0 ORDER BY created_at')
			.all(engagementId) as Row[]
	)
		.map((r) => ({
			id: String(r.id),
			artifactId: String(r.artifact_id),
			artifactTitle: artifacts.get(String(r.artifact_id))?.displayName ?? '(removed document)',
			artifactCode: artifacts.get(String(r.artifact_id))?.registerCode ?? null,
			evidenceItemId: String(r.evidence_item_id),
			evidenceText: items.get(String(r.evidence_item_id))?.text ?? '(removed evidence)',
			locator: (r.locator as string | null) ?? null,
			excerpt: (r.excerpt as string | null) ?? null,
			sufficiency: r.sufficiency as Sufficiency,
			status: r.status as EvidenceLink['status'],
			version: Number(r.current_version),
			eventId: items.get(String(r.evidence_item_id))?.eventId
		}))
		.filter(
			(l) =>
				(!options.eventId || l.eventId === options.eventId) &&
				(!options.artifactId || l.artifactId === options.artifactId) &&
				(!options.evidenceItemId || l.evidenceItemId === options.evidenceItemId)
		)
		.map(({ eventId: _e, ...l }) => l);
}

/** A confirmed link means the evidence was received (or partly, when the link only partly supports it). */
function applyConfirmed(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	link: { evidenceItemId: string; sufficiency: Sufficiency }
) {
	const item = listEvidence(app, engagementId).find((x) => x.id === link.evidenceItemId) as EvidenceItem;
	const to = link.sufficiency === 'partial' ? 'partial' : 'received';
	if (
		['planned', 'missing', 'promised'].includes(item.status) ||
		(item.status === 'partial' && to === 'received')
	)
		updateEntity(app, actor, evidenceDefinition, item.id, item.version, { status: to }, 'Evidence linked');
}

export interface LinkInput {
	artifactId: string;
	evidenceItemId: string;
	locator?: string | null;
	excerpt?: string | null;
	sufficiency?: Sufficiency;
}

/** Link an artifact to planned evidence. A person's link is confirmed at once; AI's is proposed. */
export function addEvidenceLink(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	input: LinkInput
): EvidenceLink {
	getEngagement(app, engagementId);
	return app.sqlite.transaction(() => {
		const row = createEntity(app, actor, evidenceLinkDefinition, {
			engagement_id: engagementId,
			artifact_id: input.artifactId,
			evidence_item_id: input.evidenceItemId,
			locator: input.locator ?? null,
			excerpt: input.excerpt ?? null,
			sufficiency: input.sufficiency ?? 'supports'
			// No status: a person's link is confirmed by default, AI's is forced to proposed.
		}).row;
		if (row.status === 'confirmed')
			applyConfirmed(app, actor, engagementId, {
				evidenceItemId: input.evidenceItemId,
				sufficiency: row.sufficiency as Sufficiency
			});
		return listLinks(app, engagementId).find((l) => l.id === String(row.id))!;
	})();
}

function linkOf(app: AppDatabase, engagementId: string, id: string): EvidenceLink {
	const l = listLinks(app, engagementId).find((x) => x.id === id);
	if (!l) throw new NotFoundError('Evidence link not found');
	return l;
}

export function confirmLink(app: AppDatabase, actor: Actor, engagementId: string, id: string): EvidenceLink {
	requireHuman(actor, 'Confirming an evidence link');
	return app.sqlite.transaction(() => {
		const l = linkOf(app, engagementId, id);
		if (l.status === 'proposed') {
			updateEntity(app, actor, evidenceLinkDefinition, id, l.version, { status: 'confirmed' }, 'Accepted');
			applyConfirmed(app, actor, engagementId, l);
		}
		return linkOf(app, engagementId, id);
	})();
}

export function updateLink(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	baseVersion: number,
	input: Partial<Pick<LinkInput, 'locator' | 'excerpt' | 'sufficiency'>>
): EvidenceLink {
	linkOf(app, engagementId, id);
	updateEntity(app, actor, evidenceLinkDefinition, id, baseVersion, { ...input });
	return linkOf(app, engagementId, id);
}

/**
 * Edit an evidence link (#141): sufficiency, where and excerpt, as a new version of the same link. A
 * proposed link may be accepted with the changes. For a confirmed link, the planned evidence's status
 * follows its confirmed links again: any that supports (or contradicts) makes it received, only partial
 * ones partly received. People only.
 */
export function editLink(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	baseVersion: number,
	input: Partial<Pick<LinkInput, 'locator' | 'excerpt' | 'sufficiency'>>,
	options: { accept?: boolean } = {}
): EvidenceLink {
	requireHuman(actor, 'Editing an evidence link');
	const l = linkOf(app, engagementId, id);
	return app.sqlite.transaction(() => {
		updateEntity(
			app,
			actor,
			evidenceLinkDefinition,
			id,
			baseVersion,
			{ ...input, ...(options.accept ? { status: 'confirmed' } : {}) },
			options.accept && l.status === 'proposed' ? 'Edited and accepted' : 'Link edited'
		);
		const after = linkOf(app, engagementId, id);
		if (after.status === 'confirmed') {
			const confirmed = listLinks(app, engagementId, { evidenceItemId: after.evidenceItemId }).filter(
				(x) => x.status === 'confirmed'
			);
			const to = confirmed.some((x) => x.sufficiency !== 'partial') ? 'received' : 'partial';
			const item = listEvidence(app, engagementId).find((x) => x.id === after.evidenceItemId)!;
			if (item.status !== to)
				updateEntity(
					app,
					actor,
					evidenceDefinition,
					item.id,
					item.version,
					{ status: to },
					'Evidence link edited'
				);
		}
		return after;
	})();
}

export function removeLink(app: AppDatabase, actor: Actor, engagementId: string, id: string): void {
	const l = linkOf(app, engagementId, id);
	// AI withdraws a link still proposed (#252); one the auditor confirmed is removed by a person.
	if (!isHuman(actor) && l.status === 'confirmed')
		throw new ForbiddenError(
			'The auditor confirmed this link, so only a person removes it. Say in your summary why it is wrong.'
		);
	deleteEntity(
		app,
		actor,
		evidenceLinkDefinition,
		id,
		l.version,
		l.status === 'proposed' ? 'Proposal rejected' : 'Link removed'
	);
}

export function acceptAllLinks(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	options: { eventId?: string } = {}
): number {
	requireHuman(actor, 'Confirming evidence links');
	return app.sqlite.transaction(() => {
		const proposed = listLinks(app, engagementId, options).filter((l) => l.status === 'proposed');
		for (const l of proposed) confirmLink(app, actor, engagementId, l.id);
		return proposed.length;
	})();
}

/** Artifacts not yet linked (by a confirmed link) to any planned evidence. Generated reports are left out. */
export function inbox(app: AppDatabase, engagementId: string): Artifact[] {
	const linked = new Set(
		listLinks(app, engagementId)
			.filter((l) => l.status === 'confirmed')
			.map((l) => l.artifactId)
	);
	return listArtifacts(app, engagementId).filter(
		(a) => a.kind !== 'generated_report' && a.state === 'received' && !linked.has(a.id)
	);
}

/** What a planned evidence item is linked to, for the item sheet's Links tab (#117). */
export interface EvidenceLinksExtra {
	kind: 'evidence_links';
	requirements: { id: string; ref: string; title: string }[];
	internal: { id: string; ref: string; title: string; artifactId: string | null; where: string | null }[];
	documents: {
		artifactId: string;
		name: string;
		locator: string | null;
		sufficiency: Sufficiency;
		status: 'proposed' | 'confirmed';
	}[];
}

export function evidenceLinks(app: AppDatabase, row: Row): EvidenceLinksExtra {
	const engagementId = String(row.engagement_id);
	const selected = new Map(listSelected(app, engagementId).map((s) => [s.requirementId, s]));
	const internal = internalRefs(app, engagementId);
	return {
		kind: 'evidence_links',
		requirements: idList(row.requirement_ids).map((id) => ({
			id,
			ref: selected.get(id)?.refCode ?? '(deselected)',
			title: selected.get(id)?.pinned.title ?? ''
		})),
		internal: idList(row.internal_ids).map((id) => {
			const r = internal.get(id);
			return {
				id,
				ref: r?.refCode ?? '(removed)',
				title: r?.title ?? '',
				// Where it is written (#123): the document opens in the sheet.
				artifactId: r?.artifactId ?? null,
				where: r ? whereWritten(r) : null
			};
		}),
		documents: listLinks(app, engagementId, { evidenceItemId: String(row.id) }).map((l) => ({
			artifactId: l.artifactId,
			name: l.artifactTitle,
			locator: l.locator,
			sufficiency: l.sufficiency,
			status: l.status
		}))
	};
}

evidenceDefinition.extra = (app, row) => evidenceLinks(app, row);
evidenceDefinition.linkCount = (app, row) => {
	const x = evidenceLinks(app, row);
	return x.requirements.length + x.internal.length + x.documents.length;
};

/** Whether an item's first version was written by AI (#252). */
export function writtenByAgent(app: AppDatabase, type: string, id: string): boolean {
	const r = app.sqlite
		.prepare(
			'SELECT author_agent FROM revision WHERE entity_type = ? AND entity_id = ? ORDER BY version LIMIT 1'
		)
		.get(type, id) as { author_agent: string | null } | undefined;
	return !!r?.author_agent;
}
