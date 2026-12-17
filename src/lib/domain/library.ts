import type { AppDatabase } from '#lib/db/client.ts';
import { searchText } from '#lib/db/fts.ts';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import { assertCanReadRequirement, requireHuman } from './guards';
import { latestAuthorship } from './history';
import { registerEntity } from './registry';
import {
	createEntity,
	deleteEntity,
	readRow,
	updateEntity,
	write,
	type Actor,
	type EntityDefinition,
	type Row,
	type SqlValue
} from './write';

/**
 * The requirement library: sources, requirements in a tree, typed links between requirements,
 * guidance and criteria. Every row is a versioned entity written through `write()`.
 */

export const SOURCE_TYPES = ['law', 'standard', 'internal'] as const;
export const LINK_TYPES = ['details', 'explains', 'implements', 'equivalent', 'conflicts'] as const;
export type LinkType = (typeof LINK_TYPES)[number];
export const COVERAGE = ['full', 'partial'] as const;

export const LINK_LABELS: Record<LinkType, { forward: string; backward: string }> = {
	details: { forward: 'Details', backward: 'Detailed by' },
	explains: { forward: 'Explains', backward: 'Explained by' },
	implements: { forward: 'Implements', backward: 'Implemented by' },
	equivalent: { forward: 'Equivalent to', backward: 'Equivalent to' },
	conflicts: { forward: 'Conflicts with', backward: 'Conflicts with' }
};

const str = (v: unknown) => (v == null ? '' : String(v)).trim();
const optional = (v: unknown) => {
	const s = str(v);
	return s ? s : null;
};

/** Accepts "en", "lv", "en-GB". Stored lower case. */
export function normalizeLanguage(v: unknown): string {
	const s = str(v).toLowerCase();
	if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(s))
		throw new ValidationError('Language must be a code such as "en" or "lv".', {
			language: 'Use a code such as en or lv'
		});
	return s;
}

function pick(input: Record<string, unknown>, existing: Row | null, col: string, key = col): boolean {
	return key in input || !existing;
}

// ---- Roles (#108): whom a source addresses, and which of them a requirement applies to

export interface SourceRole {
	key: string;
	label: string;
	description: string | null;
}

const ROLE_KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_ROLES = 20;

function asList(v: unknown): unknown[] | null {
	if (v == null || v === '') return null;
	if (Array.isArray(v)) return v;
	if (typeof v === 'string') {
		try {
			const parsed = JSON.parse(v);
			if (Array.isArray(parsed)) return parsed;
		} catch {
			// a plain string is one item
		}
		return v.split(',');
	}
	throw new ValidationError('Roles must be a list.', { roles: 'A list' });
}

/** A key from a label: "Essential entity" becomes "essential-entity". */
export function roleKey(label: string): string {
	return label
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 32)
		.replace(/-+$/, '');
}

/** A source's roles, checked, as stored JSON (null for none). */
export function cleanSourceRoles(v: unknown): string | null {
	const list = asList(v);
	if (!list || list.length === 0) return null;
	if (list.length > MAX_ROLES)
		throw new ValidationError(`At most ${MAX_ROLES} roles.`, { roles: 'Too many' });
	const seen = new Set<string>();
	const roles: SourceRole[] = list.map((item) => {
		const o = (typeof item === 'object' && item ? item : { label: item }) as Record<string, unknown>;
		const label = str(o.label);
		if (!label) throw new ValidationError('Each role needs a label.', { roles: 'Label required' });
		// A label with no Latin letters (for example in Cyrillic) gets a numbered key.
		let key = str(o.key).toLowerCase() || roleKey(label);
		if (!key) for (let n = 1; !key || seen.has(key); n++) key = `role-${n}`;
		if (!ROLE_KEY.test(key))
			throw new ValidationError(`Role key "${key}": lower-case letters, digits and dashes.`, {
				roles: 'Invalid key'
			});
		if (seen.has(key)) throw new ValidationError(`Role "${key}" is listed twice.`, { roles: 'Duplicate' });
		seen.add(key);
		return { key, label: label.slice(0, 120), description: optional(o.description)?.slice(0, 500) ?? null };
	});
	return JSON.stringify(roles);
}

export function parseSourceRoles(v: unknown): SourceRole[] {
	if (!v) return [];
	try {
		const list = JSON.parse(String(v));
		return Array.isArray(list) ? (list as SourceRole[]) : [];
	} catch {
		return [];
	}
}

/** A requirement's role keys, as stored JSON (null: it applies to everyone the source addresses). */
export function cleanRequirementRoles(v: unknown): string | null {
	const list = asList(v);
	const keys = [...new Set((list ?? []).map((k) => str(k).toLowerCase()).filter(Boolean))];
	return keys.length ? JSON.stringify(keys) : null;
}

export function parseRequirementRoles(v: unknown): string[] {
	if (!v) return [];
	try {
		const list = JSON.parse(String(v));
		return Array.isArray(list) ? list.map(String) : [];
	} catch {
		return [];
	}
}

const rolesLine = (v: unknown) =>
	parseSourceRoles(v)
		.map((r) => r.label)
		.join(', ');

// ---- Entity definitions

