import type { AppDatabase } from '#lib/db/client.ts';
import { getEngagement } from './engagements';
import { OWN_OR_CARRIED } from './internal';

/**
 * Library, Relationships (#266): every requirement and every link between requirements, read in one go
 * for the graph views. Library sources (laws, standards) always; internal requirements only for one
 * engagement (its own and carried-over ones), so two auditees are never shown together (rule 5).
 * Read-only.
 */

export interface GraphSource {
	id: string;
	code: string;
	type: 'law' | 'standard' | 'internal';
	title: string;
	status: 'proposed' | 'active';
}

export interface GraphRequirement {
	id: string;
	sourceId: string;
	ref: string;
	title: string;
	parentId: string | null;
	position: number;
	/** A heading that structures the source but is not audited itself (#243). */
	auditable: boolean;
	status: 'proposed' | 'confirmed';
}

export interface GraphLink {
	id: string;
	fromId: string;
	toId: string;
	type: 'details' | 'explains' | 'implements' | 'equivalent' | 'conflicts';
	coverage: 'full' | 'partial' | null;
	status: 'proposed' | 'confirmed';
}

export interface LibraryGraph {
	sources: GraphSource[];
	requirements: GraphRequirement[];
	links: GraphLink[];
	/** The engagement whose internal requirements are included, if any. */
	engagement: { id: string; name: string } | null;
}

type Row = Record<string, unknown>;

const toRequirement = (r: Row): GraphRequirement => ({
	id: String(r.id),
	sourceId: String(r.source_id),
	ref: String(r.ref_code),
	title: String(r.title),
	parentId: (r.parent_id as string | null) ?? null,
	position: Number(r.position ?? 0),
	auditable: Number(r.auditable ?? 1) === 1,
	status: r.status === 'proposed' ? 'proposed' : 'confirmed'
});

export function libraryGraph(app: AppDatabase, options: { engagementId?: string | null } = {}): LibraryGraph {
	const sources = (
		app.sqlite
			.prepare(
				`SELECT id, code, type, title, status FROM source
				  WHERE deleted = 0 AND auditee_id IS NULL ORDER BY title COLLATE NOCASE`
			)
			.all() as Row[]
	).map((s): GraphSource => ({
		id: String(s.id),
		code: String(s.code),
		type: s.type === 'law' || s.type === 'standard' ? s.type : 'internal',
		title: String(s.title),
		status: s.status === 'proposed' ? 'proposed' : 'active'
	}));
	const requirements = (
		app.sqlite
			.prepare(
				`SELECT r.id, r.source_id, r.ref_code, r.title, r.parent_id, r.position, r.auditable, r.status
				   FROM requirement r JOIN source s ON s.id = r.source_id
				  WHERE r.deleted = 0 AND s.deleted = 0 AND s.auditee_id IS NULL`
			)
			.all() as Row[]
	).map(toRequirement);

	let engagement: LibraryGraph['engagement'] = null;
	if (options.engagementId) {
		const e = getEngagement(app, options.engagementId);
		engagement = { id: e.id, name: e.name };
		const rows = app.sqlite
			.prepare(
				`SELECT r.id, r.source_id, r.ref_code, r.title, r.parent_id, r.position, r.auditable, r.status,
				        s.title AS source_title, s.status AS source_status,
				        coalesce(nullif(a.title, ''), a.filename) AS document_name
				   FROM requirement r JOIN source s ON s.id = r.source_id LEFT JOIN artifact a ON a.id = s.artifact_id
				  WHERE r.deleted = 0 AND s.deleted = 0 AND r.origin = 'internal' AND s.auditee_id = ?
				    AND ${OWN_OR_CARRIED}`
			)
			.all(e.auditeeId, e.id, e.carryOverInternal ? 1 : 0) as Row[];
		const seen = new Set<string>();
		for (const r of rows) {
			requirements.push(toRequirement(r));
			const sid = String(r.source_id);
			if (seen.has(sid)) continue;
			seen.add(sid);
			sources.push({
				id: sid,
				code: 'internal',
				type: 'internal',
				title: String(r.document_name ?? r.source_title),
				status: r.source_status === 'proposed' ? 'proposed' : 'active'
			});
		}
	}

	const ids = new Set(requirements.map((r) => r.id));
	const links = (
		app.sqlite
			.prepare(
				'SELECT id, from_id, to_id, type, coverage, status FROM requirement_link WHERE deleted = 0 AND from_id <> to_id'
			)
			.all() as Row[]
	)
		.filter((l) => ids.has(String(l.from_id)) && ids.has(String(l.to_id)))
		.map((l): GraphLink => ({
			id: String(l.id),
			fromId: String(l.from_id),
			toId: String(l.to_id),
			type: l.type as GraphLink['type'],
			coverage: (l.coverage as GraphLink['coverage']) ?? null,
			status: l.status === 'proposed' ? 'proposed' : 'confirmed'
		}));
	return { sources, requirements, links, engagement };
}
