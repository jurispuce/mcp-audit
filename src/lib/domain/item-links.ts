import type { AppDatabase } from '#lib/db/client.ts';
import { NotFoundError, ValidationError } from './errors';
import { entityDefinition } from './registry';
import { deleteEntity, readRow, updateEntity, type Actor, type Row } from './write';
import './entities';

/**
 * Links of any item, both ways (#187): what it points to and what points to it, read from every
 * reference in the data model, so each item sheet shows the same picture from either end. A link the
 * auditor may take back (a list entry or an evidence link) can be removed from either end; a reference
 * that defines the item (a finding's unit, a note's event) is shown but not removable.
 */

export interface ItemLink {
	/** How the other item relates to this one, for example "Findings that name it". */
	relation: string;
	type: string;
	id: string;
	title: string;
	/** A short extra, for example "Supports · p. 3" or "Proposed". */
	note: string | null;
	removable: boolean;
	/** The key `unlinkItem` takes to remove it. */
	key: string;
}

interface Reference {
	/** Table and entity type holding the reference. */
	from: string;
	column: string;
	to: string;
	/** A JSON list of ids rather than one id. */
	many?: boolean;
	/** Seen from the holder, and seen from the item it names. */
	forward: string;
	back: string;
	removable?: boolean;
}

const REFERENCES: Reference[] = [
	{
		from: 'finding',
		column: 'limitation_ids',
		to: 'limitation',
		many: true,
		forward: 'Limitations',
		back: 'Findings that name it',
		removable: true
	},
	{
		from: 'finding',
		column: 'evidence_item_ids',
		to: 'evidence_item',
		many: true,
		forward: 'Evidence relied on',
		back: 'Findings that rely on it',
		removable: true
	},
	{
		from: 'finding',
		column: 'assessment_unit_id',
		to: 'assessment_unit',
		forward: 'Assessment unit',
		back: 'Finding'
	},
	{
		from: 'cap_response',
		column: 'finding_id',
		to: 'finding',
		forward: 'Finding',
		back: 'Action plan answers'
	},
	{
		from: 'cap_response',
		column: 'source_artifact_id',
		to: 'artifact',
		forward: 'Taken from',
		back: 'Action plan answers taken from it'
	},
	{
		from: 'report_version',
		column: 'artifact_id',
		to: 'artifact',
		forward: 'Document',
		back: 'Report version'
	},
	{
		from: 'assessment_unit',
		column: 'engagement_requirement_id',
		to: 'engagement_requirement',
		forward: 'Selected requirement',
		back: 'Assessment units'
	},
	{ from: 'assessment_unit', column: 'scope_id', to: 'scope', forward: 'Scope', back: 'Assessment units' },
	{
		from: 'engagement_requirement',
		column: 'requirement_id',
		to: 'requirement',
		forward: 'Requirement',
		back: 'Selected in the engagement'
	},
	{
		from: 'risk',
		column: 'requirement_ids',
		to: 'requirement',
		many: true,
		forward: 'Requirements',
		back: 'Risks',
		removable: true
	},
	{
		from: 'risk',
		column: 'scope_ids',
		to: 'scope',
		many: true,
		forward: 'Scopes',
		back: 'Risks',
		removable: true
	},
	{
		from: 'event',
		column: 'requirement_ids',
		to: 'requirement',
		many: true,
		forward: 'Requirements',
		back: 'Events',
		removable: true
	},
	{
		from: 'event',
		column: 'participant_ids',
		to: 'person',
		many: true,
		forward: 'Participants',
		back: 'Events',
		removable: true
	},
	{ from: 'evidence_item', column: 'event_id', to: 'event', forward: 'Event', back: 'Planned evidence' },
	{
		from: 'evidence_item',
		column: 'requirement_ids',
		to: 'requirement',
		many: true,
		forward: 'Requirements',
		back: 'Planned evidence',
		removable: true
	},
	{
		from: 'evidence_item',
		column: 'internal_ids',
		to: 'requirement',
		many: true,
		forward: 'Internal requirements',
		back: 'Planned evidence',
		removable: true
	},
	{ from: 'evidence_item', column: 'scope_id', to: 'scope', forward: 'Scope', back: 'Planned evidence' },
	{ from: 'note', column: 'event_id', to: 'event', forward: 'Event', back: 'Notes' },
	{ from: 'artifact', column: 'event_id', to: 'event', forward: 'Event', back: 'Documents' },
	{
		from: 'artifact',
		column: 'supersedes_id',
		to: 'artifact',
		forward: 'Earlier version',
		back: 'Newer version'
	},
	{
		from: 'soa_entry',
		column: 'artifact_id',
		to: 'artifact',
		forward: 'Statement of Applicability',
		back: 'SoA entries'
	},
	{
		from: 'soa_entry',
		column: 'requirement_id',
		to: 'requirement',
		forward: 'Requirement',
		back: 'SoA entries'
	},
	{ from: 'requirement', column: 'source_id', to: 'source', forward: 'Source', back: 'Requirements' },
	{
		from: 'source',
		column: 'artifact_id',
		to: 'artifact',
		forward: 'Document',
		back: 'Internal requirements source'
	}
];

