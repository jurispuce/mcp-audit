import { McpServer } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { AppDatabase } from '#lib/db/client.ts';
import { mcpActor, type SessionUser } from '#lib/domain/auth.ts';
import { addComment } from '#lib/domain/comments.ts';
import { DomainError, NotFoundError, ValidationError } from '#lib/domain/errors.ts';
import { assertAiAllowed } from '#lib/domain/guards.ts';
import { assertCanReadRequirement, assertItemReadable } from '#lib/domain/guards.ts';
import { authorshipLabel } from '#lib/domain/history.ts';
import { getItemHistory, revertItem } from '#lib/domain/items.ts';
import {
	addLink,
	assertSourceRole,
	criteriaOf,
	getRequirement,
	getSourceByCode,
	sourceRequirementList,
	LINK_TYPES,
	linksOf,
	requirementTree,
	resolveRequirementRef,
	searchRequirements,
	setCriteria,
	setGuidance,
	getGuidance,
	translationsOf,
	upsertSources
} from '#lib/domain/library.ts';
import { upsertRequirements } from '#lib/domain/library-import.ts';
import { entityTypes } from '#lib/domain/registry.ts';
import type { Actor } from '#lib/domain/write.ts';
import '#lib/domain/entities.ts';
import { APP_VERSION } from '#lib/version.ts';
import { getEngagement } from '#lib/domain/engagements.ts';
import { registerSetupTools } from './setup-tools';
import { registerLibraryImportTools } from './library-tools';
import { assertLibraryDocument } from '#lib/domain/library-documents.ts';
import { registerSkillPrompts } from './prompts';
import { registerPlanTools } from './plan-tools';
import { registerRunTools } from './run-tools';

/**
 * The MCP server: the domain layer exposed as tools, in the app's own process. Every write is made by
 * the token's owner as user and the AI as agent, on channel MCP, so it reads "Claude on behalf of <user>".
 * Tools are thin: validation, permissions and guard rails all live in the domain layer.
 */

export const AGENT_NAME = process.env.MCP_AGENT_NAME?.trim() || 'Claude';

const INSTRUCTIONS = `mcp-audit is an audit planning and running database. You act on behalf of the signed-in auditor.
Rules: every change you make is versioned and shown as "${AGENT_NAME} on behalf of <auditor>". Judgement writes (internal requirements, evidence links, findings, drafted events, roles, document kinds) are stored as proposed for a person to accept. You cannot approve findings, change plan status or delete files. Results are compact JSON and include ids; pass ids back to other tools.
Start with list_engagements, then get_engagement_overview to see the audit path (five steps, each with numbered substeps) and what is missing next.
Set-up: select_requirements, upsert_scopes, set_scope_handling, upsert_people (roles, proposed), upsert_risks. Documents: list_artifacts, get_artifact_text (paged, cite the locator), register_artifact, recognise_documents (a kind for each document, proposed, plus the external rules and sites it names). Internal requirements from the auditee's documents: list_internal_requirements, upsert_internal_requirements (proposed); after a new version of a document, compare_with_new_version and propose_recheck (proposed). Planning: first ask the auditor for the fieldwork days, hours, about how many meetings and exceptions, and record them with set_planning_inputs; then list_events, upsert_events and upsert_evidence_items (drafts until the auditor accepts them), get_coverage, render_audit_plan. Running: get_event_status, upsert_notes, link_evidence (proposed), propose_evidence_rewrite (an unclear item reworded or proposed as not needed, for the auditor to accept), render_post_event_report. Screenshots and photos have no text until described: look with get_artifact_image, record what it shows with describe_image. Concluding: list_assessment_units, get_assessment_unit, propose_finding (proposed; missing evidence means no reasonable assurance), render_findings_report. Approval is done by the auditor in the app. Engagement tools refuse to run where the auditor switched AI off, and never read another auditee's internal requirements.
Library: list_source_requirements, search_requirements and get_requirement read; upsert_sources, upsert_requirements, link_requirements, set_guidance and set_criteria write. Library documents (laws and standards to import from): list_library_documents, get_library_document_text. Sources, requirements and links you write are proposed until the auditor reviews them (list_library_proposals); before mapping, ask the auditor which existing source to map to. A requirement can be named by its id or as "<source code>:<reference>", for example "nis2:Art. 21(2)(b)". Pass engagement_id to get_requirement, add_comment, get_history and revert to work on an engagement's own items.
Skills: each audit skill (engagement setup, document analysis, role discovery, plan builder, event debrief, assurance review, library curator) is also offered as a prompt with the instructions saved on this instance; follow it when the auditor's task matches.`;

