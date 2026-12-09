import { createHash } from 'node:crypto';
import { artifactPrefix, nextRegisterCode } from './register-codes';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AppDatabase } from '#lib/db/client.ts';
import { xlsxSheets } from './xlsx-text';
import { indexText, removeFromIndex } from '#lib/db/fts.ts';
import { engagementGuard, getEngagement } from './engagements';
import { DuplicateFileError, NotFoundError, ValidationError } from './errors';
import { registerEntity } from './registry';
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
 * Artifacts: documents, photos and transcripts the auditee or the auditor brings in. A file is stored
 * once under its SHA-256 (files/ab/abcdef…) and never changed; only the artifact's metadata is
 * versioned. Text is extracted at upload for PDF, DOCX and plain text, kept apart and full-text indexed.
 */

export const ARTIFACT_KINDS = [
	'policy',
	'procedure',
	'instruction',
	'risk_register',
	'incident_register',
	'nonconformity_register',
	'statement_of_applicability',
	'record',
	'evidence',
	'transcript',
	'photo',
	'generated_report',
	'other'
] as const;
export const KIND_LABELS: Record<string, string> = {
	policy: 'Policy',
	procedure: 'Procedure',
	instruction: 'Instruction',
	risk_register: 'Risk register',
	incident_register: 'Incident register',
	nonconformity_register: 'Non-conformity register',
	statement_of_applicability: 'Statement of applicability',
	record: 'Record',
	evidence: 'Evidence: screenshot, export or similar',
	transcript: 'Transcript',
	photo: 'Photo',
	generated_report: 'Generated report',
	other: 'Other'
};

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/**
 * What AI noted while recognising a document (#115). Suggestions for the auditor, never binding: the
 * external rules (laws, regulations, standards) the document says the auditee follows, and the sites,
 * locations or units it names, for deciding the scopes.
 */
export interface Recognition {
	references: { title: string; source: string | null }[];
	sites: string[];
	/** One line on why the kind was chosen. */
	reason: string | null;
}

/** A recognition from input or storage, cleaned: trimmed, deduplicated, bounded. Null when empty. */
export function cleanRecognition(value: unknown): string | null {
	const r = parseRecognition(value);
	return r && (r.references.length || r.sites.length || r.reason) ? JSON.stringify(r) : null;
}

export function parseRecognition(value: unknown): Recognition | null {
	if (value == null || value === '') return null;
	let v: unknown = value;
	if (typeof v === 'string') {
		try {
			v = JSON.parse(v);
		} catch {
			throw new ValidationError('Recognition is not valid JSON.', { recognition: 'Not JSON' });
		}
	}
	if (typeof v !== 'object' || v === null) return null;
	const o = v as { references?: unknown; sites?: unknown; reason?: unknown };
	const clip = (x: unknown, n: number) =>
		String(x ?? '')
			.trim()
			.slice(0, n);
	const refs = new Map<string, { title: string; source: string | null }>();
	for (const x of Array.isArray(o.references) ? o.references : []) {
		const item = typeof x === 'string' ? { title: x } : ((x ?? {}) as { title?: unknown; source?: unknown });
		const title = clip(item.title, 200);
		if (title && !refs.has(title.toLowerCase()))
			refs.set(title.toLowerCase(), { title, source: clip(item.source, 60) || null });
	}
	const sites = new Map<string, string>();
	for (const x of Array.isArray(o.sites) ? o.sites : []) {
		const site = clip(x, 120);
		if (site && !sites.has(site.toLowerCase())) sites.set(site.toLowerCase(), site);
	}
	return {
		references: [...refs.values()].slice(0, 30),
		sites: [...sites.values()].slice(0, 30),
		reason: clip(o.reason, 300) || null
	};
}

function recognitionLine(r: Recognition | null): string {
	if (!r) return '';
	return [
		r.references.length ? `Refers to: ${r.references.map((x) => x.title).join('; ')}` : '',
		r.sites.length ? `Sites: ${r.sites.join(', ')}` : '',
		r.reason ?? ''
	]
		.filter(Boolean)
		.join(' · ');
}
const str = (v: unknown) => (v == null ? '' : String(v)).trim();
const optional = (v: unknown) => str(v) || null;

