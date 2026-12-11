import type { McpServer, CallToolResult } from '@modelcontextprotocol/server';
import { answerable, listResponses, recordResponse, resolveFinding } from '#lib/domain/responses.ts';
import {
	addLimitation,
	listLimitations,
	resolveLimitation,
	updateLimitation
} from '#lib/domain/limitations.ts';
import { z } from 'zod';
import type { AppDatabase } from '#lib/db/client.ts';
import { findingScaleOf, getEngagement, setReportBasis, type Engagement } from '#lib/domain/engagements.ts';
import { NotFoundError, ValidationError } from '#lib/domain/errors.ts';
import {
	addEvidenceLink,
	addNote,
	closeNote,
	editNote,
	listLinks,
	listNotes,
	removeLink,
	removeNote,
	reopenNote,
	MENTION_TYPES,
	SUFFICIENCY,
	type Mention
} from '#lib/domain/execution.ts';
import {
	proposeFinding,
	proposeFindingGap,
	relatedUnits,
	unitCard,
	unitCards,
	type RelatedUnit
} from '#lib/domain/findings.ts';
import { proposeExclusion } from '#lib/domain/exclusions.ts';
import { assertAiAllowed } from '#lib/domain/guards.ts';
import { getEngagementArtifact } from '#lib/domain/artifacts.ts';
import {
	DESCRIBE_PROMPT,
	describeImage,
	imageDataUrl,
	imageDescription
} from '#lib/domain/image-descriptions.ts';
import { EVIDENCE_KINDS, getEvent, listEvidence, resolveEvidence } from '#lib/domain/planning.ts';
import { proposeRewrite } from '#lib/domain/evidence-review.ts';
import { criteriaOf } from '#lib/domain/library.ts';
import { listRisks } from '#lib/domain/risks.ts';
import {
	buildFindingsReport,
	buildPostEventReport,
	exportFindingsReport,
	exportPostEventReport,
	reportChecks
} from '#lib/domain/reports.ts';
import type { Actor } from '#lib/domain/write.ts';
import { loadConfig } from '#lib/server/config.ts';

type Run = (fn: () => unknown) => CallToolResult;
type RunAsync = (fn: () => Promise<unknown>) => Promise<CallToolResult>;
const engagementId = z.string().min(1).describe('Engagement id from list_engagements.');

/**
 * Execution and conclusion tools (#60). Evidence links and findings written here are proposals; no
 * tool confirms a link, approves a finding or shares a suspected issue.
 */