type Json = Record<string, unknown> | unknown[];

function ok(data: Json): CallToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

/** Domain errors become tool errors the model can read and act on; anything else is a server fault. */
function toolError(e: unknown): CallToolResult {
	if (e instanceof DomainError) {
		const fields =
			'fields' in e && e.fields && Object.keys(e.fields as object).length
				? ` ${JSON.stringify(e.fields)}`
				: '';
		return { isError: true, content: [{ type: 'text', text: `${e.code}: ${e.message}${fields}` }] };
	}
	throw e;
}

function run(fn: () => unknown): CallToolResult {
	try {
		return ok(fn() as Json);
	} catch (e) {
		return toolError(e);
	}
}

async function runAsync(fn: () => Promise<unknown>): Promise<CallToolResult> {
	try {
		return ok((await fn()) as Json);
	} catch (e) {
		return toolError(e);
	}
}

const reqRef = z
	.string()
	.min(1)
	.describe(
		'Requirement id, "<source code>:<reference>" such as "nis2:Art. 21(2)(b)", or within an engagement the bare reference such as "A.8.23" when it names one selected requirement. A provision inside a requirement that covers several ("4" in "3, 4, 5") finds that requirement. Take references from list_source_requirements; never guess one.'
	);
const entityType = z
	.string()
	.min(1)
	.describe('Item type, for example requirement, source, guidance, criterion, requirement_link.');