/** Mention types name the entity they point to. */
const MENTION_ENTITY: Record<string, string> = {
	requirement: 'requirement',
	internal_requirement: 'requirement',
	artifact: 'artifact',
	person: 'person',
	evidence_item: 'evidence_item'
};

/** No more than this many of one relation; a library source can hold hundreds of requirements. */
const LIMIT = 200;

const ids = (v: unknown): string[] => {
	if (Array.isArray(v)) return v.map(String);
	if (typeof v !== 'string' || !v) return [];
	try {
		const list = JSON.parse(v) as unknown;
		return Array.isArray(list) ? list.map(String) : [];
	} catch {
		return [];
	}
};

function mentionsOf(v: unknown): { type: string; id: string }[] {
	try {
		const list = (typeof v === 'string' ? JSON.parse(v) : v) as unknown;
		return Array.isArray(list) ? (list as { type: string; id: string }[]) : [];
	} catch {
		return [];
	}
}

function hasColumn(app: AppDatabase, table: string, column: string): boolean {
	return (
		(app.sqlite.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(table, column) ?? null) !==
		null
	);
}

function live(app: AppDatabase, type: string, id: string): Row | null {
	try {
		const row = readRow(app, entityDefinition(type), id);
		return row && Number(row.deleted) !== 1 ? row : null;
	} catch {
		return null;
	}
}