export function registerRunTools(
	server: McpServer,
	app: AppDatabase,
	actor: Actor,
	run: Run,
	runAsync: RunAsync
) {
	const engagement = (id: string): Engagement => {
		const e = getEngagement(app, id);
		assertAiAllowed(e, actor);
		return e;
	};

	// Images as evidence (#119): the assistant looks at an image and records what it shows.
	server.registerTool(
		'get_artifact_image',
		{
			title: 'Look at an image',
			description:
				'An image the auditee gave (screenshot or photo: PNG, JPEG, WebP or GIF), to look at. Images have no text until described: record what it shows with describe_image.',
			inputSchema: z.object({ engagement_id: engagementId, artifact_id: z.string().min(1) }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id, artifact_id }): CallToolResult => {
			try {
				const e = engagement(engagement_id);
				const a = getEngagementArtifact(app, e.id, artifact_id);
				const image = imageDataUrl(loadConfig().filesDir, a);
				return {
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								id: a.id,
								title: a.displayName,
								described: !!a.description,
								description: imageDescription(a)
							})
						},
						{ type: 'image', data: image.base64, mimeType: image.mimeType }
					]
				};
			} catch (err) {
				return run(() => {
					throw err;
				});
			}
		}
	);

	server.registerTool(
		'describe_image',
		{
			title: 'Describe an image',
			description: `Record what an image shows, as its searchable text, so it can be read and linked as evidence. ${DESCRIBE_PROMPT.split('\n').slice(1).join(' ')} The description is marked as written by AI for the auditor to check.`,
			inputSchema: z.object({
				engagement_id: engagementId,
				artifact_id: z.string().min(1),
				description: z.string().min(1).max(20000)
			})
		},
		({ engagement_id, artifact_id, description }) =>
			run(() => {
				const e = engagement(engagement_id);
				const a = describeImage(app, actor, e.id, artifact_id, description);
				return { id: a.id, title: a.displayName, text: 'extracted' };
			})
	);

	server.registerTool(
		'get_event_status',
		{
			title: 'Event status',
			description:
				'One event: its planned evidence with status, promises and links (proposed or confirmed), its notes, and the artifacts captured at it.',
			inputSchema: z.object({ engagement_id: engagementId, event_id: z.string().min(1) }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id, event_id }) =>
			run(() => {
				const e = engagement(engagement_id);
				const ev = getEvent(app, e.id, event_id);
				const links = listLinks(app, e.id, { eventId: ev.id });
				return {
					event: {
						id: ev.id,
						title: ev.title,
						date: ev.date,
						start_time: ev.startTime,
						status: ev.status,
						participants: ev.participantsLine,
						requirements: ev.requirements.map((r) => r.refCode)
					},
					evidence: listEvidence(app, e.id, { eventId: ev.id }).map((x) => ({
						id: x.id,
						ref: x.refCode,
						text: x.text,
						kind: x.kind,
						criticality: x.criticality,
						status: x.status,
						promised_by: x.promisedBy,
						promised_due: x.promisedDue,
						requirements: x.requirementRefs,
						internal_requirements: x.internalRefs,
						// Where each is written (#123), for citing it.
						internal_sources: x.internalSources.map((s) => ({ ref: s.ref, where: s.where })),
						links: links
							.filter((l) => l.evidenceItemId === x.id)
							.map((l) => ({
								id: l.id,
								artifact: l.artifactTitle,
								sufficiency: l.sufficiency,
								status: l.status,
								locator: l.locator
							}))
					})),
					notes: listNotes(app, e.id, { eventId: ev.id }).map((n) => ({
						id: n.id,
						type: n.type,
						text: n.text,
						at: n.at.toISOString(),
						mentions: n.mentions,
						// Closed by the auditor (#127): a false positive is not an open issue.
						closed_as: n.resolution,
						reason: n.resolutionReason
					}))
				};
			})
	);

	server.registerTool(
		'upsert_notes',
		{
			title: 'Write notes',
			description:
				'Add auditor notes to an event, for example from a transcript: type note, promise or issue, with mentions ({type, id, label}; types requirement, internal_requirement, artifact, person, evidence_item). Give the id where you have it; otherwise a requirement by its reference ("nis2:Art. 21(2)(b)" or "A.8.23", with or without its title), an internal requirement by its INT code, a document by its title, a role by its name and planned evidence by its EV code (such as EV-12) or its text are found within the engagement; an EV code written in the text mentions that item too. A promise mentioning planned evidence sets it to promised by the mentioned person. An artifact mention with an empty id records a document named but not received. Say in the text when you inferred a promise or issue.',
			inputSchema: z.object({
				engagement_id: engagementId,
				event_id: z.string().min(1),
				notes: z
					.array(
						z.object({
							type: z.enum(['note', 'promise', 'issue']).optional(),
							text: z.string().min(1),
							mentions: z
								.array(z.object({ type: z.enum(MENTION_TYPES), id: z.string(), label: z.string() }))
								.optional(),
							at: z
								.string()
								.optional()
								.describe('ISO time the note refers to, for example from a transcript timestamp.'),
							due: z.string().optional().describe('For a promise: YYYY-MM-DD.')
						})
					)
					.min(1)
					.max(200)
			})
		},
		({ engagement_id, event_id, notes }) =>
			run(() => {
				const e = engagement(engagement_id);
				return {
					notes: app.sqlite.transaction(() =>
						notes.map((n) => {
							const r = addNote(app, actor, e.id, event_id, {
								type: n.type,
								text: n.text,
								mentions: (n.mentions ?? []) as Mention[],
								at: n.at ? Date.parse(n.at) : undefined,
								due: n.due ?? null
							});
							return { id: r.note.id, type: r.note.type, effects: r.effects };
						})
					)()
				};
			})
	);

	// Change notes already written (#252): from a transcript read twice, a promise kept, a note of AI's own.
	server.registerTool(
		'update_notes',
		{
			title: 'Edit, close, reopen or remove notes',
			description:
				"Change notes already on an event, by note id (get_event_status lists them). action edit: new text and type (note, promise or issue); mentions follow the text; for a promise, promised_by and due update the planned evidence it mentions. action close: a promise as fulfilled or withdrawn (withdrawing sets the evidence it promised back to planned). Marking a suspected issue a false positive is the auditor's decision: say in your summary why you think it is one. action reopen: a closed note. action remove: only notes AI wrote; a person's note is edited, not removed. Each change is a new version, written as Claude on behalf of the user.",
			inputSchema: z.object({
				engagement_id: engagementId,
				changes: z
					.array(
						z.object({
							note_id: z.string().min(1),
							action: z.enum(['edit', 'close', 'reopen', 'remove']),
							text: z.string().min(1).optional().describe('action edit: the whole new text.'),
							type: z.enum(['note', 'promise', 'issue']).optional().describe('action edit.'),
							promised_by: z.string().optional().describe('action edit, a promise: who promised.'),
							due: z.string().optional().describe('action edit, a promise: YYYY-MM-DD.'),
							resolution: z.enum(['fulfilled', 'withdrawn']).optional().describe('action close: a promise.')
						})
					)
					.min(1)
					.max(100)
			})
		},
		({ engagement_id, changes }) =>
			run(() => {
				const e = engagement(engagement_id);
				const byId = new Map(listNotes(app, e.id).map((n) => [n.id, n]));
				return {
					notes: app.sqlite.transaction(() =>
						changes.map((c) => {
							const n = byId.get(c.note_id);
							if (!n) throw new NotFoundError(`No note ${c.note_id} in this engagement.`);
							if (c.action === 'remove') {
								removeNote(app, actor, e.id, n.id);
								return { id: n.id, removed: true };
							}
							if (c.action === 'reopen') {
								const r = reopenNote(app, actor, e.id, n.id);
								return { id: r.id, resolution: r.resolution };
							}
							if (c.action === 'close') {
								if (!c.resolution)
									throw new ValidationError('Close a promise as fulfilled or withdrawn (resolution).');
								const r = closeNote(app, actor, e.id, n.id, c.resolution);
								return { id: r.id, resolution: r.resolution };
							}
							const r = editNote(app, actor, e.id, n.id, n.version, {
								text: c.text ?? n.text,
								type: c.type ?? n.type,
								...(c.promised_by !== undefined ? { promisedBy: c.promised_by } : {}),
								...(c.due !== undefined ? { due: c.due } : {})
							});
							return { id: r.id, type: r.type, text: r.text };
						})
					)()
				};
			})
	);

	server.registerTool(
		'withdraw_evidence_link',
		{
			title: 'Withdraw a proposed evidence link',
			description:
				'Withdraw an evidence link (link_evidence) that is still proposed and turned out wrong: the document does not show the planned evidence. A link the auditor confirmed is removed by a person; then say in your summary why it is wrong.',
			inputSchema: z.object({
				engagement_id: engagementId,
				link_ids: z.array(z.string().min(1)).min(1).max(100)
			})
		},
		({ engagement_id, link_ids }) =>
			run(() => {
				const e = engagement(engagement_id);
				app.sqlite.transaction(() => {
					for (const id of link_ids) removeLink(app, actor, e.id, id);
				})();
				return { removed: link_ids };
			})
	);

	// Clarify planned evidence (#121): a proposal stored on the item for the auditor to accept or reject.
	server.registerTool(
		'propose_evidence_rewrite',
		{
			title: 'Propose rewording planned evidence',
			description:
				'Propose how to reword one planned evidence item that is unclear, or that it is not needed. action rewrite: give at least one of a new text (one concrete thing the auditee can show, worded so they know what to bring), kind, requirements and internal_requirements (INT codes). action status: the notes of the event (or what was shown and noted) show the item was received, partly received (partial) or is missing, with no document to link; cite the time and text of the note in the explanation. Testimony alone is at most partial for evidence of kind record, observation or technical; when a document or screenshot shows it, propose the link with link_evidence instead. action not_needed: the item is not evidence to obtain (a question, task or reminder for the auditor); give a short note to keep on the event instead. Always give an explanation: what exactly to ask for, from whom, and what good evidence looks like. Stored as a proposal on the item; the auditor accepts or rejects it, and a newer proposal replaces the one waiting.',
			inputSchema: z.object({
				engagement_id: engagementId,
				evidence_item_id: z.string().min(1),
				action: z.enum(['rewrite', 'not_needed', 'status']),
				status: z
					.enum(['received', 'partial', 'missing'])
					.optional()
					.describe('For action status: what the notes show.'),
				explanation: z.string().min(1).max(2000),
				text: z.string().max(1000).optional(),
				kind: z.enum(EVIDENCE_KINDS).optional(),
				requirements: z
					.array(z.string().min(1))
					.max(30)
					.optional()
					.describe('Requirement ids or references, such as "A.5.31", of the selected requirements.'),
				internal_requirements: z.array(z.string().min(1)).max(30).optional(),
				note: z.string().max(2000).optional().describe('For not_needed: the note to add to the event.')
			})
		},
		({ engagement_id, evidence_item_id, ...input }) =>
			run(() => {
				const e = engagement(engagement_id);
				const x = proposeRewrite(app, actor, e.id, resolveEvidence(app, e.id, evidence_item_id), input);
				return { id: x.id, text: x.text, proposal: x.rewrite };
			})
	);

	server.registerTool(
		'link_evidence',
		{
			title: 'Propose evidence links',
			description:
				'Propose that an artifact shows planned evidence (evidence_item_id: its id or EV code): where in it (locator: page, row, timestamp), a short excerpt, and sufficiency (supports, partial, contradicts). Links are proposed; the auditor confirms them, which marks the evidence received.',
			inputSchema: z.object({
				engagement_id: engagementId,
				links: z
					.array(
						z.object({
							artifact_id: z.string().min(1),
							evidence_item_id: z.string().min(1),
							locator: z.string().optional(),
							excerpt: z.string().max(1000).optional(),
							sufficiency: z.enum(SUFFICIENCY)
						})
					)
					.min(1)
					.max(200)
			})
		},
		({ engagement_id, links }) =>
			run(() => {
				const e = engagement(engagement_id);
				return {
					links: app.sqlite.transaction(() =>
						links.map((l) => {
							const itemId = resolveEvidence(app, e.id, l.evidence_item_id);
							const existing = listLinks(app, e.id).find(
								(x) => x.artifactId === l.artifact_id && x.evidenceItemId === itemId
							);
							if (existing) return { id: existing.id, status: existing.status, created: false };
							const r = addEvidenceLink(app, actor, e.id, {
								artifactId: l.artifact_id,
								evidenceItemId: itemId,
								locator: l.locator ?? null,
								excerpt: l.excerpt ?? null,
								sufficiency: l.sufficiency
							});
							return { id: r.id, status: r.status, created: true };
						})
					)()
				};
			})
	);

	server.registerTool(
		'render_post_event_report',
		{
			title: 'Render the post-event report',
			description:
				"The report for the event's attendees, from the debrief template in the report language: received, outstanding, agreed follow-ups. Never holds suspected issues, sufficiency or criticality. format markdown returns text; docx or pdf saves it with the engagement's documents.",
			inputSchema: z.object({
				engagement_id: engagementId,
				event_id: z.string().min(1),
				format: z.enum(['markdown', 'docx', 'pdf']).optional()
			})
		},
		({ engagement_id, event_id, format }) =>
			runAsync(async () => {
				const e = engagement(engagement_id);
				if (!format || format === 'markdown')
					return { markdown: buildPostEventReport(app, e.id, event_id).markdown };
				const a = await exportPostEventReport(app, actor, loadConfig().filesDir, e.id, event_id, format);
				return { artifact_id: a.id, filename: a.filename };
			})
	);

	server.registerTool(
		'list_assessment_units',
		{
			title: 'List assessment units',
			description:
				'Requirement-by-scope units with their evidence counts, suspected issue count and current finding (value and status), in pages. without_finding: true lists only the units with no finding yet, so a long engagement can be worked through and continued. total says how many match; next_offset, when set, fetches the next page.',
			inputSchema: z.object({
				engagement_id: engagementId,
				without_finding: z.boolean().optional(),
				offset: z.number().int().min(0).optional(),
				limit: z.number().int().min(1).max(100).optional()
			}),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id, without_finding, offset, limit }) =>
			run(() => {
				const e = engagement(engagement_id);
				// In pages (#168): a long engagement's list was cut off and the units past the cut never seen.
				const all = unitCards(app, e.id).filter((c) => !without_finding || !c.finding);
				const from = offset ?? 0;
				const page = all.slice(from, from + (limit ?? 50));
				return {
					finding_scale: findingScaleOf(app, e.id).map((v) => ({
						code: v.code,
						label: v.label,
						mark: v.mark,
						meaning: v.meaning,
						nonconformity: v.isNonconformity
					})),
					total: all.length,
					next_offset: from + page.length < all.length ? from + page.length : null,
					units: page.map((c) => ({
						id: c.unitId,
						ref: `${c.sourceCode}:${c.refCode}`,
						title: c.title,
						scope: c.scopeName,
						criticality: c.criticality,
						evidence: c.evidenceSummary,
						suspected_issues: c.suspectedIssues.length,
						finding: c.finding && {
							id: c.finding.id,
							ref: c.finding.refCode,
							value: c.finding.value?.code ?? null,
							status: c.finding.status
						}
					}))
				};
			})
	);

	server.registerTool(
		'get_assessment_unit',
		{
			title: 'Get an assessment unit',
			description:
				"Everything to reach a finding for one unit: the pinned requirement text, criticality, planned evidence with status and links (locator, excerpt, sufficiency), the auditee's internal rules, suspected issues, and the current finding. `related` names the heading it sits under, the sub-requirements it heads and other units whose findings rely on the same evidence, each with its finding in short: conclude on this requirement's own wording and refer to those findings by F code instead of retelling them. A finding's limitations come by L code and text, and `engagement_limitations` lists all of the engagement's, to reuse one that fits.",
			inputSchema: z.object({ engagement_id: engagementId, unit_id: z.string().min(1) }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id, unit_id }) =>
			run(() => {
				const e = engagement(engagement_id);
				const c = unitCard(app, e.id, unit_id);
				// Limitations by L code and text (#210): ids alone left the AI citing UUIDs it could not read.
				const lims = new Map(listLimitations(app, e.id).map((l) => [l.id, l]));
				const named = (ids: string[]) =>
					ids
						.map((id) => lims.get(id))
						.filter((l) => !!l)
						.map((l) => ({ ref: l.refCode, text: l.text }));
				return {
					id: c.unitId,
					requirement: { ref: `${c.sourceCode}:${c.refCode}`, title: c.title, text: c.text },
					scope: c.scopeName,
					excluded_reason: c.excludedReason,
					proposed_exclusion_reason: c.proposedExclusionReason,
					criticality: c.criticality,
					evidence: c.evidence.map((x) => ({
						id: x.id,
						text: x.text,
						kind: x.kind,
						criticality: x.criticality,
						status: x.status,
						links: x.links
					})),
					criteria: [...criteriaOf(app, c.requirementId), ...criteriaOf(app, c.requirementId, e.id)].map(
						(x) => ({
							text: x.text,
							expected_evidence: x.expectedEvidence
						})
					),
					risks: listRisks(app, e.id)
						.filter(
							(r) =>
								!r.proposed &&
								r.requirementIds.includes(c.requirementId) &&
								(!r.scopeIds.length || !c.scopeId || r.scopeIds.includes(c.scopeId))
						)
						.map((r) => ({ title: r.title, level: r.level })),
					internal_rules: c.internalRules,
					suspected_issues: c.suspectedIssues.map((n) => n.text),
					// The notes it rests on (#206): from any event, the Post-audit review included.
					notes: c.notes.map((n) => ({
						text: n.text,
						at: n.at.toISOString(),
						event: n.eventTitle,
						...(n.type !== 'note' ? { type: n.type } : {})
					})),
					finding: c.finding && {
						id: c.finding.id,
						ref: c.finding.refCode,
						value: c.finding.value?.code ?? null,
						statement: c.finding.statement,
						rationale: c.finding.rationale,
						recommendation: c.finding.recommendation,
						priority: c.finding.priority,
						status: c.finding.status,
						evidence_item_ids: c.finding.evidenceItemIds,
						limitations: named(c.finding.limitationIds),
						...(c.finding.proposedStatement ? { proposed_statement: c.finding.proposedStatement } : {}),
						...(c.finding.proposedRecommendation
							? { proposed_recommendation: c.finding.proposedRecommendation }
							: {}),
						...(c.finding.proposedLimitationIds.length
							? { proposed_limitations: named(c.finding.proposedLimitationIds) }
							: {}),
						// A redraft waiting beside the approved finding (#206).
						...(c.finding.proposedRevision ? { proposed_redraft: c.finding.proposedRevision } : {}),
						version: c.finding.version
					},
					// The engagement's limitations, to reuse one that fits before proposing a new one (#210).
					engagement_limitations: [...lims.values()].map((l) => ({
						ref: l.refCode,
						text: l.text,
						...(l.proposed ? { proposed: true } : {})
					})),
					related: related(
						relatedUnits(
							app,
							e.id,
							c.unitId,
							c.evidence.map((x) => x.id)
						)
					),
					finding_scale: findingScaleOf(app, e.id).map((v) => ({
						code: v.code,
						label: v.label,
						mark: v.mark,
						meaning: v.meaning,
						nonconformity: v.isNonconformity
					}))
				};
			})
	);

	server.registerTool(
		'propose_finding',
		{
			title: 'Propose a finding',
			description:
				"Propose the finding for one assessment unit: a value code from the engagement's finding scale, the rationale, the evidence relied on and confidence. Missing or incomplete evidence gives no reasonable assurance (na), never a non-conformity. A suspected issue blocks proposing conformity. Proposals wait for the auditor; approval happens only in the app. On an approved finding the proposal is a redraft that waits beside it, for the auditor to accept or reject; the approved finding stays as it is until then.",
			inputSchema: z.object({
				engagement_id: engagementId,
				unit_id: z.string().min(1),
				value: z
					.string()
					.min(1)
					.describe(
						'Finding value code, for example na, c, cp, cn, ofi, obs, minor, major. Prefer obs or ofi to a non-conformity unless obtained evidence shows the requirement is not met.'
					),
				rationale: z.string().min(1).max(5000),
				statement: z
					.string()
					.max(5000)
					.optional()
					.describe(
						'The fact found, in one or two sentences a reader can verify without the auditor present, citing evidence IDs (DOC-nn, SYS-nn, ITV-nn, OBV-nn). For a non-conformity, as ISO 19011 asks: the requirement, what is not met, and the objective evidence.'
					),
				recommendation: z
					.string()
					.max(5000)
					.optional()
					.describe(
						'Optional advice, kept apart from the statement. Never advice that would fit any organisation.'
					),
				priority: z
					.enum(['high', 'medium', 'low'])
					.optional()
					.describe(
						'How soon to act, for a non-conformity, observation or opportunity for improvement: high for a major non-conformity or a high-criticality requirement, low for an improvement on a low-criticality one, else medium.'
					),
				evidence_item_ids: z.array(z.string()).optional(),
				limitations: z
					.array(z.string())
					.optional()
					.describe(
						'For na (Not verified): the limitations, by id or L code, that say what could not be verified and why. Propose one with upsert_limitations first if none fits.'
					),
				confidence: z.enum(['high', 'medium', 'low']).optional()
			})
		},
		({
			engagement_id,
			unit_id,
			value,
			rationale,
			statement,
			recommendation,
			priority,
			evidence_item_ids,
			limitations,
			confidence
		}) =>
			run(() => {
				const e = engagement(engagement_id);
				const v = findingScaleOf(app, e.id).find((x) => x.code === value || x.id === value);
				if (!v) throw new ValidationError(`No finding value "${value}" in this engagement's scale.`);
				if (!unitCards(app, e.id).some((c) => c.unitId === unit_id))
					throw new NotFoundError('Assessment unit not found');
				const f = proposeFinding(app, actor, e.id, unit_id, {
					findingValueId: v.id,
					rationale,
					...(statement !== undefined ? { statement } : {}),
					...(recommendation !== undefined ? { recommendation } : {}),
					...(priority !== undefined ? { priority } : {}),
					evidenceItemIds: evidence_item_ids,
					limitationIds: limitations?.map((ref) => resolveLimitation(app, e.id, ref).id),
					confidence: confidence ?? null
				});
				return {
					id: f.id,
					ref: f.refCode,
					unit_id,
					value: v.code,
					priority: f.priority,
					status: f.status,
					...(f.proposedRevision ? { redraft: 'proposed, waiting beside the approved finding' } : {})
				};
			})
	);

	server.registerTool(
		'propose_finding_completion',
		{
			title: 'Propose what a finding lacks',
			description:
				"Complete a finding that lacks something for the report (#194), without changing its grade, rationale or approval: the statement of a finding that has none, or the limitations of a Not verified (na) finding that names none, or a statement that gives advice (#236): then pass the statement without the advice and the recommendation the advice moves to. It works on approved findings too. The proposal waits on the finding until the auditor accepts it. Write the statement from the finding's own rationale and evidence: the fact found, in one or two sentences a reader can verify, citing evidence IDs. For limitations, name existing ones by L code where they fit (get_engagement_overview lists them); propose a new one with upsert_limitations first only if none fits.",
			inputSchema: z.object({
				engagement_id: engagementId,
				finding: z.string().min(1).describe('The finding, by F code (F-07) or id.'),
				statement: z.string().min(1).max(5000).optional(),
				recommendation: z
					.string()
					.max(5000)
					.optional()
					.describe(
						'With the statement of one that gives advice: the recommendation, with the advice moved to it.'
					),
				limitations: z.array(z.string()).min(1).optional().describe('Limitations by L code or id.')
			})
		},
		({ engagement_id, finding, statement, recommendation, limitations }) =>
			run(() => {
				const e = engagement(engagement_id);
				const f = proposeFindingGap(app, actor, e.id, finding, {
					...(statement !== undefined ? { statement } : {}),
					...(recommendation !== undefined ? { recommendation } : {}),
					...(limitations
						? { limitationIds: limitations.map((ref) => resolveLimitation(app, e.id, ref).id) }
						: {})
				});
				return {
					id: f.id,
					ref: f.refCode,
					proposed_statement: f.proposedStatement,
					...(f.proposedRecommendation ? { proposed_recommendation: f.proposedRecommendation } : {}),
					proposed_limitations: f.proposedLimitationIds.map(
						(id) => listLimitations(app, e.id).find((l) => l.id === id)?.refCode ?? id
					)
				};
			})
	);

	server.registerTool(
		'propose_exclusion',
		{
			title: 'Propose excluding a requirement from the audit scope',
			description:
				'Propose that one requirement (assessment unit) is excluded from the audit scope (#201), with the reason the report prints under Exclusions, for example that it is handled outside the organisation audited. An excluded requirement is outside the conformity opinion and prints as Excluded. The auditor accepts or rejects it in the app; only a person excludes. Do not use it for evidence that was simply not provided: that is a Not verified finding with a limitation (propose_finding_completion).',
			inputSchema: z.object({
				engagement_id: engagementId,
				unit_id: z.string().min(1).describe('The assessment unit, from list_assessment_units.'),
				reason: z.string().min(1).max(2000).describe('Why it is out of scope, in the report language.')
			})
		},
		({ engagement_id, unit_id, reason }) =>
			run(() => {
				const e = engagement(engagement_id);
				const u = proposeExclusion(app, actor, e.id, unit_id, reason);
				return {
					unit_id: u.id,
					requirement: u.refCode,
					scope: u.scopeName,
					proposed_exclusion_reason: u.proposedExclusionReason
				};
			})
	);

	server.registerTool(
		'set_report_basis',
		{
			title: 'Set the report basis',
			description:
				"What the findings report states about the audit itself (ISO 19011 cl. 6.5): objective (why the audit is done and which decision it supports), exclusions (what was out of scope and why), independence (that nobody audited their own work), method (methods and how evidence was sampled), distribution (who may receive the report), classification (for example Confidential), verdict (page one: the overall verdict in one sentence) and conclusion (the conformity opinion and what happens next). Only the fields given change; an empty text clears one. What you write is proposed: the lead auditor accepts or rejects each field on Home, For the report, and it never replaces their own text until they accept. For the classification, use the auditee's own scheme when its internal requirements define one (list_internal_requirements), citing the rule codes; else Confidential. Ask the auditor for what you cannot read from the documents.",
			inputSchema: z.object({
				engagement_id: engagementId,
				objective: z.string().max(4000).optional(),
				exclusions: z.string().max(4000).optional(),
				independence: z.string().max(4000).optional(),
				method: z.string().max(4000).optional(),
				distribution: z.string().max(4000).optional(),
				classification: z.string().max(4000).optional(),
				verdict: z.string().max(4000).optional(),
				conclusion: z.string().max(4000).optional()
			})
		},
		({ engagement_id, ...fields }) =>
			run(() => {
				const e = engagement(engagement_id);
				const given = Object.fromEntries(
					Object.entries(fields)
						.filter(([, v]) => v !== undefined)
						.map(([k, v]) => [k, v || null])
				);
				return { report_basis: setReportBasis(app, actor, e.id, given).reportBasis };
			})
	);

	server.registerTool(
		'upsert_limitations',
		{
			title: 'Propose limitations',
			description:
				'Limitations of the audit: what could not be verified, and why (a document confirmed but not handed over, no tests run on site, a third party outside scope, evidence missing at the end of fieldwork). Each gets an L code. Give ref (L-n) to change one; without it a new one is made. Written by AI they are proposed until the auditor accepts them. Every finding with value na names at least one (propose_finding limitations).',
			inputSchema: z.object({
				engagement_id: engagementId,
				limitations: z
					.array(
						z.object({
							ref: z.string().optional(),
							text: z.string().min(1).max(2000),
							reason: z.string().max(2000).optional()
						})
					)
					.min(1)
					.max(50)
			})
		},
		({ engagement_id, limitations }) =>
			run(() => {
				const e = engagement(engagement_id);
				const out = app.sqlite.transaction(() =>
					limitations.map((l) => {
						if (l.ref) {
							const old = resolveLimitation(app, e.id, l.ref);
							return updateLimitation(app, actor, e.id, old.id, old.version, {
								text: l.text,
								reason: l.reason ?? null
							});
						}
						return addLimitation(app, actor, e.id, { text: l.text, reason: l.reason ?? null });
					})
				)();
				return {
					limitations: out.map((l) => ({ id: l.id, ref: l.refCode, text: l.text, proposed: l.proposed }))
				};
			})
	);

	server.registerTool(
		'list_cap_responses',
		{
			title: 'List the corrective action plan',
			description:
				'The approved non-conformities the auditee answers in the corrective action plan (#166), by F code, with the requirement, the statement, and the answer recorded so far: accepted or disputed, correction, root cause, corrective action, owner, due date, and for a disputed one whether the grade was upheld or changed.',
			inputSchema: z.object({ engagement_id: engagementId }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id }) =>
			run(() => {
				const e = engagement(engagement_id);
				const cards = new Map(unitCards(app, e.id).map((c) => [c.unitId, c]));
				const answers = new Map(listResponses(app, e.id).map((r) => [r.findingId, r]));
				return {
					nonconformities: answerable(app, e.id).map((f) => {
						const c = cards.get(f.unitId);
						const r = answers.get(f.id);
						return {
							finding: f.refCode,
							grade: f.value?.label,
							requirement: c ? `${c.sourceCode}:${c.refCode} ${c.title}` : null,
							statement: f.statement ?? f.rationale,
							answer: r
								? {
										id: r.id,
										decision: r.decision,
										dispute_reason: r.disputeReason,
										correction: r.correction,
										root_cause: r.rootCause,
										action: r.action,
										owner: r.owner,
										due_date: r.dueDate,
										dispute_outcome: r.disputeOutcome,
										...(r.proposed ? { proposed: true } : {})
									}
								: null
						};
					})
				};
			})
	);

	server.registerTool(
		'upsert_cap_responses',
		{
			title: "Record the auditee's answers",
			description:
				"The auditee's answers to non-conformities, as their corrective action plan says them (#166), by F code: accepted or disputed (with the reason), correction, root cause, corrective action, owner and due date (YYYY-MM-DD). Write them as the auditee did, without improving them. Written by AI they are proposed until the auditor accepts them. Whether a disputed grade stands is the auditor's decision, in the app.",
			inputSchema: z.object({
				engagement_id: engagementId,
				answers: z
					.array(
						z.object({
							finding: z.string().min(1),
							decision: z.enum(['accepted', 'disputed']),
							dispute_reason: z.string().max(4000).optional(),
							correction: z.string().max(4000).optional(),
							root_cause: z.string().max(4000).optional(),
							action: z.string().max(4000).optional(),
							owner: z.string().max(4000).optional(),
							due_date: z.string().optional(),
							received_on: z.string().optional(),
							source_artifact_id: z.string().optional()
						})
					)
					.min(1)
					.max(100)
			})
		},
		({ engagement_id, answers }) =>
			run(() => {
				const e = engagement(engagement_id);
				const open = new Set(answerable(app, e.id).map((f) => f.id));
				const out = app.sqlite.transaction(() =>
					answers.map(({ finding, ...a }) => {
						const f = resolveFinding(app, e.id, finding);
						if (!open.has(f.id))
							throw new ValidationError(
								`${finding} is not an approved non-conformity; only those are answered.`
							);
						const r = recordResponse(app, actor, e.id, f.id, a);
						return { finding: f.refCode, decision: r.decision, proposed: r.proposed };
					})
				)();
				return { answers: out };
			})
	);

	server.registerTool(
		'render_findings_report',
		{
			title: 'Render the findings report',
			description:
				"The audit report in ten parts (cover and document control, executive summary, objective and scope, method and team with the grading scale, limitations, results per requirement, findings register, corrective action plan, conclusion, annexes) from the assurance-review template, in the report language. Only approved findings, unless include_drafts, which marks the report DRAFT. format markdown returns text and the six checks before sending (with what fails); docx, pdf or html saves it with the engagement's documents; html is one self-contained file with an overview and every finding, requirement, evidence and limitation linked (#238).",
			inputSchema: z.object({
				engagement_id: engagementId,
				include_drafts: z.boolean().optional(),
				format: z.enum(['markdown', 'docx', 'pdf', 'html']).optional()
			})
		},
		({ engagement_id, include_drafts, format }) =>
			runAsync(async () => {
				const e = engagement(engagement_id);
				const options = { includeDrafts: include_drafts ?? false };
				if (!format || format === 'markdown') {
					const r = buildFindingsReport(app, e.id, options);
					// The six checks before it goes out (#165), each with what fails.
					const checks = reportChecks(app, e.id, options).map((c) => ({
						check: c.label,
						ok: c.ok,
						problems: c.problems
					}));
					return { markdown: r.markdown, approved: r.approved, drafts: r.drafts, units: r.units, checks };
				}
				const a = await exportFindingsReport(app, actor, loadConfig().filesDir, e.id, format, options);
				return { artifact_id: a.id, filename: a.filename };
			})
	);
}

/** The units around one, for get_assessment_unit: what its finding must not retell. */
function related(r: { parent: RelatedUnit | null; children: RelatedUnit[]; sameEvidence: RelatedUnit[] }) {
	const short = (u: RelatedUnit) => ({
		unit_id: u.unitId,
		ref: u.refCode,
		title: u.title,
		finding: u.finding && {
			ref: u.finding.refCode,
			value: u.finding.value,
			status: u.finding.status,
			statement: u.finding.statement
		}
	});
	return {
		heading: r.parent && short(r.parent),
		sub_requirements: r.children.map(short),
		same_evidence: r.sameEvidence.map(short)
	};
}