export const sourceDefinition: EntityDefinition = registerEntity({
	type: 'source',
	table: 'source',
	columns: [
		'code',
		'type',
		'title',
		'edition',
		'language',
		'licence_note',
		'auditee_id',
		'artifact_id',
		'engagement_id',
		'document_id',
		'status',
		'roles'
	],
	detailColumns: ['code', 'type', 'title', 'edition', 'language', 'licence_note', 'roles'],
	fieldLabels: {
		code: 'Code',
		type: 'Type',
		title: 'Title',
		edition: 'Edition',
		language: 'Language',
		licence_note: 'Licence note',
		roles: 'Applies to'
	},
	formatValue(column, value) {
		if (column === 'roles') return rolesLine(value);
		if (column === 'deleted') return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	parse(input, existing) {
		const out: Row = {};
		if (pick(input, existing, 'code')) {
			const code = str(input.code).toLowerCase();
			if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(code))
				throw new ValidationError('Code: letters, digits, dot, dash or underscore.', { code: 'Invalid' });
			out.code = code;
		}
		if (pick(input, existing, 'type')) {
			const type = str(input.type || 'standard');
			if (!(SOURCE_TYPES as readonly string[]).includes(type))
				throw new ValidationError('Type is law, standard or internal.', { type: 'Invalid' });
			out.type = type;
		}
		if (pick(input, existing, 'title')) {
			const title = str(input.title);
			if (!title) throw new ValidationError('Title is required.', { title: 'Required' });
			out.title = title;
		}
		if (pick(input, existing, 'language')) out.language = normalizeLanguage(input.language ?? 'en');
		for (const col of [
			'edition',
			'licence_note',
			'auditee_id',
			'artifact_id',
			'engagement_id',
			'document_id'
		])
			if (col in input) out[col] = optional(input[col]);
		if ('status' in input) {
			const st = str(input.status);
			if (st !== 'proposed' && st !== 'active') throw new ValidationError('A source is proposed or active.');
			out.status = st;
		}
		if ('roles' in input) out.roles = cleanSourceRoles(input.roles);
		return out;
	},
	/** A source AI creates is proposed (#69); publishing it is a person's decision. */
	judgement: (_row, op) => (op === 'create' ? { column: 'status', proposed: 'proposed' } : null),
	authorize(app, actor, op) {
		if (actor.channel !== 'ui' || actor.agent) {
			const data = 'data' in op ? (op.data as Record<string, unknown>) : {};
			if (data.status === 'active')
				throw new ForbiddenError('Publishing a source is done by a person in the app.');
			// AI only adds roles (#112): removing, renaming or rewriting one is a person's decision.
			if ('roles' in data && op.op === 'update') {
				const before = parseSourceRoles(readRow(app, sourceDefinition, op.id)?.roles);
				const after = new Map(parseSourceRoles(cleanSourceRoles(data.roles)).map((r) => [r.key, r]));
				const changed = before.filter((r) => {
					const now = after.get(r.key);
					return !now || now.label !== r.label || now.description !== r.description;
				});
				if (changed.length)
					throw new ForbiddenError(
						`AI can add roles but not remove or change them (${changed.map((r) => r.label).join(', ')}); a person does that on Library, Import.`
					);
			}
		}
	},
	/** A role that requirements use cannot be removed (#112). */
	afterWrite(app, _actor, row) {
		const keys = new Set(parseSourceRoles(row.roles).map((r) => r.key));
		const counts = new Map<string, number>();
		const rows = app.sqlite
			.prepare('SELECT roles FROM requirement WHERE source_id = ? AND deleted = 0 AND roles IS NOT NULL')
			.all(String(row.id)) as { roles: string }[];
		for (const r of rows)
			for (const k of parseRequirementRoles(r.roles))
				if (!keys.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
		if (counts.size)
			throw new ValidationError(
				`${[...counts].map(([k, n]) => `"${k}" is used by ${n} ${n === 1 ? 'requirement' : 'requirements'}`).join('; ')}. Change those requirements first, then remove the role.`,
				{ roles: 'In use' }
			);
	},
	search: (row) => ({ title: row.title as string, code: row.code as string }),
	label: (row) => String(row.title),
	refLine: (row) => [row.code, row.edition, String(row.language).toUpperCase()].filter(Boolean).join(' · ')
});

export const requirementDefinition: EntityDefinition = registerEntity({
	type: 'requirement',
	table: 'requirement',
	columns: [
		'source_id',
		'ref_code',
		'title',
		'text',
		'language',
		'translation_of',
		'locator',
		'parent_id',
		'origin',
		'status',
		'quote',
		'position',
		'recheck',
		'recheck_passage',
		'recheck_proposal',
		'recheck_reason',
		'roles',
		'auditable'
	],
	detailColumns: [
		'ref_code',
		'title',
		'text',
		'quote',
		'roles',
		'auditable',
		'language',
		'locator',
		'status'
	],
	fieldLabels: {
		ref_code: 'Reference',
		title: 'Title',
		text: 'Text',
		language: 'Language',
		translation_of: 'Translation of',
		locator: 'Locator',
		parent_id: 'Parent',
		origin: 'Origin',
		status: 'Status',
		quote: 'Source text',
		roles: 'Applies to',
		auditable: 'Audited',
		position: 'Position',
		recheck: 'Recheck',
		recheck_passage: 'Closest passage in the new version',
		recheck_proposal: 'Proposed after the new version',
		recheck_reason: 'Why'
	},
	formatValue(column, value) {
		if (column === 'language') return String(value ?? '').toUpperCase();
		if (column === 'status') return value === 'proposed' ? 'Proposed' : 'Confirmed';
		if (column === 'deleted') return Number(value) === 1 ? 'Yes' : 'No';
		if (column === 'roles') return parseRequirementRoles(value).join(', ') || 'All';
		if (column === 'auditable') return Number(value) === 0 ? 'No, a heading only' : 'Yes';
		return value == null ? '' : String(value);
	},
	parse(input, existing) {
		const out: Row = {};
		if (pick(input, existing, 'source_id')) {
			if (existing && str(input.source_id) !== existing.source_id)
				throw new ValidationError('A requirement cannot move to another source.');
			out.source_id = str(input.source_id);
			if (!out.source_id) throw new ValidationError('Source is required.');
		}
		if (pick(input, existing, 'ref_code')) {
			const ref = str(input.ref_code);
			if (!ref) throw new ValidationError('Reference code is required.', { ref_code: 'Required' });
			if (ref.length > 64)
				throw new ValidationError('Reference code is too long.', { ref_code: 'At most 64 characters' });
			out.ref_code = ref;
		}
		if (pick(input, existing, 'title')) {
			const title = str(input.title);
			if (!title) throw new ValidationError('Title is required.', { title: 'Required' });
			out.title = title;
		}
		if ('text' in input) out.text = optional(input.text);
		if (pick(input, existing, 'language')) out.language = normalizeLanguage(input.language);
		for (const col of ['translation_of', 'locator', 'parent_id', 'quote'])
			if (col in input) out[col] = optional(input[col]);
		if (pick(input, existing, 'origin')) {
			const origin = str(input.origin || 'external');
			if (origin !== 'external' && origin !== 'internal')
				throw new ValidationError('Origin is external or internal.');
			out.origin = origin;
		}
		if (pick(input, existing, 'status')) {
			const status = str(input.status || 'confirmed');
			if (status !== 'proposed' && status !== 'confirmed')
				throw new ValidationError('Status is proposed or confirmed.');
			out.status = status;
		}
		if ('auditable' in input) out.auditable = isFalse(input.auditable) ? 0 : 1;
		if ('position' in input) out.position = Number(input.position) || 0;
		else if (!existing) out.position = 0;
		if ('recheck' in input) {
			const v = optional(input.recheck);
			if (v && v !== 'unchanged' && v !== 'needs_review')
				throw new ValidationError('Recheck is unchanged or needs_review.');
			out.recheck = v;
		}
		if ('recheck_passage' in input) out.recheck_passage = optional(input.recheck_passage);
		if ('recheck_proposal' in input) {
			const v = optional(input.recheck_proposal);
			if (v && v !== 'update' && v !== 'remove')
				throw new ValidationError('A recheck proposal is update or remove.');
			out.recheck_proposal = v;
		}
		if ('recheck_reason' in input) out.recheck_reason = optional(input.recheck_reason);
		if ('roles' in input) out.roles = cleanRequirementRoles(input.roles);
		return out;
	},
	afterWrite(app, _actor, row) {
		const id = String(row.id);
		const keys = parseRequirementRoles(row.roles);
		if (keys.length) {
			const source = app.sqlite
				.prepare('SELECT roles FROM source WHERE id = ?')
				.get(String(row.source_id)) as { roles: string | null } | undefined;
			const known = new Set(parseSourceRoles(source?.roles).map((r) => r.key));
			const unknown = keys.filter((k) => !known.has(k));
			if (unknown.length)
				throw new ValidationError(
					`Unknown role ${unknown.map((k) => `"${k}"`).join(', ')}: use the keys of the source's roles${known.size ? ` (${[...known].join(', ')})` : ', which has none yet'}.`,
					{ roles: 'Unknown role' }
				);
		}
		if (row.parent_id) {
			const parent = readRow(app, requirementDefinition, String(row.parent_id));
			if (!parent || parent.source_id !== row.source_id)
				throw new ValidationError('The parent must be a requirement in the same source.');
			// No cycles: walk up from the parent.
			let cursor: Row | null = parent;
			for (let i = 0; cursor && i < 64; i++) {
				if (cursor.id === id) throw new ValidationError('A requirement cannot be its own ancestor.');
				cursor = cursor.parent_id ? readRow(app, requirementDefinition, String(cursor.parent_id)) : null;
			}
		}
		if (row.translation_of) {
			const other = readRow(app, requirementDefinition, String(row.translation_of));
			if (!other || other.id === id)
				throw new ValidationError('Translation of: choose another existing requirement.');
			if (other.language === row.language)
				throw new ValidationError('A translation must be in another language.', {
					translation_of: 'Same language'
				});
		}
	},
	/** An internal requirement follows its engagement's AI switch. */
	engagementOf(app, row) {
		const e = app.sqlite
			.prepare(
				`SELECT e.id, e.ai_allowed FROM source s JOIN engagement e ON e.id = s.engagement_id WHERE s.id = ?`
			)
			.get(String(row.source_id)) as { id: string; ai_allowed: number } | undefined;
		return e ? { id: e.id, aiAllowed: e.ai_allowed === 1 } : null;
	},
	/** Every AI write to a requirement is a proposal until a person accepts it (#69). */
	judgement: () => ({ column: 'status', proposed: 'proposed' }),
	search: (row) => ({
		ref_code: row.ref_code as string,
		title: row.title as string,
		text: row.text as string | null,
		quote: row.quote as string | null
	}),
	label: (row) => String(row.title),
	refLine: (row) => `${row.ref_code} · ${String(row.language).toUpperCase()}`
});

export const linkDefinition: EntityDefinition = registerEntity({
	type: 'requirement_link',
	table: 'requirement_link',
	columns: ['from_id', 'to_id', 'type', 'coverage', 'note', 'status'],
	fieldLabels: {
		from_id: 'From',
		to_id: 'To',
		type: 'Type',
		coverage: 'Coverage',
		note: 'Reason',
		status: 'Status'
	},
	parse(input, existing) {
		const out: Row = {};
		for (const col of ['from_id', 'to_id'] as const) {
			if (pick(input, existing, col)) {
				if (existing && str(input[col]) !== existing[col])
					throw new ValidationError('A link cannot be moved; remove it and add a new one.');
				out[col] = str(input[col]);
				if (!out[col]) throw new ValidationError('Both ends of a link are required.');
			}
		}
		const type = 'type' in input || !existing ? str(input.type) : String(existing.type);
		if (!(LINK_TYPES as readonly string[]).includes(type))
			throw new ValidationError('Link type is details, explains, implements, equivalent or conflicts.', {
				type: 'Invalid'
			});
		if ('type' in input || !existing) out.type = type;
		if ('coverage' in input || 'type' in input || !existing) {
			const coverage = optional(input.coverage ?? (existing?.coverage as SqlValue));
			if (type === 'implements') {
				if (!coverage || !(COVERAGE as readonly string[]).includes(coverage))
					throw new ValidationError('Implements needs coverage: full or partial.', {
						coverage: 'Choose full or partial'
					});
				out.coverage = coverage;
			} else out.coverage = null;
		}
		if ('note' in input) out.note = optional(input.note);
		if ('status' in input || !existing) {
			const st = str(input.status || 'confirmed');
			if (st !== 'proposed' && st !== 'confirmed')
				throw new ValidationError('A link is proposed or confirmed.');
			out.status = st;
		}
		return out;
	},
	/** A link AI makes is a proposal until a person confirms it (#69). */
	judgement: () => ({ column: 'status', proposed: 'proposed' }),
	afterWrite(app, _actor, row) {
		if (Number(row.deleted) === 1) return;
		if (row.from_id === row.to_id) throw new ValidationError('A requirement cannot link to itself.');
		for (const end of [row.from_id, row.to_id]) {
			const r = readRow(app, requirementDefinition, String(end));
			if (!r || Number(r.deleted) === 1)
				throw new ValidationError('Both ends must be existing requirements.');
		}
		// Internal requirements never cross from one auditee to another, not even through a link.
		const owners = app.sqlite
			.prepare(
				`SELECT DISTINCT s.auditee_id AS a FROM requirement r JOIN source s ON s.id = r.source_id
				  WHERE r.id IN (?, ?) AND s.auditee_id IS NOT NULL`
			)
			.all(row.from_id, row.to_id) as { a: string }[];
		if (owners.length > 1)
			throw new ValidationError('These requirements belong to different auditees and cannot be linked.');
		const dup = app.sqlite
			.prepare(
				'SELECT id FROM requirement_link WHERE from_id = ? AND to_id = ? AND type = ? AND deleted = 0 AND id <> ?'
			)
			.get(row.from_id, row.to_id, row.type, row.id);
		if (dup) throw new ValidationError('This link already exists.');
	},
	label: (row) => `${LINK_LABELS[row.type as LinkType]?.forward ?? row.type}`,
	refLine: (row) => `Link${row.coverage ? ` · ${row.coverage} coverage` : ''}`
});

export const guidanceDefinition: EntityDefinition = registerEntity({
	type: 'guidance',
	table: 'guidance',
	columns: ['requirement_id', 'body'],
	fieldLabels: { requirement_id: 'Requirement', body: 'Guidance' },
	detailColumns: ['body'],
	parse(input, existing) {
		const out: Row = {};
		if (!existing) out.requirement_id = str(input.requirement_id);
		if ('body' in input || !existing) {
			const body = str(input.body);
			if (body.length > 20000) throw new ValidationError('Guidance is at most 20,000 characters.');
			out.body = body;
		}
		return out;
	},
	search: (row) => ({ body: row.body as string }),
	label: () => 'Guidance'
});

export const criterionDefinition: EntityDefinition = registerEntity({
	type: 'criterion',
	table: 'criterion',
	columns: ['requirement_id', 'engagement_id', 'text', 'expected_evidence', 'position'],
	fieldLabels: {
		text: 'Criterion',
		expected_evidence: 'Expected evidence',
		engagement_id: 'Engagement',
		position: 'Position'
	},
	detailColumns: ['text', 'expected_evidence'],
	formatValue(column, value) {
		if (column === 'expected_evidence') return parseEvidence(value).join('; ');
		if (column === 'deleted') return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	parse(input, existing) {
		const out: Row = {};
		if (!existing) {
			out.requirement_id = str(input.requirement_id);
			out.engagement_id = optional(input.engagement_id);
		}
		if ('text' in input || !existing) {
			const text = str(input.text);
			if (!text) throw new ValidationError('Write the criterion.', { text: 'Required' });
			out.text = text;
		}
		if ('expected_evidence' in input || !existing)
			out.expected_evidence = JSON.stringify(cleanEvidence(input.expected_evidence));
		if ('position' in input) out.position = Number(input.position) || 0;
		return out;
	},
	search: (row) => ({ text: row.text as string }),
	label: (row) => String(row.text).slice(0, 80)
});

export function cleanEvidence(v: unknown): string[] {
	const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : [];
	return list.map((x) => str(x)).filter(Boolean);
}

export function parseEvidence(v: unknown): string[] {
	if (Array.isArray(v)) return v.map(String);
	try {
		const parsed = JSON.parse(String(v ?? '[]'));
		return Array.isArray(parsed) ? parsed.map(String) : [];
	} catch {
		return [];
	}
}

// ---- Read models

export interface Source {
	id: string;
	code: string;
	type: string;
	title: string;
	edition: string | null;
	language: string;
	licenceNote: string | null;
	/** Whom the source addresses (#108), in the document's order. */
	roles: SourceRole[];
	/** The library document it was imported from. */
	documentId: string | null;
	status: 'proposed' | 'active';
	version: number;
	requirementCount: number;
	/** Requirements in the source that wait for review. */
	proposedCount: number;
}

export interface Requirement {
	id: string;
	sourceId: string;
	sourceCode: string;
	sourceTitle: string;
	refCode: string;
	title: string;
	text: string | null;
	/** The original passage when `text` is reworded to stand on its own (#108); internal: the quote. */
	sourceText: string | null;
	/** Keys of the source's roles it applies to; empty means all. */
	roles: string[];
	language: string;
	translationOf: string | null;
	parentId: string | null;
	locator: string | null;
	origin: string;
	status: string;
	position: number;
	/** False for a heading only (#243): it structures the source and is not selected or audited. */
	auditable: boolean;
	version: number;
}

export interface TreeNode extends Requirement {
	children: TreeNode[];
}

function toRequirement(r: Row): Requirement {
	return {
		id: String(r.id),
		sourceId: String(r.source_id),
		sourceCode: String(r.source_code ?? ''),
		sourceTitle: String(r.source_title ?? ''),
		refCode: String(r.ref_code),
		title: String(r.title),
		text: (r.text as string | null) ?? null,
		sourceText: (r.quote as string | null) ?? null,
		roles: parseRequirementRoles(r.roles),
		language: String(r.language),
		translationOf: (r.translation_of as string | null) ?? null,
		parentId: (r.parent_id as string | null) ?? null,
		locator: (r.locator as string | null) ?? null,
		origin: String(r.origin),
		status: String(r.status),
		position: Number(r.position),
		auditable: Number(r.auditable ?? 1) !== 0,
		version: Number(r.current_version)
	};
}

const REQ_SELECT = `SELECT r.*, s.code AS source_code, s.title AS source_title
	FROM requirement r JOIN source s ON s.id = r.source_id`;

/**
 * External sources only: internal sources belong to one auditee and are listed with its engagements.
 * Proposed sources (imported by AI, not yet published) are left out unless asked for.
 */
export function listSources(app: AppDatabase, options: { includeProposed?: boolean } = {}): Source[] {
	const rows = app.sqlite
		.prepare(
			`SELECT s.*, (SELECT count(*) FROM requirement r WHERE r.source_id = s.id AND r.deleted = 0) AS n,
			        (SELECT count(*) FROM requirement r WHERE r.source_id = s.id AND r.deleted = 0 AND r.status = 'proposed') AS p
			   FROM source s WHERE s.deleted = 0 AND s.auditee_id IS NULL ${options.includeProposed ? '' : "AND s.status = 'active'"}
			  ORDER BY s.title COLLATE NOCASE`
		)
		.all() as Row[];
	return rows.map((r) => ({
		id: String(r.id),
		code: String(r.code),
		type: String(r.type),
		title: String(r.title),
		edition: (r.edition as string | null) ?? null,
		language: String(r.language),
		licenceNote: (r.licence_note as string | null) ?? null,
		roles: parseSourceRoles(r.roles),
		documentId: (r.document_id as string | null) ?? null,
		status: r.status === 'proposed' ? 'proposed' : 'active',
		version: Number(r.current_version),
		requirementCount: Number(r.n),
		proposedCount: Number(r.p)
	}));
}

/** A shared source by code, published or proposed. */
export function getSourceByCode(app: AppDatabase, code: string): Source | null {
	return listSources(app, { includeProposed: true }).find((s) => s.code === code.toLowerCase()) ?? null;
}

export function getRequirement(app: AppDatabase, id: string): Requirement {
	const row = app.sqlite.prepare(`${REQ_SELECT} WHERE r.id = ?`).get(id) as Row | undefined;
	if (!row) throw new NotFoundError('Requirement not found');
	return toRequirement(row);
}

export function findRequirement(app: AppDatabase, sourceId: string, refCode: string): Requirement | null {
	const row = app.sqlite
		.prepare(`${REQ_SELECT} WHERE r.source_id = ? AND r.ref_code = ?`)
		.get(sourceId, refCode) as Row | undefined;
	return row ? toRequirement(row) : null;
}

/** Natural order for codes like "Art. 21(2)(j)", "A.5.15" and "A.5.2": numbers compare as numbers. */
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** The requirements of one source as a tree, in source order. */
export function requirementTree(app: AppDatabase, sourceId: string): TreeNode[] {
	const rows = (
		app.sqlite.prepare(`${REQ_SELECT} WHERE r.source_id = ? AND r.deleted = 0`).all(sourceId) as Row[]
	).map(toRequirement);
	const byId = new Map<string, TreeNode>(rows.map((r) => [r.id, { ...r, children: [] }]));
	const roots: TreeNode[] = [];
	for (const node of byId.values()) {
		const parent = node.parentId ? byId.get(node.parentId) : undefined;
		(parent ? parent.children : roots).push(node);
	}
	const sort = (list: TreeNode[]) => {
		list.sort((a, b) => a.position - b.position || collator.compare(a.refCode, b.refCode));
		list.forEach((n) => sort(n.children));
	};
	sort(roots);
	return roots;
}

/**
 * The requirements of one source in document order, flattened from the tree, for a model to see every
 * reference it may name (#264). Each carries its parent's reference.
 */
export function sourceRequirementList(
	app: AppDatabase,
	sourceId: string
): { node: TreeNode; parentRef: string | null }[] {
	const out: { node: TreeNode; parentRef: string | null }[] = [];
	const walk = (list: TreeNode[], parentRef: string | null) => {
		for (const n of list) {
			out.push({ node: n, parentRef });
			walk(n.children, n.refCode);
		}
	};
	walk(requirementTree(app, sourceId), null);
	return out;
}

/**
 * References of a source closest to one that was not found, most similar first (#271): by edit
 * distance with dots and dashes read alike, so "REQ-7.11.1-02" puts "REQ-7.11-1-02" first.
 */
export function closestRefs(refs: string[], wanted: string, max = 8): string[] {
	const w = separatorsAlike(normalizeRef(wanted));
	const limit = Math.max(3, Math.ceil(w.length / 3));
	return refs
		.map((r) => ({ r, d: editDistance(separatorsAlike(normalizeRef(r)), w) }))
		.filter((x) => x.d <= limit)
		.sort((a, b) => a.d - b.d || collator.compare(a.r, b.r))
		.slice(0, max)
		.map((x) => x.r);
}

// ---- Selecting by role (#110)

/** Whether a requirement applies to a role of its source. No role chosen, or no roles on it: yes. */
export function appliesToRole(roles: readonly string[], role: string | null | undefined): boolean {
	return !role || roles.length === 0 || roles.includes(role);
}

/** A role key of a source, checked: refused when the source has no such role. */
export function assertSourceRole(source: { code: string; roles: SourceRole[] }, role: string): string {
	const key = role.trim().toLowerCase();
	if (!source.roles.some((r) => r.key === key))
		throw new ValidationError(
			source.roles.length
				? `${source.code} has no role "${key}". Its roles: ${source.roles.map((r) => r.key).join(', ')}.`
				: `${source.code} has no roles to choose from.`,
			{ role: 'Unknown role' }
		);
	return key;
}

/** The ids of a source's requirements that apply to a role (all of them without one), in source order. */
export function requirementIdsFor(app: AppDatabase, sourceId: string, role?: string | null): string[] {
	const out: string[] = [];
	const walk = (nodes: TreeNode[]) => {
		for (const n of nodes) {
			// A heading only is never selected (#243).
			if (n.auditable && appliesToRole(n.roles, role)) out.push(n.id);
			walk(n.children);
		}
	};
	walk(requirementTree(app, sourceId));
	return out;
}

export interface RequirementHit extends Requirement {
	snippet: string;
}

/** Full-text search over reference code, title and text, across all external sources or one. */
export function searchRequirements(
	app: AppDatabase,
	query: string,
	options: {
		sourceId?: string;
		limit?: number;
		excludeId?: string;
		includeProposed?: boolean;
		/** Only requirements that apply to this role of their source (#110). */
		role?: string;
	} = {}
): RequirementHit[] {
	const hits = searchText(app.sqlite, query, { entityTypes: ['requirement'], limit: 200 });
	const best = new Map<string, string>();
	for (const h of hits) if (!best.has(h.entityId)) best.set(h.entityId, h.snippet);
	if (best.size === 0) return [];
	const ids = [...best.keys()];
	const rows = app.sqlite
		.prepare(
			`${REQ_SELECT} WHERE r.id IN (${ids.map(() => '?').join(',')}) AND r.deleted = 0 AND s.deleted = 0 AND s.auditee_id IS NULL
			   ${options.includeProposed ? '' : "AND r.status = 'confirmed' AND s.status = 'active'"}`
		)
		.all(...ids) as Row[];
	const byId = new Map(rows.map((r) => [String(r.id), toRequirement(r)]));
	return ids
		.map((id) => byId.get(id))
		.filter(
			(r): r is Requirement =>
				!!r &&
				(!options.sourceId || r.sourceId === options.sourceId) &&
				r.id !== options.excludeId &&
				appliesToRole(r.roles, options.role)
		)
		.slice(0, options.limit ?? 50)
		.map((r) => ({ ...r, snippet: best.get(r.id) ?? '' }));
}

// ---- Links

export interface LinkView {
	id: string;
	version: number;
	type: LinkType;
	/** "Implements" when this requirement is the from end, "Implemented by" when it is the to end. */
	label: string;
	direction: 'out' | 'in';
	coverage: string | null;
	note: string | null;
	status: 'proposed' | 'confirmed';
	other: Requirement;
	/** "Name" or "Claude on behalf of Name": who made the link as it is now. */
	by: string | null;
}

/**
 * Links from and to a requirement. Pass one `cache` when listing many requirements: the requirements
 * at the other end repeat (many internal rules implement the same article) and are read once.
 */
export function linksOf(
	app: AppDatabase,
	requirementId: string,
	cache?: Map<string, ReturnType<typeof getRequirement>>
): LinkView[] {
	const rows = app.sqlite
		.prepare(
			'SELECT * FROM requirement_link WHERE deleted = 0 AND (from_id = ? OR to_id = ?) ORDER BY created_at'
		)
		.all(requirementId, requirementId) as Row[];
	return rows.map((l) => {
		const direction = l.from_id === requirementId ? 'out' : 'in';
		const type = l.type as LinkType;
		return {
			id: String(l.id),
			version: Number(l.current_version),
			type,
			label: direction === 'out' ? LINK_LABELS[type].forward : LINK_LABELS[type].backward,
			direction,
			coverage: (l.coverage as string | null) ?? null,
			note: (l.note as string | null) ?? null,
			status: l.status === 'proposed' ? 'proposed' : 'confirmed',
			other: otherEnd(app, String(direction === 'out' ? l.to_id : l.from_id), cache),
			by: latestAuthorship(app, 'requirement_link', String(l.id))?.by ?? null
		};
	});
}

function otherEnd(
	app: AppDatabase,
	id: string,
	cache?: Map<string, ReturnType<typeof getRequirement>>
): ReturnType<typeof getRequirement> {
	if (!cache) return getRequirement(app, id);
	let r = cache.get(id);
	if (!r) cache.set(id, (r = getRequirement(app, id)));
	return r;
}

export function addLink(
	app: AppDatabase,
	actor: Actor,
	input: { fromId: string; toId: string; type: string; coverage?: string | null; note?: string | null }
) {
	return createEntity(app, actor, linkDefinition, {
		from_id: input.fromId,
		to_id: input.toId,
		type: input.type,
		coverage: input.coverage ?? null,
		note: input.note ?? null
	});
}

export function removeLink(app: AppDatabase, actor: Actor, linkId: string, baseVersion: number) {
	return deleteEntity(app, actor, linkDefinition, linkId, baseVersion, 'Link removed');
}

// ---- Guidance and criteria

export interface GuidanceView {
	id: string;
	body: string;
	version: number;
	by: string | null;
	at: string | null;
}

export function getGuidance(app: AppDatabase, requirementId: string): GuidanceView | null {
	const row = app.sqlite.prepare('SELECT * FROM guidance WHERE requirement_id = ?').get(requirementId) as
		Row | undefined;
	if (!row || Number(row.deleted) === 1) return null;
	const who = latestAuthorship(app, 'guidance', String(row.id));
	return {
		id: String(row.id),
		body: String(row.body),
		version: Number(row.current_version),
		by: who?.by ?? null,
		at: who?.at.toISOString() ?? null
	};
}

/**
 * Create or replace the guidance of a requirement. Guidance is its own versioned item, so editing it
 * never touches the requirement's text or version. `baseVersion` is the guidance version the edit is
 * based on (omit when there is none yet).
 */
export function setGuidance(
	app: AppDatabase,
	actor: Actor,
	requirementId: string,
	body: string,
	baseVersion?: number
) {
	getRequirement(app, requirementId);
	const row = app.sqlite
		.prepare('SELECT id, current_version, deleted FROM guidance WHERE requirement_id = ?')
		.get(requirementId) as Row | undefined;
	if (!row) {
		return createEntity(app, actor, guidanceDefinition, { requirement_id: requirementId, body });
	}
	const base = baseVersion ?? Number(row.current_version);
	if (Number(row.deleted) === 1) {
		// Bring deleted guidance back as a new version with the new text.
		return write(app, actor, guidanceDefinition, {
			op: 'update',
			id: String(row.id),
			baseVersion: base,
			data: { body, deleted: false }
		});
	}
	return updateEntity(app, actor, guidanceDefinition, String(row.id), base, { body });
}

export interface CriterionView {
	id: string;
	text: string;
	expectedEvidence: string[];
	engagementId: string | null;
	version: number;
	by: string | null;
}

/** General criteria (no engagement) of a requirement, in order. */
export function criteriaOf(
	app: AppDatabase,
	requirementId: string,
	engagementId: string | null = null
): CriterionView[] {
	const rows = app.sqlite
		.prepare(
			`SELECT * FROM criterion WHERE requirement_id = ? AND deleted = 0 AND engagement_id IS ?
			  ORDER BY position, created_at`
		)
		.all(requirementId, engagementId) as Row[];
	return rows.map((c) => ({
		id: String(c.id),
		text: String(c.text),
		expectedEvidence: parseEvidence(c.expected_evidence),
		engagementId: (c.engagement_id as string | null) ?? null,
		version: Number(c.current_version),
		by: latestAuthorship(app, 'criterion', String(c.id))?.by ?? null
	}));
}

export function addCriterion(
	app: AppDatabase,
	actor: Actor,
	requirementId: string,
	input: { text: string; expectedEvidence?: string[] | string; engagementId?: string | null }
) {
	getRequirement(app, requirementId);
	const position = criteriaOf(app, requirementId, input.engagementId ?? null).length;
	return createEntity(app, actor, criterionDefinition, {
		requirement_id: requirementId,
		engagement_id: input.engagementId ?? null,
		text: input.text,
		expected_evidence: input.expectedEvidence ?? [],
		position
	});
}

export function updateCriterion(
	app: AppDatabase,
	actor: Actor,
	id: string,
	baseVersion: number,
	input: { text?: string; expectedEvidence?: string[] | string }
) {
	const data: Record<string, unknown> = {};
	if (input.text !== undefined) data.text = input.text;
	if (input.expectedEvidence !== undefined) data.expected_evidence = input.expectedEvidence;
	return updateEntity(app, actor, criterionDefinition, id, baseVersion, data);
}

export function removeCriterion(app: AppDatabase, actor: Actor, id: string, baseVersion: number) {
	return deleteEntity(app, actor, criterionDefinition, id, baseVersion, 'Criterion removed');
}

// ---- Translations

/** Other language versions of the same requirement, in both directions of translation_of. */
export function translationsOf(app: AppDatabase, requirementId: string): Requirement[] {
	const me = getRequirement(app, requirementId);
	const rootId = me.translationOf ?? me.id;
	const rows = app.sqlite
		.prepare(`${REQ_SELECT} WHERE r.deleted = 0 AND (r.id = ? OR r.translation_of = ?) AND r.id <> ?`)
		.all(rootId, rootId, me.id) as Row[];
	return rows.map(toRequirement).sort((a, b) => a.language.localeCompare(b.language));
}

/** Mark a requirement as the translation of another (or clear it with null). */
export function setTranslationOf(
	app: AppDatabase,
	actor: Actor,
	requirementId: string,
	baseVersion: number,
	translationOf: string | null
) {
	let target = translationOf;
	if (target) {
		// Always point at the original, so a pair never becomes a chain.
		const other = getRequirement(app, target);
		target = other.translationOf ?? other.id;
	}
	return updateEntity(app, actor, requirementDefinition, requirementId, baseVersion, {
		translation_of: target
	});
}

/** Whether a value says no: false, 0, "0", "false", "no". */
function isFalse(v: unknown): boolean {
	return v === false || v === 0 || ['0', 'false', 'no'].includes(String(v).trim().toLowerCase());
}

/** Mark a requirement as auditable, or as a heading only that is not audited (#243). People only. */
export function setAuditable(
	app: AppDatabase,
	actor: Actor,
	requirementId: string,
	baseVersion: number,
	auditable: boolean
) {
	requireHuman(actor, 'Marking what is audited');
	return updateEntity(
		app,
		actor,
		requirementDefinition,
		requirementId,
		baseVersion,
		{ auditable },
		auditable ? 'Marked as auditable' : 'Marked as a heading only, not audited'
	);
}

/**
 * The requirements of a source that look like headings only (#243): they have sub-requirements and no
 * text of their own, and are still marked auditable.
 */
export function headingCandidates(app: AppDatabase, sourceId: string): Requirement[] {
	const out: Requirement[] = [];
	const walk = (nodes: TreeNode[]) => {
		for (const n of nodes) {
			if (n.auditable && n.children.length && !n.text?.trim() && n.status === 'confirmed') {
				const { children: _c, ...r } = n;
				out.push(r);
			}
			walk(n.children);
		}
	};
	walk(requirementTree(app, sourceId));
	return out;
}

/** Mark several requirements of a source as headings only in one step (#243). People only. */
export function markHeadings(app: AppDatabase, actor: Actor, sourceId: string, ids: string[]): number {
	requireHuman(actor, 'Marking what is audited');
	return app.sqlite.transaction(() => {
		let n = 0;
		for (const id of new Set(ids)) {
			const r = getRequirement(app, id);
			if (r.sourceId !== sourceId) throw new NotFoundError('Requirement not found');
			if (!r.auditable) continue;
			setAuditable(app, actor, id, r.version, false);
			n++;
		}
		return n;
	})();
}

/** Requirement-specific content for the item sheet. */
export function requirementExtra(app: AppDatabase, requirementId: string) {
	const req = getRequirement(app, requirementId);
	return {
		requirement: req,
		parent: req.parentId ? getRequirement(app, req.parentId) : null,
		/** How many requirements it heads (#243). */
		children: (
			app.sqlite
				.prepare('SELECT count(*) AS n FROM requirement WHERE parent_id = ? AND deleted = 0')
				.get(requirementId) as { n: number }
		).n,
		guidance: getGuidance(app, requirementId),
		criteria: criteriaOf(app, requirementId),
		links: linksOf(app, requirementId),
		translations: translationsOf(app, requirementId)
	};
}

requirementDefinition.extra = (app, row) => requirementExtra(app, String(row.id));
requirementDefinition.linkCount = (app, row) => linksOf(app, String(row.id)).length;

// ---- References (#264)

/**
 * How references are compared everywhere a reference is looked up: case, spacing and trailing dots
 * do not matter ("42.1." is "42.1"), a reference that covers several provisions answers to each of
 * them ("3, 4, 5" and "3–5" answer to "4"), and a role suffix ("40 [essential]") is kept apart so a
 * bare "40" can find its role variants.
 */
export function normalizeRef(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.replace(/\s*([(),])\s*/g, '$1')
		.replace(/\.+$/, '');
}

export interface RefParts {
	/** Each provision the reference covers, normalized. */
	parts: string[];
	/** The role suffix without brackets, normalized, or null. */
	role: string | null;
}

export function refParts(ref: string): RefParts {
	const m = ref.trim().match(/^(.*?)\s*\[([^\]]+)\]\s*$/);
	const body = m ? m[1]! : ref;
	const role = m ? normalizeRef(m[2]!) : null;
	const parts: string[] = [];
	for (const piece of body.split(/\s*[,;]\s*/)) {
		const range = piece.match(/^(\d+)\s*[–—-]\s*(\d+)$/);
		if (range) {
			const [a, b] = [Number(range[1]), Number(range[2])];
			if (b >= a && b - a <= 200) for (let n = a; n <= b; n++) parts.push(String(n));
			continue;
		}
		const p = normalizeRef(piece);
		if (p) parts.push(p);
	}
	// "Art. 22(1), (2)": a part that is only a bracket continues the first one.
	const first = parts[0];
	return {
		parts: parts.map((p) => (first && /^\(/.test(p) ? `${first.replace(/\([^)]*\)$/, '')}${p}` : p)),
		role
	};
}

/**
 * The requirements of a pool a written reference names: the same reference, else the ones that cover
 * it (as one of their provisions), keeping the role when one is given. More than one: role variants or
 * overlapping references, for the caller to list.
 */
export function refMatches<T extends { ref_code: string }>(pool: T[], wanted: string): T[] {
	const w = normalizeRef(wanted);
	const exact = pool.filter((r) => normalizeRef(r.ref_code) === w);
	if (exact.length) return exact;
	const { parts, role } = refParts(wanted);
	if (parts.length !== 1) return [];
	const covered = pool.filter((r) => {
		const p = refParts(r.ref_code);
		return p.parts.includes(parts[0]!) && (!role || p.role === role);
	});
	if (covered.length) return covered;
	// "REQ-7.11.1-02" for a stored "REQ-7.11-1-02": a dot and a dash between parts are the same (#271).
	const s = separatorsAlike(w);
	return pool.filter((r) => separatorsAlike(normalizeRef(r.ref_code)) === s);
}

/** A reference with every dot, hyphen, en or em dash between two parts read as one separator (#271). */
export function separatorsAlike(ref: string): string {
	return ref.replace(/\s*[.\-–—]\s*/g, '.');
}

/** Edit distance between two strings (insertions, deletions, substitutions). */
function editDistance(a: string, b: string): number {
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		for (let j = 1; j <= b.length; j++)
			cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
		prev = cur;
	}
	return prev[b.length]!;
}

// ---- Helpers for tools (MCP and in-app AI)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Accepts a requirement id, "<source code>:<reference>", or, as a model often writes it, the bare
 * reference ("A.8.23") or the reference followed by its title ("A.8.23 Web filtering") (#118). A bare
 * reference is looked up among the engagement's selected and internal requirements when an engagement
 * is given, else across the library; it must match exactly one, or the error lists the choices.
 */
export function resolveRequirementRef(
	app: AppDatabase,
	ref: string,
	options: { engagementId?: string | null } = {}
): string {
	const value = String(ref ?? '').trim();
	if (UUID.test(value)) {
		getRequirement(app, value);
		return value;
	}
	const at = value.indexOf(':');
	if (at > 0) {
		const code = value.slice(0, at).trim().toLowerCase();
		const src = app.sqlite.prepare('SELECT id FROM source WHERE code = ? AND deleted = 0').get(code) as
			{ id: string } | undefined;
		const rest = value.slice(at + 1).trim();
		const found = src ? findRequirement(app, src.id, rest) : null;
		if (found) return found.id;
		if (src) {
			const pool = (
				app.sqlite
					.prepare('SELECT id, ref_code FROM requirement WHERE source_id = ? AND deleted = 0')
					.all(src.id) as { id: string; ref_code: string }[]
			).map((r) => ({ ...r, code }));
			const covered = refMatches(pool, rest);
			if (covered.length === 1) return covered[0]!.id;
			if (covered.length > 1)
				throw new NotFoundError(
					`"${value}" matches several requirements: ${covered
						.slice(0, 8)
						.map((r) => `"${code}:${r.ref_code}"`)
						.join(', ')}. Use one of them.`
				);
		}
		// "nis2:Art. 21(2)(b) Incident handling": the reference with its title after it.
		if (src) {
			const hit = bareMatches(
				(
					app.sqlite
						.prepare('SELECT id, ref_code FROM requirement WHERE source_id = ? AND deleted = 0')
						.all(src.id) as { id: string; ref_code: string }[]
				).map((r) => ({ ...r, code })),
				rest
			);
			if (hit.length === 1) return hit[0]!.id;
			// Name what the source does have, so the caller can pick instead of guessing again (#264).
			const refs = (
				app.sqlite
					.prepare('SELECT ref_code FROM requirement WHERE source_id = ? AND deleted = 0')
					.all(src.id) as { ref_code: string }[]
			).map((r) => r.ref_code);
			const near = closestRefs(refs, rest);
			throw new NotFoundError(
				`No requirement "${rest}" in source ${code} (it has ${refs.length}).${near.length ? ` Closest: ${near.map((r) => `"${code}:${r}"`).join(', ')}.` : ''} List them all with list_source_requirements.`
			);
		}
	}
	if (value) {
		const pool = options.engagementId
			? (app.sqlite
					.prepare(
						`SELECT r.id, r.ref_code, s.code FROM engagement_requirement er
						   JOIN requirement r ON r.id = er.requirement_id JOIN source s ON s.id = r.source_id
						  WHERE er.engagement_id = ? AND er.deleted = 0 AND r.deleted = 0
						 UNION
						 SELECT r.id, r.ref_code, s.code FROM requirement r JOIN source s ON s.id = r.source_id
						  WHERE r.deleted = 0 AND s.deleted = 0 AND r.origin = 'internal'
						    AND s.auditee_id = (SELECT auditee_id FROM engagement WHERE id = ?)`
					)
					.all(options.engagementId, options.engagementId) as {
					id: string;
					ref_code: string;
					code: string;
				}[])
			: (app.sqlite
					.prepare(
						`SELECT r.id, r.ref_code, s.code FROM requirement r JOIN source s ON s.id = r.source_id
						  WHERE r.deleted = 0 AND s.deleted = 0 AND s.auditee_id IS NULL`
					)
					.all() as { id: string; ref_code: string; code: string }[]);
		const covered = refMatches(pool, value);
		const hit = covered.length ? covered : bareMatches(pool, value);
		if (hit.length === 1) return hit[0]!.id;
		if (hit.length > 1)
			throw new NotFoundError(
				`"${value}" matches several requirements: ${hit
					.slice(0, 8)
					.map((r) => `"${r.code}:${r.ref_code}"`)
					.join(', ')}. Use one of them.`
			);
	}
	throw new NotFoundError(
		`No requirement "${value}". Use an id, "<source code>:<reference>" or a reference of the engagement's selection.`
	);
}

/** Requirements whose reference is the text, or starts it ("A.8.23 Web filtering"); the longest wins. */
function bareMatches<T extends { ref_code: string }>(pool: T[], text: string): T[] {
	const t = text.trim().toLowerCase();
	const hits = pool.filter((r) => {
		const c = r.ref_code.toLowerCase();
		return t === c || t.startsWith(`${c} `) || t.startsWith(`${c}:`) || t.startsWith(`${c} -`);
	});
	const longest = Math.max(0, ...hits.map((r) => r.ref_code.length));
	return hits.filter((r) => r.ref_code.length === longest);
}

/** The roles a source has, then those of `added` it does not have yet: existing ones stay as they are. */
export function mergeRoles(existing: SourceRole[], added: SourceRole[]): SourceRole[] {
	const keys = new Set(existing.map((r) => r.key));
	return [...existing, ...added.filter((r) => !keys.has(r.key))];
}

// ---- Editing a source's roles by hand (#112)

function sourceForRoles(app: AppDatabase, sourceId: string): Row {
	const row = readRow(app, sourceDefinition, sourceId);
	if (!row || Number(row.deleted) === 1) throw new NotFoundError('Source not found');
	if (row.auditee_id) throw new ValidationError('An internal source has no roles.');
	return row;
}

/** Add a role to a source. Its key is made from the label unless given. */
export function addSourceRole(
	app: AppDatabase,
	actor: Actor,
	sourceId: string,
	baseVersion: number,
	role: { key?: string; label: string; description?: string | null }
): SourceRole[] {
	const row = sourceForRoles(app, sourceId);
	const roles = [
		...parseSourceRoles(row.roles),
		{ key: role.key ?? '', label: role.label, description: role.description ?? null }
	];
	const res = updateEntity(app, actor, sourceDefinition, sourceId, baseVersion, { roles });
	return parseSourceRoles(res.row.roles);
}

/** Change a role's label or description; its key stays, so the requirements keep it. */
export function updateSourceRole(
	app: AppDatabase,
	actor: Actor,
	sourceId: string,
	baseVersion: number,
	key: string,
	change: { label?: string; description?: string | null }
): SourceRole[] {
	const row = sourceForRoles(app, sourceId);
	const roles = parseSourceRoles(row.roles);
	const role = roles.find((r) => r.key === key);
	if (!role) throw new NotFoundError(`No role "${key}".`);
	if (change.label !== undefined) role.label = change.label;
	if (change.description !== undefined) role.description = change.description || null;
	const res = updateEntity(app, actor, sourceDefinition, sourceId, baseVersion, { roles });
	return parseSourceRoles(res.row.roles);
}

/**
 * The proposed source for a library document, made by a person who adds its first role by hand
 * (#112): reviewed and published with the import like one AI made.
 */
export function createImportSource(
	app: AppDatabase,
	actor: Actor,
	input: {
		documentId: string;
		code: string;
		title: string;
		role: { label: string; description?: string | null };
	}
): string {
	const code = input.code.trim().toLowerCase();
	if (!code) throw new ValidationError('Enter the source code for the import first.', { code: 'Required' });
	if (app.sqlite.prepare('SELECT 1 FROM source WHERE code = ?').get(code))
		throw new ValidationError(`A source with code ${code} exists already; choose another code.`, {
			code: 'In use'
		});
	const created = createEntity(app, actor, sourceDefinition, {
		code,
		title: input.title,
		type: 'law',
		language: 'en',
		document_id: input.documentId,
		status: 'proposed',
		roles: [input.role]
	});
	return String(created.row.id);
}

/** Remove a role; refused while requirements use it. */
export function removeSourceRole(
	app: AppDatabase,
	actor: Actor,
	sourceId: string,
	baseVersion: number,
	key: string
): SourceRole[] {
	const row = sourceForRoles(app, sourceId);
	const roles = parseSourceRoles(row.roles);
	if (!roles.some((r) => r.key === key)) throw new NotFoundError(`No role "${key}".`);
	const res = updateEntity(app, actor, sourceDefinition, sourceId, baseVersion, {
		roles: roles.filter((r) => r.key !== key)
	});
	return parseSourceRoles(res.row.roles);
}

/** Create or update external sources matched by code. */
export function upsertSources(
	app: AppDatabase,
	actor: Actor,
	sources: {
		code: string;
		title: string;
		type?: string;
		edition?: string;
		language?: string;
		licence_note?: string;
		/** The library document it is imported from. */
		document_id?: string;
		/** Whom it addresses (#108); replaces the list when given. */
		roles?: { key?: string; label: string; description?: string | null }[] | null;
	}[]
): { id: string; code: string; status: string; result: 'created' | 'updated' | 'unchanged' }[] {
	return app.sqlite.transaction(() =>
		sources.map((s) => {
			const code = String(s.code ?? '')
				.trim()
				.toLowerCase();
			const row = app.sqlite.prepare('SELECT * FROM source WHERE code = ?').get(code) as Row | undefined;
			if (row?.auditee_id)
				throw new ValidationError(`${code} is an internal source; it is changed through its engagement.`);
			const data: Record<string, unknown> = { code, title: s.title };
			for (const key of ['type', 'edition', 'language', 'licence_note', 'document_id', 'roles'] as const)
				if (s[key] !== undefined) data[key] = s[key];
			// AI adds to the roles a source has, keeping each as it is (#112).
			if (s.roles != null && row?.roles && (actor.agent || actor.channel !== 'ui'))
				data.roles = mergeRoles(parseSourceRoles(row.roles), parseSourceRoles(cleanSourceRoles(s.roles)));
			if (!row) {
				const created = createEntity(app, actor, sourceDefinition, {
					type: 'standard',
					language: 'en',
					...data
				});
				return {
					id: String(created.row.id),
					code,
					status: String(created.row.status),
					result: 'created' as const
				};
			}
			const res = write(app, actor, sourceDefinition, {
				op: 'update',
				id: String(row.id),
				baseVersion: Number(row.current_version),
				data: Number(row.deleted) === 1 ? { ...data, deleted: false } : data
			});
			return {
				id: String(row.id),
				code,
				status: String(res.row.status),
				result: res.changed ? ('updated' as const) : ('unchanged' as const)
			};
		})
	)();
}

/**
 * Set a requirement's general criteria. replace: keep criteria with the same text (updating their
 * expected evidence), add new ones, remove the rest. add: only add the new ones.
 */
export function setCriteria(
	app: AppDatabase,
	actor: Actor,
	requirementId: string,
	criteria: { text: string; expected_evidence?: string[] }[],
	mode: 'replace' | 'add' = 'replace'
): { added: number; updated: number; removed: number; unchanged: number } {
	return app.sqlite.transaction(() => {
		const current = criteriaOf(app, requirementId);
		const byText = new Map(current.map((c) => [c.text.trim(), c]));
		const wanted = new Set<string>();
		const result = { added: 0, updated: 0, removed: 0, unchanged: 0 };
		for (const c of criteria) {
			const text = String(c.text ?? '').trim();
			if (!text || wanted.has(text)) continue;
			wanted.add(text);
			const have = byText.get(text);
			if (!have) {
				addCriterion(app, actor, requirementId, { text, expectedEvidence: c.expected_evidence ?? [] });
				result.added++;
			} else if (
				c.expected_evidence &&
				JSON.stringify(cleanEvidence(c.expected_evidence)) !== JSON.stringify(have.expectedEvidence)
			) {
				updateCriterion(app, actor, have.id, have.version, { expectedEvidence: c.expected_evidence });
				result.updated++;
			} else result.unchanged++;
		}
		if (mode === 'replace') {
			for (const c of current) {
				if (!wanted.has(c.text.trim())) {
					removeCriterion(app, actor, c.id, c.version);
					result.removed++;
				}
			}
		}
		return result;
	})();
}

// ---- Side-by-side reading (mapping screen)

export interface RequirementForReading extends Requirement {
	/** Ancestors from the top of the source down to the parent: where the requirement sits. */
	path: { refCode: string; title: string }[];
	guidance: string | null;
}

/**
 * A library requirement with its full text and where it sits in its source, for reading two
 * requirements side by side while mapping. Only shared library sources: an auditee's internal
 * requirements are not readable from the library.
 */
export function requirementForReading(app: AppDatabase, id: string): RequirementForReading {
	assertCanReadRequirement(app, id, { auditeeId: null });
	const r = getRequirement(app, id);
	const path: { refCode: string; title: string }[] = [];
	const seen = new Set([r.id]);
	let parentId = r.parentId;
	while (parentId && !seen.has(parentId)) {
		seen.add(parentId);
		const p = app.sqlite
			.prepare('SELECT ref_code, title, parent_id FROM requirement WHERE id = ?')
			.get(parentId) as { ref_code: string; title: string; parent_id: string | null } | undefined;
		if (!p) break;
		path.unshift({ refCode: p.ref_code, title: p.title });
		parentId = p.parent_id;
	}
	return { ...r, path, guidance: getGuidance(app, id)?.body ?? null };
}