/** A readable title: codes first, then the words, for the kinds whose label alone says little. */
function titleOf(app: AppDatabase, type: string, row: Row): string {
	const code = (row.ref_code ?? row.register_code ?? null) as string | null;
	const words = (() => {
		switch (type) {
			case 'finding':
				return String(row.statement || row.rationale || 'Finding');
			case 'assessment_unit': {
				const er = live(app, 'engagement_requirement', String(row.engagement_requirement_id));
				const req = er ? live(app, 'requirement', String(er.requirement_id)) : null;
				const scope = row.scope_id ? live(app, 'scope', String(row.scope_id)) : null;
				return [req ? `${req.ref_code} ${req.title}` : 'Assessment unit', scope?.name]
					.filter(Boolean)
					.join(' · ');
			}
			case 'engagement_requirement': {
				const req = live(app, 'requirement', String(row.requirement_id));
				return req ? `${req.ref_code} ${req.title}` : 'Selected requirement';
			}
			case 'limitation':
				return String(row.text);
			default:
				return entityDefinition(type).label(row);
		}
	})();
	const text = code && !words.startsWith(String(code)) ? `${code} ${words}` : words;
	return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function noteOf(type: string, row: Row): string | null {
	const proposed = row.status === 'proposed' || Number(row.proposed) === 1 ? 'Proposed' : null;
	if (type === 'finding')
		return row.status === 'approved' ? 'Approved' : row.status === 'draft' ? 'Draft' : 'Proposed';
	return proposed;
}

/**
 * Every link of one item. Inside an engagement (`engagementId`, or the item's own), only that
 * engagement's items are listed, so a shared requirement never shows another audit's events.
 */
export function itemLinks(
	app: AppDatabase,
	type: string,
	id: string,
	engagementId?: string | null
): ItemLink[] {
	const row = live(app, type, id) ?? (readRow(app, entityDefinition(type), id) as Row | null);
	if (!row) throw new NotFoundError(`${type} ${id} not found`);
	const scope = (row.engagement_id as string | null) ?? engagementId ?? null;
	const out: ItemLink[] = [];
	const push = (
		relation: string,
		otherType: string,
		other: Row,
		removable: boolean,
		key: string,
		note?: string | null
	) => {
		if (out.some((l) => l.relation === relation && l.type === otherType && l.id === other.id)) return;
		out.push({
			relation,
			type: otherType,
			id: String(other.id),
			title: titleOf(app, otherType, other),
			note: note ?? noteOf(otherType, other),
			removable,
			key
		});
	};

	for (const ref of REFERENCES) {
		// Forward: this item holds the reference.
		if (ref.from === type) {
			for (const otherId of ref.many
				? ids(row[ref.column])
				: row[ref.column]
					? [String(row[ref.column])]
					: []) {
				const other = live(app, ref.to, otherId);
				if (other)
					push(ref.forward, ref.to, other, !!ref.removable, `${ref.from}.${ref.column}:${id}:${otherId}`);
			}
		}
		// Back: another item names this one.
		if (ref.to === type) {
			const scoped = hasColumn(app, ref.from, 'engagement_id');
			if (scoped && !scope) continue;
			const where = ref.many
				? `EXISTS (SELECT 1 FROM json_each(t.${ref.column}) j WHERE j.value = ?)`
				: `t.${ref.column} = ?`;
			const rows = app.sqlite
				.prepare(
					`SELECT t.* FROM ${ref.from} t WHERE t.deleted = 0 AND ${where}${scoped ? ' AND t.engagement_id = ?' : ''} LIMIT ${LIMIT}`
				)
				.all(...(scoped ? [id, scope] : [id])) as Row[];
			for (const r of rows)
				push(ref.back, ref.from, r, !!ref.removable, `${ref.from}.${ref.column}:${r.id}:${id}`);
		}
	}

	// Evidence links join a document and planned evidence, with how well and where.
	const linkNote = (l: Row) =>
		[
			l.sufficiency === 'supports'
				? 'Supports'
				: l.sufficiency === 'partial'
					? 'Partly supports'
					: 'Contradicts',
			l.locator,
			l.status === 'proposed' ? 'Proposed' : null
		]
			.filter(Boolean)
			.join(' · ');
	if (type === 'artifact' || type === 'evidence_item') {
		const mine = type === 'artifact' ? 'artifact_id' : 'evidence_item_id';
		const theirs = type === 'artifact' ? 'evidence_item_id' : 'artifact_id';
		const otherType = type === 'artifact' ? 'evidence_item' : 'artifact';
		const links = app.sqlite
			.prepare(`SELECT * FROM evidence_link WHERE deleted = 0 AND ${mine} = ? LIMIT ${LIMIT}`)
			.all(id) as Row[];
		for (const l of links) {
			const other = live(app, otherType, String(l[theirs]));
			if (other)
				push(
					type === 'artifact' ? 'Evidence it shows' : 'Documents',
					otherType,
					other,
					true,
					`evidence_link:${l.id}`,
					linkNote(l)
				);
		}
	}

	// Notes mention items; the note's text carries the mention, so it is changed by editing the note.
	if (type === 'note') {
		for (const m of mentionsOf(row.mentions)) {
			const t = MENTION_ENTITY[m.type];
			const other = t && m.id ? live(app, t, m.id) : null;
			if (t && other) push('Mentions', t, other, false, `note.mentions:${id}:${m.id}`);
		}
	} else if (Object.values(MENTION_ENTITY).includes(type) && scope) {
		const notes = app.sqlite
			.prepare(
				`SELECT t.* FROM note t WHERE t.deleted = 0 AND t.engagement_id = ?
				 AND EXISTS (SELECT 1 FROM json_each(t.mentions) j WHERE json_extract(j.value, '$.id') = ?) LIMIT ${LIMIT}`
			)
			.all(scope, id) as Row[];
		for (const n of notes) push('Notes that mention it', 'note', n, false, `note.mentions:${n.id}:${id}`);
	}

	return out;
}

/**
 * Remove one link, from either end, as a new version of the item holding it (an evidence link is
 * deleted as a flag). The holder's own rules still apply: an approved finding is locked until reopened.
 */
export function unlinkItem(app: AppDatabase, actor: Actor, key: string, engagementId: string): void {
	if (key.startsWith('evidence_link:')) {
		const id = key.slice('evidence_link:'.length);
		const def = entityDefinition('evidence_link');
		const row = readRow(app, def, id);
		if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
			throw new NotFoundError('Link not found');
		deleteEntity(app, actor, def, id, Number(row.current_version), 'Link removed');
		return;
	}
	const [path, holderId, otherId] = key.split(':');
	const [from, column] = (path ?? '').split('.');
	const ref = REFERENCES.find((r) => r.from === from && r.column === column);
	if (!ref || !holderId || !otherId) throw new ValidationError('Unknown link.');
	if (!ref.removable) throw new ValidationError('This link is part of the item; it cannot be removed.');
	const def = entityDefinition(ref.from);
	const row = readRow(app, def, holderId);
	if (!row || Number(row.deleted) === 1 || row.engagement_id !== engagementId)
		throw new NotFoundError('Item not found');
	const before = ids(row[ref.column]);
	if (!before.includes(otherId)) return;
	const other = live(app, ref.to, otherId);
	updateEntity(
		app,
		actor,
		def,
		holderId,
		Number(row.current_version),
		{ [ref.column]: before.filter((x) => x !== otherId) },
		`Link removed: ${other ? titleOf(app, ref.to, other) : otherId}`
	);
}