export const artifactDefinition: EntityDefinition = registerEntity({
	type: 'artifact',
	table: 'artifact',
	columns: [
		'engagement_id',
		'kind',
		'file_hash',
		'filename',
		'mime_type',
		'size',
		'title',
		'version_label',
		'approval_date',
		'language',
		'origin',
		'state',
		'received_from',
		'received_at',
		'event_id',
		'text_status',
		'supersedes_id',
		'proposed_kind',
		'recognition',
		'description',
		'register_code',
		'report_late'
	],
	detailColumns: [
		'title',
		'filename',
		'kind',
		'version_label',
		'approval_date',
		'state',
		'received_from',
		'language',
		'text_status',
		'file_hash'
	],
	fieldLabels: {
		title: 'Title',
		filename: 'File',
		kind: 'Kind',
		proposed_kind: 'Recognised kind',
		description: 'What the image shows',
		register_code: 'Evidence ID',
		version_label: 'Version',
		approval_date: 'Approved on',
		state: 'State',
		received_from: 'Received from',
		received_at: 'Received on',
		report_late: 'Received after fieldwork, said in the report',
		language: 'Language',
		text_status: 'Text',
		file_hash: 'SHA-256'
	},
	formatValue(column, value) {
		if (column === 'kind') return value ? (KIND_LABELS[String(value)] ?? String(value)) : 'Not set';
		if (column === 'proposed_kind') return value ? (KIND_LABELS[String(value)] ?? String(value)) : '';
		if (column === 'recognition') return value ? recognitionLine(parseRecognition(value)) : '';
		if (column === 'report_late') return Number(value) === 1 ? 'Yes' : 'No';
		if (column === 'received_at')
			return value ? new Date(Number(value)).toISOString().slice(0, 16).replace('T', ' ') : '';
		if (column === 'state') return value === 'mentioned' ? 'Mentioned, not received' : 'Received';
		if (column === 'text_status')
			return (
				(
					{
						extracted: 'Extracted',
						failed: 'Could not be read',
						unsupported: 'Not a text format',
						none: 'No file'
					} as Record<string, string>
				)[String(value)] ?? ''
			);
		if (column === 'deleted') return Number(value) === 1 ? 'Yes' : 'No';
		return value == null ? '' : String(value);
	},
	engagementOf: (app, row) => engagementGuard(app, row.engagement_id),
	// The evidence register ID (#163): DOC-nn or SYS-nn, given once.
	assign: (app, row): Row => {
		if (row.register_code) return {};
		const prefix = artifactPrefix(row);
		return prefix ? { register_code: nextRegisterCode(app, String(row.engagement_id), prefix) } : {};
	},
	// The item sheet shows the image and what it shows (#160).
	extra: (_app, row) => artifactExtra(toArtifact(row), String(row.engagement_id)),
	parse(input, existing) {
		const out: Row = {};
		if (!existing) {
			out.engagement_id = str(input.engagement_id);
			out.origin = str(input.origin || 'upload');
			for (const col of [
				'file_hash',
				'filename',
				'mime_type',
				'received_from',
				'event_id',
				'supersedes_id'
			] as const)
				out[col] = optional(input[col]);
			out.size = input.size == null ? null : Number(input.size);
			out.received_at = input.received_at == null ? null : Number(input.received_at);
			out.text_status = str(input.text_status || 'none');
		}
		// A mentioned document receives its file or text once, when it arrives (#137).
		if (existing?.state === 'mentioned' && 'file_hash' in input) {
			for (const col of ['file_hash', 'filename', 'mime_type'] as const) out[col] = optional(input[col]);
			out.size = input.size == null ? null : Number(input.size);
			out.received_at = input.received_at == null ? null : Number(input.received_at);
			out.text_status = str(input.text_status || 'none');
		}
		// An uploaded file is made the new version of an earlier document afterwards, once (#146).
		if (existing && 'supersedes_id' in input) {
			if (existing.supersedes_id && existing.supersedes_id !== input.supersedes_id)
				throw new ValidationError('This document is already a new version of another one.');
			out.supersedes_id = optional(input.supersedes_id);
		}
		if ('state' in input || !existing) out.state = input.state === 'mentioned' ? 'mentioned' : 'received';
		if ('title' in input) out.title = optional(input.title);
		if ('kind' in input) {
			const k = optional(input.kind);
			if (k && !(ARTIFACT_KINDS as readonly string[]).includes(k))
				throw new ValidationError('Unknown kind.', { kind: 'Unknown' });
			out.kind = k;
			// Setting the kind settles a recognised one (#115).
			if (existing && !('proposed_kind' in input)) out.proposed_kind = null;
		}
		if ('proposed_kind' in input) {
			const k = optional(input.proposed_kind);
			if (k && !(ARTIFACT_KINDS as readonly string[]).includes(k))
				throw new ValidationError('Unknown kind.', { proposed_kind: 'Unknown' });
			out.proposed_kind = k;
		}
		if ('recognition' in input) out.recognition = cleanRecognition(input.recognition);
		if ('description' in input && existing) {
			out.description = optional(input.description);
			// A described image has text to read (#119).
			out.text_status = out.description ? 'extracted' : 'unsupported';
		}
		if ('version_label' in input) out.version_label = optional(input.version_label);
		if ('approval_date' in input) {
			const d = optional(input.approval_date);
			if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d))
				throw new ValidationError('Use a date such as 2026-03-01.', { approval_date: 'Not a date' });
			out.approval_date = d;
		}
		if ('language' in input) out.language = optional(input.language);
		if ('received_from' in input && existing) out.received_from = optional(input.received_from);
		// When the auditee sent it, as the auditor records it (#206), which may be before it was added here.
		if ('received_at' in input && existing && !('file_hash' in input)) {
			const at = input.received_at == null || input.received_at === '' ? null : Number(input.received_at);
			if (at != null && (!Number.isFinite(at) || at > Date.now() + 24 * 3600_000))
				throw new ValidationError('Give the date it was received, not one in the future.', {
					received_at: 'Not a past date'
				});
			out.received_at = at;
		}
		if ('report_late' in input)
			out.report_late = input.report_late === true || Number(input.report_late) === 1 ? 1 : 0;
		else if (!existing) out.report_late = 0;
		return out;
	},
	search: (row) => ({
		title: (row.title as string | null) ?? null,
		filename: (row.filename as string | null) ?? null
	}),
	// An image's description is its text (#119): kept in step on every write, revert included.
	afterWrite(app, _actor, row, existing) {
		if ((row.description ?? null) === (existing?.description ?? null)) return;
		if (row.description)
			saveText(
				app,
				String(row.id),
				{ status: 'extracted', text: String(row.description), pageStarts: [0] },
				new Date()
			);
		else {
			app.sqlite.prepare('DELETE FROM artifact_text WHERE artifact_id = ?').run(String(row.id));
			removeFromIndex(app.sqlite, 'artifact', String(row.id));
		}
	},
	label: (row) => String(row.title || row.filename || 'Untitled document'),
	refLine: (row) =>
		[
			row.kind ? KIND_LABELS[String(row.kind)] : null,
			row.filename,
			row.state === 'mentioned' ? 'mentioned' : null
		]
			.filter(Boolean)
			.join(' · ') || 'Document'
});