export function createMcpServer(
	app: AppDatabase,
	user: SessionUser,
	/** In-app AI jobs pass their own actor (channel ai, the model as agent); MCP clients use the default. */
	actor: Actor = mcpActor(user, AGENT_NAME),
	/** The skills to serve through the Skills extension (#254), from skillCatalog(); none for in-app AI jobs. */
	skills?: SkillCatalog
): McpServer {
	const server = new McpServer(
		{ name: 'mcp-audit', version: APP_VERSION },
		{
			instructions: INSTRUCTIONS,
			// 2026-07-28 cache hints (#253): what a user may call and use changes with their engagements and
			// the instance's skills, so lists are private and reused for a minute at most.
			cacheHints: {
				'tools/list': { ttlMs: 60_000, cacheScope: 'private' },
				'prompts/list': { ttlMs: 60_000, cacheScope: 'private' }
			}
		}
	);
	const lib = { auditeeId: null }; // library tools read from outside any engagement
	/** Read context: an engagement's auditee when engagement_id is given, else the shared library. */
	const ctx = (engagement_id?: string) => {
		if (!engagement_id) return lib;
		const e = getEngagement(app, engagement_id);
		assertAiAllowed(e, actor);
		return { auditeeId: e.auditeeId };
	};
	const inEngagement = z
		.string()
		.optional()
		.describe("Engagement id, to work on that engagement's own items.");

	registerLibraryImportTools(server, app, run);
	registerSetupTools(server, app, actor, run);
	registerPlanTools(server, app, actor, run, runAsync);
	registerRunTools(server, app, actor, run, runAsync);
	registerSkillPrompts(server, app);

	// ---- Library: read

	server.registerTool(
		'search_requirements',
		{
			title: 'Search requirements',
			description:
				'Full-text search over reference code, title and text across the library (or one source). Diacritics are ignored.',
			inputSchema: z.object({
				query: z.string().min(1),
				source: z.string().optional().describe('Limit to one source code, for example "nis2".'),
				role: z
					.string()
					.optional()
					.describe(
						'With source: only requirements that apply to this role of the source (a key, such as "important"), and those for all roles.'
					),
				limit: z.number().int().min(1).max(50).optional()
			}),
			annotations: { readOnlyHint: true }
		},
		({ query, source, role, limit }) =>
			run(() => {
				const src = source ? getSourceByCode(app, source) : null;
				if (source && !src) throw new NotFoundError(`No source ${source}.`);
				if (role && !src) throw new ValidationError('Name the source whose role it is.');
				return {
					results: searchRequirements(app, query, {
						sourceId: src?.id,
						limit: limit ?? 20,
						includeProposed: true,
						role: role && src ? assertSourceRole(src, role) : undefined
					}).map((r) => ({
						id: r.id,
						ref: r.refCode,
						title: r.title,
						source: r.sourceCode,
						language: r.language,
						status: r.status,
						...(r.roles.length ? { roles: r.roles } : {}),
						...(r.auditable ? {} : { heading_only: true }),
						snippet: r.snippet
					}))
				};
			})
	);

	server.registerTool(
		'list_source_requirements',
		{
			title: "List a source's requirements",
			description:
				'Every requirement of one library source in document order: reference, title, parent reference, heading_only and status. Use it to see which references exist before naming them, for example before mapping. Paged: pass next_offset back as offset until it is null.',
			inputSchema: z.object({
				source: z.string().min(1).describe('The source code, for example "nis2".'),
				offset: z.number().int().min(0).optional(),
				limit: z.number().int().min(1).max(300).optional()
			}),
			annotations: { readOnlyHint: true }
		},
		({ source, offset, limit }) =>
			run(() => {
				const src = getSourceByCode(app, source);
				// Library sources only: an auditee's internal requirements are not listed here.
				if (!src) throw new NotFoundError(`No library source ${source}.`);
				const all = sourceRequirementList(app, src.id);
				const from = offset ?? 0;
				const page = all.slice(from, from + (limit ?? 200));
				const next = from + page.length;
				return {
					source: src.code,
					total: all.length,
					requirements: page.map(({ node, parentRef }) => ({
						ref: node.refCode,
						title: node.title,
						...(parentRef ? { parent: parentRef } : {}),
						...(node.auditable ? {} : { heading_only: true }),
						status: node.status
					})),
					next_offset: next < all.length ? next : null
				};
			})
	);

	server.registerTool(
		'get_requirement',
		{
			title: 'Get requirement',
			description:
				'One requirement with its text, parent and children, links in both directions, guidance, general criteria and language versions.',
			inputSchema: z.object({ requirement: reqRef, engagement_id: inEngagement }),
			annotations: { readOnlyHint: true }
		},
		({ requirement, engagement_id }) =>
			run(() => {
				const id = resolveRequirementRef(app, requirement, { engagementId: engagement_id });
				assertCanReadRequirement(app, id, ctx(engagement_id));
				const r = getRequirement(app, id);
				const parent = r.parentId ? getRequirement(app, r.parentId) : null;
				const children = findChildren(app, r.sourceId, r.id);
				const guidance = getGuidance(app, id);
				const sourceRoles = getSourceByCode(app, r.sourceCode)?.roles ?? [];
				return {
					id: r.id,
					ref: r.refCode,
					title: r.title,
					text: r.text,
					source_text: r.sourceText,
					applies_to: r.roles.length
						? r.roles.map((k) => ({ key: k, label: sourceRoles.find((x) => x.key === k)?.label ?? k }))
						: sourceRoles.length
							? 'all roles of the source'
							: null,
					language: r.language,
					// A heading only is not selected or audited itself (#243).
					auditable: r.auditable,
					source: { code: r.sourceCode, title: r.sourceTitle },
					status: r.status,
					version: r.version,
					parent: parent && { id: parent.id, ref: parent.refCode, title: parent.title },
					children,
					guidance: guidance && { body: guidance.body, version: guidance.version },
					criteria: criteriaOf(app, id).map((c) => ({
						id: c.id,
						text: c.text,
						expected_evidence: c.expectedEvidence,
						version: c.version
					})),
					links: linksOf(app, id).map((l) => ({
						id: l.id,
						relation: l.label,
						type: l.type,
						direction: l.direction,
						coverage: l.coverage,
						note: l.note,
						other: { id: l.other.id, ref: l.other.refCode, source: l.other.sourceCode, title: l.other.title }
					})),
					translations: translationsOf(app, id).map((t) => ({
						id: t.id,
						language: t.language,
						ref: t.refCode,
						title: t.title
					}))
				};
			})
	);

	// ---- Library: write

	server.registerTool(
		'upsert_sources',
		{
			title: 'Create or update sources',
			description:
				'Create sources (laws, standards) or update them, matched by code. Only external sources; internal ones belong to an engagement.',
			inputSchema: z.object({
				sources: z
					.array(
						z.object({
							code: z.string().min(1).describe('Stable short key, for example "nis2" or "iso27001-2022".'),
							title: z.string().min(1),
							type: z.enum(['law', 'standard']).optional(),
							edition: z.string().optional(),
							language: z
								.string()
								.optional()
								.describe('Language code, for example "en" or "lv". Default en.'),
							licence_note: z.string().optional(),
							document_id: z
								.string()
								.optional()
								.describe('The library document it is imported from (list_library_documents).'),
							roles: z
								.array(
									z.object({
										key: z
											.string()
											.optional()
											.describe(
												'Short lower-case key, for example "essential". Made from the label when left out.'
											),
										label: z
											.string()
											.min(1)
											.describe('As the document names the addressee, for example "Essential entity".'),
										description: z
											.string()
											.optional()
											.describe('One line: who this is, citing the definition.')
									})
								)
								.max(20)
								.optional()
								.describe(
									'Whom the source addresses, when it sets obligations for more than one kind of entity or person. The roles a source already has are kept as they are: you can add roles, while removing or renaming one is done by a person on Library, Import.'
								)
						})
					)
					.min(1)
					.max(50)
			})
		},
		({ sources }) =>
			run(() => {
				for (const s of sources) assertLibraryDocument(app, s.document_id);
				return {
					sources: upsertSources(app, actor, sources),
					note: 'A source you create is proposed: the auditor reviews and publishes it on Library, Review.'
				};
			})
	);

	server.registerTool(
		'upsert_requirements',
		{
			title: 'Create or update requirements',
			description:
				'Create or update requirements of one source in bulk, matched by reference. Only the fields given change. Store full text of licensed standards (ISO) only when the auditor confirms the licence allows it.',
			inputSchema: z.object({
				source: z.string().min(1).describe('Source code.'),
				requirements: z
					.array(
						z.object({
							ref: z
								.string()
								.min(1)
								.describe(
									'As the document numbers the provision, in its language: "Art. 21(2)(b)", "A.5.15", "42.1". Several provisions in one requirement: "3, 4, 5" or "18–20". One role: "40 [essential]". Case, spacing and a trailing dot do not matter; an existing reference is reused as stored.'
								),
							title: z.string().optional().describe('Required for a new requirement.'),
							text: z
								.string()
								.nullable()
								.optional()
								.describe(
									'What is required, self-contained for an audit: references to other provisions spelled out as far as the audit needs them.'
								),
							source_text: z
								.string()
								.nullable()
								.optional()
								.describe(
									'The original passage as written, when text is reworded; omit when text is the original wording.'
								),
							roles: z
								.array(z.string())
								.nullable()
								.optional()
								.describe("Keys of the source's roles it applies to; omit or empty for all of them."),
							parent: z
								.string()
								.nullable()
								.optional()
								.describe('Reference code of the parent in the same source.'),
							locator: z.string().nullable().optional(),
							language: z.string().optional(),
							translation_of: z
								.string()
								.nullable()
								.optional()
								.describe('"<source code>:<reference>" of the same requirement in another language.'),
							auditable: z
								.boolean()
								.optional()
								.describe(
									'false for a heading only: it groups sub-requirements and sets no obligation of its own, so it is not audited (#243). Omit to keep what the library has; new ones are auditable.'
								)
						})
					)
					.min(1)
					.max(500)
			})
		},
		({ source, requirements }) =>
			run(() => {
				const report = upsertRequirements(app, actor, source, requirements, `Upserted by ${AGENT_NAME}`);
				return {
					source: report.source.code,
					requirements: report.requirements,
					warnings: report.warnings,
					note: 'Requirements you add or change are proposed until the auditor accepts them on Library, Review.'
				};
			})
	);

	server.registerTool(
		'link_requirements',
		{
			title: 'Link requirements',
			description:
				'Propose typed, directional links between requirements, within or across sources: details, explains, implements (needs coverage full or partial), equivalent, conflicts, each with a reason in note. Links you make are proposed; the auditor reviews them on Library, Mapping. An existing identical link is reported, not duplicated.',
			inputSchema: z.object({
				links: z
					.array(
						z.object({
							from: reqRef,
							to: reqRef,
							type: z.enum(LINK_TYPES),
							coverage: z.enum(['full', 'partial']).optional(),
							note: z
								.string()
								.optional()
								.describe('One-line reason the link holds; start with "Low confidence:" where it applies.')
						})
					)
					.min(1)
					.max(200)
			})
		},
		({ links }) =>
			run(() => {
				const results = app.sqlite.transaction(() =>
					links.map((l) => {
						const from = resolveRequirementRef(app, l.from);
						const to = resolveRequirementRef(app, l.to);
						assertCanReadRequirement(app, from, lib);
						assertCanReadRequirement(app, to, lib);
						const existing = linksOf(app, from).find(
							(x) => x.direction === 'out' && x.other.id === to && x.type === l.type
						);
						if (existing) return { id: existing.id, from, to, type: l.type, status: 'exists' };
						const row = addLink(app, actor, {
							fromId: from,
							toId: to,
							type: l.type,
							coverage: l.coverage ?? null,
							note: l.note ?? null
						}).row;
						return {
							id: String(row.id),
							from,
							to,
							type: l.type,
							status: 'created',
							review: String(row.status)
						};
					})
				)();
				return { links: results };
			})
	);

	server.registerTool(
		'set_guidance',
		{
			title: 'Set guidance',
			description:
				"Replace a requirement's guidance (how to audit it). Guidance is versioned apart from the requirement text. Give base_version from get_requirement when editing existing guidance.",
			inputSchema: z.object({
				requirement: reqRef,
				body: z.string().max(20000),
				base_version: z.number().int().optional()
			})
		},
		({ requirement, body, base_version }) =>
			run(() => {
				const id = resolveRequirementRef(app, requirement);
				assertCanReadRequirement(app, id, lib);
				const res = setGuidance(app, actor, id, body, base_version);
				return { id: String(res.row.id), requirement: id, version: res.version, changed: res.changed };
			})
	);

	server.registerTool(
		'set_criteria',
		{
			title: 'Set general criteria',
			description:
				"Set a requirement's general criteria: what evidence must show. mode replace (default) keeps criteria with the same text, updates their expected evidence, adds new ones and removes the rest; mode add only adds.",
			inputSchema: z.object({
				requirement: reqRef,
				criteria: z
					.array(z.object({ text: z.string().min(1), expected_evidence: z.array(z.string()).optional() }))
					.max(50),
				mode: z.enum(['replace', 'add']).optional()
			})
		},
		({ requirement, criteria, mode }) =>
			run(() => {
				const id = resolveRequirementRef(app, requirement);
				assertCanReadRequirement(app, id, lib);
				return { requirement: id, ...setCriteria(app, actor, id, criteria, mode ?? 'replace') };
			})
	);

	// ---- Cross-cutting: any item

	server.registerTool(
		'add_comment',
		{
			title: 'Add comment',
			description: 'Add a comment to any item. Comments are append-only: they cannot be edited or deleted.',
			inputSchema: z.object({
				entity_type: entityType,
				entity_id: z.string().min(1),
				body: z.string().min(1).max(10000),
				engagement_id: inEngagement
			})
		},
		({ entity_type, entity_id, body, engagement_id }) =>
			run(() => {
				assertItemReadable(app, entity_type, entity_id, ctx(engagement_id));
				const c = addComment(app, actor, entity_type, entity_id, body);
				return { id: c.id, entity_type, entity_id, created_at: c.createdAt.toISOString() };
			})
	);

	server.registerTool(
		'get_history',
		{
			title: 'Get history',
			description:
				'Versions of any item, newest first: who (and which agent) changed what, when and through which channel.',
			inputSchema: z.object({
				entity_type: entityType,
				entity_id: z.string().min(1),
				limit: z.number().int().min(1).max(100).optional(),
				engagement_id: inEngagement
			}),
			annotations: { readOnlyHint: true }
		},
		({ entity_type, entity_id, limit, engagement_id }) =>
			run(() => {
				assertItemReadable(app, entity_type, entity_id, ctx(engagement_id));
				return {
					versions: getItemHistory(app, entity_type, entity_id)
						.slice(0, limit ?? 20)
						.map((h) => ({
							version: h.version,
							current: h.isCurrent,
							summary: h.summary,
							author: authorshipLabel(h.authorName, h.authorAgent),
							channel: h.channel,
							at: h.createdAt.toISOString(),
							reverted_from: h.revertedFrom,
							changes: h.changes.map((c) => ({ field: c.field, from: c.from, to: c.to }))
						}))
				};
			})
	);

	server.registerTool(
		'revert',
		{
			title: 'Revert item',
			description:
				'Revert any item to an earlier version. Creates a new version that copies it; nothing is lost. base_version is the current version (from get_history). The same rules apply as for any AI write.',
			inputSchema: z.object({
				entity_type: entityType,
				entity_id: z.string().min(1),
				to_version: z.number().int().min(1),
				base_version: z.number().int().min(1),
				engagement_id: inEngagement
			})
		},
		({ entity_type, entity_id, to_version, base_version, engagement_id }) =>
			run(() => {
				assertItemReadable(app, entity_type, entity_id, ctx(engagement_id));
				const res = revertItem(app, actor, entity_type, entity_id, base_version, to_version);
				return { entity_type, entity_id, version: res.version, reverted_from: to_version };
			})
	);

	skills?.attach(server);
	return server;
}

function findChildren(app: AppDatabase, sourceId: string, id: string) {
	const walk = (
		nodes: ReturnType<typeof requirementTree>
	): { id: string; ref: string; title: string }[] | null => {
		for (const n of nodes) {
			if (n.id === id) return n.children.map((c) => ({ id: c.id, ref: c.refCode, title: c.title }));
			const found = walk(n.children);
			if (found) return found;
		}
		return null;
	};
	return walk(requirementTree(app, sourceId)) ?? [];
}

/** Every item type the cross-cutting tools accept. */
export function itemTypes(): string[] {
	return entityTypes();
}