// ---- Files

export function sha256(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

export function filePath(filesDir: string, hash: string): string {
	if (!/^[0-9a-f]{64}$/.test(hash)) throw new ValidationError('Bad file reference.');
	return path.join(filesDir, hash.slice(0, 2), hash);
}

/** Store bytes under their hash. Writing the same content twice is a no-op; files are never changed. */
export function storeFile(filesDir: string, bytes: Uint8Array): string {
	const hash = sha256(bytes);
	const target = filePath(filesDir, hash);
	if (!existsSync(target)) {
		mkdirSync(path.dirname(target), { recursive: true });
		const tmp = `${target}.${process.pid}.tmp`;
		writeFileSync(tmp, bytes, { mode: 0o440 });
		renameSync(tmp, target);
	}
	return hash;
}

export function readFile(filesDir: string, hash: string): Buffer {
	return readFileSync(filePath(filesDir, hash));
}

// ---- Text extraction

export interface Extracted {
	status: 'extracted' | 'failed' | 'unsupported';
	text: string;
	/** Start offset of each page in `text` (one entry for unpaged formats). */
	pageStarts: number[];
}

const TEXT_TYPES = /\.(txt|md|markdown|csv|tsv|json|ya?ml|vtt|srt|log)$/i;

/** Read the text of a PDF, DOCX, XLSX or plain-text file. Never throws: a file that cannot be read gets status failed. */
export async function extractText(bytes: Uint8Array, filename: string, mimeType = ''): Promise<Extracted> {
	const name = filename.toLowerCase();
	try {
		if (name.endsWith('.pdf') || mimeType === 'application/pdf') {
			const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
			const doc = await getDocumentProxy(new Uint8Array(bytes));
			const { text } = await pdfText(doc, { mergePages: false });
			const pages = (text as string[]).map((p) => p.trim());
			return joinPages(pages);
		}
		if (
			name.endsWith('.docx') ||
			mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
		) {
			const mammoth = (await import('mammoth')).default;
			const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
			return { status: 'extracted', text: normalise(value), pageStarts: [0] };
		}
		if (
			name.endsWith('.xlsx') ||
			name.endsWith('.xlsm') ||
			mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
		) {
			// Each sheet is a page, so a locator names the sheet's position ("p. 2" is the second sheet).
			return joinPages((await xlsxSheets(bytes)).map((sh) => sh.text));
		}
		if (TEXT_TYPES.test(name) || mimeType.startsWith('text/')) {
			return {
				status: 'extracted',
				text: normalise(new TextDecoder('utf-8').decode(bytes)),
				pageStarts: [0]
			};
		}
		return { status: 'unsupported', text: '', pageStarts: [] };
	} catch {
		return { status: 'failed', text: '', pageStarts: [] };
	}
}

function normalise(s: string): string {
	return s
		.replace(/\r\n?/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function joinPages(pages: string[]): Extracted {
	const pageStarts: number[] = [];
	let text = '';
	for (const p of pages) {
		if (text) text += '\n\n';
		pageStarts.push(text.length);
		text += normalise(p);
	}
	return { status: text.trim() ? 'extracted' : 'failed', text, pageStarts };
}

function saveText(app: AppDatabase, artifactId: string, ex: Extracted, now: Date) {
	app.sqlite
		.prepare(
			`INSERT INTO artifact_text (artifact_id, text, page_starts, extracted_at) VALUES (?, ?, ?, ?)
			 ON CONFLICT(artifact_id) DO UPDATE SET text = excluded.text, page_starts = excluded.page_starts, extracted_at = excluded.extracted_at`
		)
		.run(artifactId, ex.text, JSON.stringify(ex.pageStarts), now.getTime());
	indexText(app.sqlite, 'artifact', artifactId, 'text', ex.text);
}

// ---- Read models

export interface Artifact {
	id: string;
	title: string | null;
	displayName: string;
	filename: string | null;
	kind: string | null;
	fileHash: string | null;
	mimeType: string | null;
	size: number | null;
	versionLabel: string | null;
	approvalDate: string | null;
	language: string | null;
	origin: string;
	state: 'received' | 'mentioned';
	receivedFrom: string | null;
	receivedAt: Date | null;
	eventId: string | null;
	textStatus: string;
	textLength: number;
	/** The earlier version this document replaces. */
	supersedesId: string | null;
	/** The newer version that replaces this document, if one was uploaded. */
	replacedBy: { id: string; displayName: string } | null;
	/** A kind AI recognised that nobody has confirmed yet (#115). */
	proposedKind: string | null;
	/** What AI noted in the document (#115): external rules it refers to, sites it names. */
	recognition: Recognition | null;
	/** What an image shows, with a header naming who described it (#119). */
	description: string | null;
	/** DOC-nn or SYS-nn (#163): how reports cite it. */
	registerCode: string | null;
	/** The report says it was received after fieldwork, with its received date (#206). */
	reportLate: boolean;
	version: number;
	createdAt: Date;
}

function toArtifact(r: Row): Artifact {
	return {
		id: String(r.id),
		title: (r.title as string | null) ?? null,
		displayName: String(r.title || r.filename || 'Untitled document'),
		filename: (r.filename as string | null) ?? null,
		kind: (r.kind as string | null) ?? null,
		fileHash: (r.file_hash as string | null) ?? null,
		mimeType: (r.mime_type as string | null) ?? null,
		size: r.size == null ? null : Number(r.size),
		versionLabel: (r.version_label as string | null) ?? null,
		approvalDate: (r.approval_date as string | null) ?? null,
		language: (r.language as string | null) ?? null,
		origin: String(r.origin),
		state: r.state as Artifact['state'],
		receivedFrom: (r.received_from as string | null) ?? null,
		receivedAt: r.received_at ? new Date(Number(r.received_at)) : null,
		eventId: (r.event_id as string | null) ?? null,
		textStatus: String(r.text_status),
		textLength: Number(r.text_length ?? 0),
		supersedesId: (r.supersedes_id as string | null) ?? null,
		replacedBy: r.replaced_by_id
			? { id: String(r.replaced_by_id), displayName: String(r.replaced_by_name || 'Untitled document') }
			: null,
		proposedKind: (r.proposed_kind as string | null) ?? null,
		recognition: parseRecognition(r.recognition),
		description: (r.description as string | null) ?? null,
		registerCode: (r.register_code as string | null) ?? null,
		reportLate: Number(r.report_late ?? 0) === 1,
		version: Number(r.current_version),
		createdAt: new Date(Number(r.created_at))
	};
}

const ART_SELECT = `SELECT a.*, length(t.text) AS text_length, n.id AS replaced_by_id,
	       coalesce(n.title, n.filename) AS replaced_by_name
	  FROM artifact a LEFT JOIN artifact_text t ON t.artifact_id = a.id
	  LEFT JOIN artifact n ON n.id = (SELECT x.id FROM artifact x WHERE x.supersedes_id = a.id AND x.deleted = 0
	                                     AND x.engagement_id = a.engagement_id
	                                   ORDER BY x.created_at DESC LIMIT 1)`;

export function listArtifacts(
	app: AppDatabase,
	engagementId: string,
	options: { eventId?: string } = {}
): Artifact[] {
	const rows = app.sqlite
		.prepare(
			`${ART_SELECT} WHERE a.engagement_id = ? AND a.deleted = 0 ${options.eventId ? 'AND a.event_id = ?' : ''} ORDER BY a.created_at`
		)
		.all(...[engagementId, ...(options.eventId ? [options.eventId] : [])]) as Row[];
	return rows.map(toArtifact);
}

export function getArtifact(app: AppDatabase, id: string): Artifact {
	const row = app.sqlite.prepare(`${ART_SELECT} WHERE a.id = ? AND a.deleted = 0`).get(id) as Row | undefined;
	if (!row) throw new NotFoundError('Document not found');
	return toArtifact(row);
}

/** A document of one engagement; another engagement's document is "not found". */
export function getEngagementArtifact(app: AppDatabase, engagementId: string, id: string): Artifact {
	const row = app.sqlite
		.prepare('SELECT engagement_id FROM artifact WHERE id = ? AND deleted = 0')
		.get(id) as { engagement_id: string } | undefined;
	if (!row || row.engagement_id !== engagementId) throw new NotFoundError('Document not found');
	return getArtifact(app, id);
}

export interface TextPage {
	artifactId: string;
	title: string;
	offset: number;
	nextOffset: number | null;
	totalLength: number;
	/** Where the slice sits in the document, for example "p. 3" or "p. 3-4". */
	locator: string;
	text: string;
}

/** A slice of an artifact's text with a locator, for reading long documents in steps. */
export function getArtifactText(app: AppDatabase, id: string, offset = 0, maxChars = 8000): TextPage {
	const a = getArtifact(app, id);
	const row = app.sqlite
		.prepare('SELECT text, page_starts FROM artifact_text WHERE artifact_id = ?')
		.get(id) as { text: string; page_starts: string } | undefined;
	if (!row) {
		const why =
			a.state === 'mentioned' ? 'it was mentioned but not received yet' : `its text is ${a.textStatus}`;
		// An image has no text until it is described (#119): say how.
		const image = /^image\/(png|jpeg|webp|gif)$/i.test(a.mimeType ?? '')
			? ' It is an image: look at it with get_artifact_image and record what it shows with describe_image.'
			: '';
		throw new ValidationError(`No text for "${a.displayName}": ${why}.${image}`);
	}
	return {
		artifactId: id,
		title: a.displayName,
		...pageOf(row.text, JSON.parse(row.page_starts) as number[], offset, maxChars)
	};
}

/** A slice of extracted text, cut at a line break where possible, with a page or character locator. */
export function pageOf(
	text: string,
	starts: number[],
	offset = 0,
	maxChars = 8000
): { offset: number; nextOffset: number | null; totalLength: number; locator: string; text: string } {
	const total = text.length;
	const start = Math.max(0, Math.min(offset, total));
	let end = Math.min(total, start + Math.max(500, Math.min(maxChars, 20000)));
	if (end < total) {
		const nl = text.lastIndexOf('\n', end);
		if (nl > start + 200) end = nl;
	}
	const pageAt = (pos: number) => {
		let p = 1;
		for (let i = 0; i < starts.length; i++) if (starts[i]! <= pos) p = i + 1;
		return p;
	};
	const first = pageAt(start);
	const last = pageAt(Math.max(start, end - 1));
	const locator =
		starts.length > 1
			? first === last
				? `p. ${first}`
				: `p. ${first}-${last}`
			: `characters ${start}-${end}`;
	return {
		offset: start,
		nextOffset: end < total ? end : null,
		totalLength: total,
		locator,
		text: text.slice(start, end)
	};
}

// ---- Likely earlier versions (#146)

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;
const SHOWABLE_IMAGE_TYPE = /^image\/(png|jpeg|gif|webp|bmp|avif)$/i;
const SHOWABLE_IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

/** A stored image file that a browser can show as it is (#149); HEIC and TIFF are images, but not this. */
/** What the item sheet shows of a document besides its fields (#160). */
export interface ArtifactExtra {
	kind: 'artifact';
	/** Where its file is served, when a browser can show it as an image. */
	imageUrl: string | null;
	/** What the image shows, as described by AI or a person; null when not described. */
	description: string | null;
}

export function artifactExtra(a: Artifact, engagementId: string): ArtifactExtra {
	return {
		kind: 'artifact',
		imageUrl: isShowableImage(a) ? `/e/${engagementId}/documents/${a.id}/file` : null,
		description: a.description ? a.description.replace(/^\[Image described by [^\]]*\]\s*/, '') : null
	};
}

export function isShowableImage(a: Artifact): boolean {
	if (!a.fileHash) return false;
	const type = (a.mimeType ?? '').split(';')[0]!.trim();
	return type ? SHOWABLE_IMAGE_TYPE.test(type) : SHOWABLE_IMAGE_FILE.test(a.filename ?? '');
}

/**
 * A document name with what changes between versions removed: extension, dates, years, version and
 * revision numbers, "(1)", and words such as final, draft or copy. Two files whose names reduce to
 * the same stem are probably versions of one document. Empty when too little is left to compare.
 */
export function versionStem(name: string | null): string {
	if (!name) return '';
	const stem = name
		.toLowerCase()
		.replace(/\.[a-z0-9]{1,5}$/, '')
		.replace(/\(\d+\)/g, ' ')
		.replace(/[_\-.,\s]+/g, ' ')
		.replace(/\b(19|20)\d{2} ?\d{2} ?\d{2}\b/g, ' ')
		.replace(/\b\d{1,2} \d{1,2} (19|20)\d{2}\b/g, ' ')
		.replace(/\b(v|ver|version|versija|rev|revision|red|redakcija|ed|edition) ?\d+( \d+)*\b/g, ' ')
		.replace(/\b(19|20)\d{2}\b/g, ' ')
		.replace(
			/\b(final|draft|copy|kopija|updated|update|latest|new|signed|clean|projekts|galīgā|jaunā)\b/g,
			' '
		)
		.replace(/[^\p{L}\p{N}]+/gu, '');
	return stem.length >= 4 ? stem : '';
}

function isImage(a: Artifact): boolean {
	return (a.mimeType ?? '').startsWith('image/') || IMAGE_FILE.test(a.filename ?? '');
}

/**
 * For each received document of the engagement that replaces nothing, the earlier document it is
 * probably a new version of: a received document of this engagement, or one whose internal
 * requirements are carried over (#76), that is not replaced yet, has different content, and whose
 * file name or title has the same version stem. The newest such document; images are never matched
 * (screenshots share names but are not versions of one another). A suggestion only: nothing is linked.
 */
export function likelyEarlierVersions(app: AppDatabase, engagementId: string): Map<string, Artifact> {
	const own = listArtifacts(app, engagementId);
	const carried = (
		app.sqlite
			.prepare(
				`SELECT DISTINCT a.id FROM artifact a
				   JOIN source s ON s.artifact_id = a.id AND s.deleted = 0 AND s.type = 'internal'
				   JOIN engagement here ON here.id = ?
				  WHERE a.deleted = 0 AND a.engagement_id <> here.id
				    AND here.carry_over_internal = 1 AND s.auditee_id = here.auditee_id`
			)
			.all(engagementId) as { id: string }[]
	).map((r) => getArtifact(app, r.id));
	const usable = (a: Artifact) =>
		a.state === 'received' && !!a.fileHash && a.kind !== 'generated_report' && !isImage(a);
	const stems = (a: Artifact) => new Set([versionStem(a.filename), versionStem(a.title)].filter(Boolean));
	// Upload order: documents carried over from an earlier engagement come before every own one.
	const candidates = [...carried.map((c) => ({ c, order: -1 })), ...own.map((c, order) => ({ c, order }))]
		.filter(({ c }) => usable(c) && !c.replacedBy)
		.map((x) => ({ ...x, stems: stems(x.c) }));
	const out = new Map<string, Artifact>();
	own.forEach((a, order) => {
		if (!usable(a) || a.supersedesId || a.replacedBy) return;
		const mine = stems(a);
		if (!mine.size) return;
		const match = candidates
			.filter((x) => x.order < order && x.c.fileHash !== a.fileHash && [...x.stems].some((s) => mine.has(s)))
			.sort((x, y) => y.order - x.order)[0];
		if (match) out.set(a.id, match.c);
	});
	return out;
}

// ---- Commands

export interface UploadFile {
	name: string;
	type: string;
	bytes: Uint8Array;
}

export interface UploadResult {
	filename: string;
	artifact: Artifact | null;
	duplicateOf: Artifact | null;
	/** An earlier document this file looks like a new version of (#146); the auditor decides. */
	likelyVersionOf?: Artifact | null;
	error: string | null;
}

/**
 * Take in one or many files with nothing else required. Each file is stored once by its hash; a file
 * already in this engagement is reported as a duplicate instead of added again.
 */
export async function uploadArtifacts(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	files: UploadFile[],
	extra: {
		eventId?: string | null;
		kind?: string | null;
		origin?: 'upload' | 'mcp';
		supersedesId?: string | null;
		language?: string | null;
	} = {}
): Promise<UploadResult[]> {
	getEngagement(app, engagementId);
	const results: UploadResult[] = [];
	for (const f of files) {
		if (!f.bytes.length) {
			results.push({ filename: f.name, artifact: null, duplicateOf: null, error: 'The file is empty.' });
			continue;
		}
		if (f.bytes.length > MAX_FILE_BYTES) {
			results.push({
				filename: f.name,
				artifact: null,
				duplicateOf: null,
				error: 'The file is larger than 50 MB.'
			});
			continue;
		}
		const hash = sha256(f.bytes);
		const dup = app.sqlite
			.prepare('SELECT id FROM artifact WHERE engagement_id = ? AND file_hash = ? AND deleted = 0')
			.get(engagementId, hash) as { id: string } | undefined;
		if (dup) {
			results.push({ filename: f.name, artifact: null, duplicateOf: getArtifact(app, dup.id), error: null });
			continue;
		}
		storeFile(filesDir, f.bytes);
		const ex = await extractText(f.bytes, f.name, f.type);
		const now = new Date();
		const row = app.sqlite.transaction(() => {
			const created = createEntity(app, actor, artifactDefinition, {
				engagement_id: engagementId,
				origin: extra.origin ?? 'upload',
				state: 'received',
				file_hash: hash,
				filename: f.name,
				mime_type: f.type || null,
				size: f.bytes.length,
				received_at: now.getTime(),
				event_id: extra.eventId ?? null,
				kind: extra.kind ?? null,
				text_status: ex.status,
				supersedes_id: extra.supersedesId ?? null,
				...(extra.language ? { language: extra.language } : {})
			}).row;
			if (ex.status === 'extracted') saveText(app, String(created.id), ex, now);
			return created;
		})();
		results.push({
			filename: f.name,
			artifact: getArtifact(app, String(row.id)),
			duplicateOf: null,
			error: null
		});
	}
	if (!extra.supersedesId && results.some((r) => r.artifact)) {
		const earlier = likelyEarlierVersions(app, engagementId);
		for (const r of results) if (r.artifact) r.likelyVersionOf = earlier.get(r.artifact.id) ?? null;
	}
	return results;
}

/**
 * The document a new version will replace: a received document with a file, not replaced already.
 * It is a document of this engagement, or one of an earlier engagement of the same auditee whose
 * internal requirements are carried over here (#76). The new file must differ from every document in
 * the engagement.
 */
export function assertReplaceable(
	app: AppDatabase,
	engagementId: string,
	oldId: string,
	newHash?: string
): Artifact {
	const old =
		carriedOverArtifact(app, engagementId, oldId) ?? getEngagementArtifact(app, engagementId, oldId);
	if (old.state !== 'received' || !old.fileHash)
		throw new ValidationError('Only a received document with a file can get a new version.');
	const newer = app.sqlite
		.prepare(
			`SELECT id FROM artifact WHERE supersedes_id = ? AND deleted = 0
			  ORDER BY engagement_id = ? DESC, created_at DESC LIMIT 1`
		)
		.get(old.id, engagementId) as { id: string } | undefined;
	if (newer)
		throw new ValidationError(
			`${old.displayName} was already replaced by ${getArtifact(app, newer.id).displayName}; upload the new version there.`
		);
	if (newHash) {
		if (newHash === old.fileHash)
			throw new ValidationError(`This is the same file as ${old.displayName}; nothing changed.`);
		const dup = app.sqlite
			.prepare('SELECT id FROM artifact WHERE engagement_id = ? AND file_hash = ? AND deleted = 0')
			.get(engagementId, newHash) as { id: string } | undefined;
		if (dup)
			throw new ValidationError(
				`This file is already in the engagement as ${getArtifact(app, dup.id).displayName}.`
			);
	}
	return old;
}

/**
 * A document of another engagement of the same auditee, when this engagement carries over the internal
 * requirements taken from it; otherwise null.
 */
export function carriedOverArtifact(
	app: AppDatabase,
	engagementId: string,
	artifactId: string
): Artifact | null {
	const row = app.sqlite
		.prepare(
			`SELECT a.id FROM artifact a
			   JOIN source s ON s.artifact_id = a.id AND s.deleted = 0 AND s.type = 'internal'
			   JOIN engagement here ON here.id = ?
			  WHERE a.id = ? AND a.deleted = 0 AND a.engagement_id <> here.id
			    AND here.carry_over_internal = 1 AND s.auditee_id = here.auditee_id
			  LIMIT 1`
		)
		.get(engagementId, artifactId) as { id: string } | undefined;
	return row ? getArtifact(app, row.id) : null;
}

/** Content already in the engagement (same SHA-256) is refused with where it is (#146). */
function refuseDuplicate(app: AppDatabase, engagementId: string, hash: string, hint = ''): void {
	const dup = app.sqlite
		.prepare('SELECT id FROM artifact WHERE engagement_id = ? AND file_hash = ? AND deleted = 0')
		.get(engagementId, hash) as { id: string } | undefined;
	if (dup)
		throw new DuplicateFileError(
			`This content is already in the engagement as ${getArtifact(app, dup.id).displayName}${hint}.`,
			dup.id
		);
}

/** A document named in an interview but not received yet: no file, state mentioned. */
export function addMentionedDocument(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	title: string,
	extra: { kind?: string | null; eventId?: string | null } = {}
): Artifact {
	getEngagement(app, engagementId);
	if (!str(title)) throw new ValidationError('Name the document.', { title: 'Required' });
	const row = createEntity(app, actor, artifactDefinition, {
		engagement_id: engagementId,
		origin: 'mention',
		state: 'mentioned',
		title,
		kind: extra.kind ?? null,
		event_id: extra.eventId ?? null,
		text_status: 'none'
	}).row;
	return getArtifact(app, String(row.id));
}

export function mentionedOf(app: AppDatabase, engagementId: string, id: string): Artifact {
	const a = getEngagementArtifact(app, engagementId, id);
	if (a.state !== 'mentioned') throw new ValidationError(`${a.displayName} was already received.`);
	return a;
}

/**
 * The file of a document that was mentioned and has now arrived (#137): the same document becomes
 * received with it, keeping its id, title, event and the notes that mention it. Same checks as an
 * upload; a file already in the engagement is refused with where it is.
 */
export async function receiveMentionedFile(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	id: string,
	file: UploadFile
): Promise<Artifact> {
	const a = mentionedOf(app, engagementId, id);
	if (!file.bytes.length) throw new ValidationError('The file is empty.');
	if (file.bytes.length > MAX_FILE_BYTES) throw new ValidationError('The file is larger than 50 MB.');
	const hash = sha256(file.bytes);
	const dup = app.sqlite
		.prepare('SELECT id FROM artifact WHERE engagement_id = ? AND file_hash = ? AND deleted = 0')
		.get(engagementId, hash) as { id: string } | undefined;
	if (dup)
		throw new DuplicateFileError(
			`This file is already in the engagement as ${getArtifact(app, dup.id).displayName}; use that document instead.`,
			dup.id
		);
	storeFile(filesDir, file.bytes);
	const ex = await extractText(file.bytes, file.name, file.type);
	const now = new Date();
	return app.sqlite.transaction(() => {
		updateEntity(
			app,
			actor,
			artifactDefinition,
			a.id,
			a.version,
			{
				state: 'received',
				file_hash: hash,
				filename: file.name,
				mime_type: file.type || null,
				size: file.bytes.length,
				received_at: now.getTime(),
				text_status: ex.status
			},
			`Received: file ${file.name}`
		);
		if (ex.status === 'extracted') saveText(app, a.id, ex, now);
		return getArtifact(app, a.id);
	})();
}

/**
 * A mentioned document that arrived as text, for example an answer by email (#137): the text becomes
 * its content, searchable, readable by AI and quotable.
 */
export function receiveMentionedText(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	id: string,
	input: { text: string; receivedFrom?: string | null }
): Artifact {
	const a = mentionedOf(app, engagementId, id);
	const text = String(input.text ?? '');
	if (!text.trim()) throw new ValidationError('Write or paste the text.', { text: 'Required' });
	const bytes = new TextEncoder().encode(text);
	refuseDuplicate(app, engagementId, sha256(bytes), '; use that document instead');
	const hash = storeFile(filesDir, bytes);
	const now = new Date();
	return app.sqlite.transaction(() => {
		updateEntity(
			app,
			actor,
			artifactDefinition,
			a.id,
			a.version,
			{
				state: 'received',
				file_hash: hash,
				filename: `${a.displayName.slice(0, 60).replace(/[^\p{L}\p{N}._ -]/gu, '')}.txt`,
				mime_type: 'text/plain',
				size: bytes.length,
				received_at: now.getTime(),
				text_status: 'extracted',
				...(input.receivedFrom ? { received_from: input.receivedFrom } : {})
			},
			'Received as text'
		);
		saveText(app, a.id, { status: 'extracted', text: normalise(text), pageStarts: [0] }, now);
		return getArtifact(app, a.id);
	})();
}

/** Store text (a transcript, or text fetched elsewhere) as an artifact. Used by register_artifact. */
export function registerTextArtifact(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	input: {
		title: string;
		text: string;
		kind?: string | null;
		language?: string | null;
		receivedFrom?: string | null;
		eventId?: string | null;
		filename?: string | null;
		/** The document this text is a new version of. */
		supersedesId?: string | null;
	}
): Artifact {
	getEngagement(app, engagementId);
	const text = String(input.text ?? '');
	if (!text.trim()) throw new ValidationError('The artifact has no text.');
	if (!str(input.title)) throw new ValidationError('Give the artifact a title.', { title: 'Required' });
	const bytes = new TextEncoder().encode(text);
	const old = input.supersedesId
		? assertReplaceable(app, engagementId, input.supersedesId, sha256(bytes))
		: null;
	if (!old) refuseDuplicate(app, engagementId, sha256(bytes));
	const hash = storeFile(filesDir, bytes);
	const now = new Date();
	return app.sqlite.transaction(() => {
		const row = createEntity(app, actor, artifactDefinition, {
			engagement_id: engagementId,
			origin: actor.channel === 'ui' ? 'upload' : 'mcp',
			state: 'received',
			file_hash: hash,
			filename:
				input.filename ||
				`${str(input.title)
					.slice(0, 60)
					.replace(/[^\p{L}\p{N}._ -]/gu, '')}.txt`,
			mime_type: 'text/plain',
			size: bytes.length,
			received_at: now.getTime(),
			received_from: input.receivedFrom ?? null,
			event_id: input.eventId ?? null,
			kind: input.kind ?? old?.kind ?? null,
			text_status: 'extracted',
			supersedes_id: old?.id ?? null
		}).row;
		updateEntity(app, actor, artifactDefinition, String(row.id), 1, {
			title: input.title,
			language: input.language ?? old?.language ?? null
		});
		saveText(app, String(row.id), { status: 'extracted', text: normalise(text), pageStarts: [0] }, now);
		return getArtifact(app, String(row.id));
	})();
}

/** A report the app generated (audit plan, post-event report, findings report), kept as an artifact. */
export function registerGeneratedArtifact(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	input: {
		title: string;
		filename: string;
		mimeType: string;
		bytes: Uint8Array;
		text: string;
		language?: string | null;
	}
): Artifact {
	getEngagement(app, engagementId);
	const hash = storeFile(filesDir, input.bytes);
	const now = new Date();
	return app.sqlite.transaction(() => {
		const row = createEntity(app, actor, artifactDefinition, {
			engagement_id: engagementId,
			origin: 'generated',
			state: 'received',
			file_hash: hash,
			filename: input.filename,
			mime_type: input.mimeType,
			size: input.bytes.length,
			received_at: now.getTime(),
			kind: 'generated_report',
			text_status: 'extracted'
		}).row;
		updateEntity(app, actor, artifactDefinition, String(row.id), 1, {
			title: input.title,
			language: input.language ?? null
		});
		saveText(app, String(row.id), { status: 'extracted', text: input.text, pageStarts: [0] }, now);
		return getArtifact(app, String(row.id));
	})();
}

/**
 * When a document was received, as the auditor records it (#206), and whether the report says it came
 * after fieldwork. People only.
 */
export function setReceipt(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	id: string,
	input: { receivedAt?: number | null; reportLate?: boolean }
): Artifact {
	const a = getEngagementArtifact(app, engagementId, id);
	const data: Record<string, unknown> = {};
	if (input.receivedAt !== undefined && (input.receivedAt ?? null) !== (a.receivedAt?.getTime() ?? null))
		data.received_at = input.receivedAt;
	if (input.reportLate !== undefined && input.reportLate !== a.reportLate)
		data.report_late = input.reportLate;
	if (!Object.keys(data).length) return a;
	updateEntity(app, actor, artifactDefinition, id, a.version, data, 'Received date recorded');
	return getArtifact(app, id);
}

export function updateArtifact(
	app: AppDatabase,
	actor: Actor,
	id: string,
	baseVersion: number,
	input: Partial<{
		title: string | null;
		kind: string | null;
		version_label: string | null;
		approval_date: string | null;
		language: string | null;
	}>
): Artifact {
	updateEntity(app, actor, artifactDefinition, id, baseVersion, input);
	return getArtifact(app, id);
}

/** Remove the document from the engagement's lists. The file itself stays: deleting files is not offered. */
export function removeArtifact(app: AppDatabase, actor: Actor, id: string): void {
	const row = readRow(app, artifactDefinition, id);
	if (!row || Number(row.deleted) === 1) throw new NotFoundError('Document not found');
	deleteEntity(
		app,
		actor,
		artifactDefinition,
		id,
		Number(row.current_version),
		'Removed from the engagement'
	);
	removeFromIndex(app.sqlite, 'artifact', id);
}
