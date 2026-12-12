import type { McpServer } from '@modelcontextprotocol/server';
import { listLimitations } from '#lib/domain/limitations.ts';
import { z } from 'zod';
import type { AppDatabase } from '#lib/db/client.ts';
import {
	addMentionedDocument,
	ARTIFACT_KINDS,
	getArtifact,
	getArtifactText,
	likelyEarlierVersions,
	listArtifacts,
	receiveMentionedText,
	registerTextArtifact
} from '#lib/domain/artifacts.ts';
import { recheckComparison, registerNewTextVersion } from '#lib/domain/document-versions.ts';
import { capacity } from '#lib/domain/plan-inputs.ts';
import { recordSoa, soaCheck } from '#lib/domain/soa.ts';
import {
	getEngagement,
	listEngagements,
	listMembers,
	listScopes,
	type Engagement
} from '#lib/domain/engagements.ts';
import { NotFoundError, ValidationError } from '#lib/domain/errors.ts';
import { assertAiAllowed, assertCanReadRequirement } from '#lib/domain/guards.ts';
import {
	addInternal,
	carryOverCandidates,
	getInternal,
	listInternal,
	proposeRecheck,
	setImplements,
	updateInternal
} from '#lib/domain/internal.ts';
import {
	assertSourceRole,
	listSources,
	requirementIdsFor,
	resolveRequirementRef
} from '#lib/domain/library.ts';
import { engagementOverview } from '#lib/domain/overview.ts';
import { documentFindings, proposeRecognition } from '#lib/domain/recognition.ts';
import { addPerson, listPeople, updatePerson, type PersonInput } from '#lib/domain/people.ts';
import {
	addRisk,
	criticalityOf,
	listRisks,
	RISK_LEVELS,
	RISK_ORIGINS,
	updateRisk
} from '#lib/domain/risks.ts';
import {
	addScope,
	countUnits,
	deselectRequirements,
	listSelected,
	removeScope,
	selectRequirements,
	setCriticality,
	setScopeHandling,
	setScopeMode,
	unitsInScope,
	updateScope,
	upgradePin
} from '#lib/domain/selection.ts';
import type { Actor } from '#lib/domain/write.ts';
import { loadConfig } from '#lib/server/config.ts';

type Run = (fn: () => unknown) => import('@modelcontextprotocol/server').CallToolResult;

const engagementId = z.string().min(1).describe('Engagement id from list_engagements.');
const reqRef = z
	.string()
	.min(1)
	.describe(
		'Requirement id, "<source code>:<reference>" such as "nis2:Art. 21(2)(b)", or within an engagement the bare reference such as "A.8.23" when it names one selected requirement. A provision inside a requirement that covers several ("4" in "3, 4, 5") finds that requirement. Take references from list_source_requirements; never guess one.'
	);

/**
 * Set-up and artifact tools (#43). Every tool works inside one engagement: it refuses when AI is
 * switched off there, and reads only that engagement's auditee's internal requirements.
 */
export function registerSetupTools(server: McpServer, app: AppDatabase, actor: Actor, run: Run) {
	/** The engagement, after checking AI may work on it. */
	const engagement = (id: string): Engagement => {
		const e = getEngagement(app, id);
		assertAiAllowed(e, actor);
		return e;
	};
	/** A requirement reference readable from this engagement (external, or this auditee's internal). */
	const requirement = (e: Engagement, ref: string) => {
		const id = resolveRequirementRef(app, ref, { engagementId: e.id });
		assertCanReadRequirement(app, id, { auditeeId: e.auditeeId });
		return id;
	};
	const scopeIds = (e: Engagement, names: string[] | undefined) => {
		const scopes = listScopes(app, e.id);
		return (names ?? []).map((n) => {
			const s = scopes.find((x) => x.id === n || x.name.toLowerCase() === n.toLowerCase());
			if (!s) throw new ValidationError(`No scope "${n}" in this engagement.`);
			return s.id;
		});
	};

	// ---- Orientation

	server.registerTool(
		'list_engagements',
		{
			title: 'List engagements',
			description:
				'Engagements the auditor can work on, with ids, auditee, dates, plan status and whether AI may work on them. Start here.',
			annotations: { readOnlyHint: true }
		},
		() =>
			run(() => ({
				engagements: listEngagements(app).map((e) => ({
					id: e.id,
					name: e.name,
					auditee: e.auditeeName,
					start_date: e.startDate,
					end_date: e.endDate,
					plan_status: e.planStatus,
					ai_allowed: e.aiAllowed
				}))
			}))
	);

	server.registerTool(
		'get_engagement_overview',
		{
			title: 'Engagement overview',
			description:
				'One engagement: the audit path (five steps, each with its substeps in order, done/next and one fact each), what the documents hold for later steps (registers, SoA, external rules referred to, sites), counts, scopes, selected requirements with criticality, roles, risks and documents. Use it to see what is missing next.',
			inputSchema: z.object({ engagement_id: engagementId }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id }) =>
			run(() => {
				const e = engagement(engagement_id);
				const o = engagementOverview(app, e.id);
				const crit = criticalityOf(app, e.id);
				return {
					engagement: {
						id: e.id,
						name: e.name,
						auditee: { id: e.auditeeId, name: e.auditeeName },
						start_date: e.startDate,
						end_date: e.endDate,
						working_language: e.workingLanguage,
						report_language: e.reportLanguage,
						scope_mode: e.scopeMode,
						plan_status: e.planStatus,
						carry_over_internal: e.carryOverInternal,
						// Null until the auditor answered the planning questions (set_planning_inputs).
						planning_inputs: e.planInputs
							? { ...e.planInputs, meetings_that_fit: capacity(e.planInputs).meetingsThatFit }
							: null,
						// What the report states about the audit itself (#162): set with set_report_basis.
						report_basis: e.reportBasis,
						version: e.version
					},
					// Who audits and signs (#245): the reports' authors, team and sign-off. Changed in the app only.
					team: listMembers(app, e.id).map((m) => ({ name: m.name, role: m.role })),
					// What could not be verified, and why (#162): every Not verified finding names one.
					limitations: listLimitations(app, e.id).map((l) => ({
						id: l.id,
						ref: l.refCode,
						text: l.text,
						reason: l.reason,
						...(l.proposed ? { proposed: true } : {})
					})),
					// The audit path (#115): five steps, each with its substeps in the order the work is done.
					path: o.path.steps.map((st) => ({
						step: st.number,
						title: st.title,
						state: st.state,
						substeps: st.subs.map((x) => ({
							number: x.number,
							key: x.key,
							title: x.title,
							state: x.state,
							fact: x.fact,
							screen: x.screen
						}))
					})),
					next: o.current ? `${o.current.number} ${o.current.title}` : 'Every substep is done',
					documents_found: documentFindings(app, e.id),
					counts: o.counts,
					scopes: listScopes(app, e.id).map((s) => ({
						id: s.id,
						name: s.name,
						units: unitsInScope(app, s.id)
					})),
					requirements: listSelected(app, e.id).map((s) => ({
						id: s.requirementId,
						ref: `${s.sourceCode}:${s.refCode}`,
						title: s.pinned.title,
						pinned_version: s.pinned.version,
						newer_version: s.newerVersion,
						scope_handling: s.scopeHandling,
						criticality: crit.get(s.requirementId)?.level,
						criticality_from: crit.get(s.requirementId)?.from
					})),
					people: listPeople(app, e.auditeeId).map((p) => ({
						id: p.id,
						role: p.role,
						name: p.name,
						unit: p.unit,
						status: p.status
					})),
					risks: listRisks(app, e.id).map((r) => ({
						id: r.id,
						title: r.title,
						level: r.level,
						requirements: r.requirementIds.length,
						...(r.proposed ? { proposed: true } : {})
					})),
					documents: listArtifacts(app, e.id).map((a) => ({
						id: a.id,
						title: a.displayName,
						state: a.state,
						text: a.textStatus
					}))
				};
			})
	);

	// ---- Set-up

	server.registerTool(
		'select_requirements',
		{
			title: 'Select requirements',
			description:
				'Select requirements for the engagement (pinned at the current library version) and/or deselect others. Selecting a parent does not select its children: list each one, or use select_source. Assessment units are regenerated.',
			inputSchema: z.object({
				engagement_id: engagementId,
				select: z.array(reqRef).max(500).optional(),
				select_source: z
					.object({
						source: z.string().min(1).describe('Source code, for example "nis2".'),
						role: z
							.string()
							.optional()
							.describe(
								"A key of the source's roles (get_requirement shows them as applies_to): only the requirements that apply to it, plus those for all roles."
							)
					})
					.optional()
					.describe('Select every requirement of a published source, or every one for a role of it.'),
				deselect: z.array(reqRef).max(500).optional()
			})
		},
		({ engagement_id, select, select_source, deselect }) =>
			run(() => {
				const e = engagement(engagement_id);
				return app.sqlite.transaction(() => {
					const ids = (select ?? []).map((r) => requirement(e, r));
					if (select_source) {
						const src = listSources(app).find((x) => x.code === select_source.source.toLowerCase());
						if (!src) throw new NotFoundError(`No published source ${select_source.source}.`);
						const role = select_source.role ? assertSourceRole(src, select_source.role) : null;
						ids.push(...requirementIdsFor(app, src.id, role));
					}
					const sel = ids.length ? selectRequirements(app, actor, e.id, ids) : { selected: 0, already: 0 };
					const de = deselect?.length
						? deselectRequirements(
								app,
								actor,
								e.id,
								deselect.map((r) => requirement(e, r))
							)
						: { removed: 0 };
					return { ...sel, deselected: de.removed, assessment_units: countUnits(app, e.id) };
				})();
			})
	);

	server.registerTool(
		'upsert_scopes',
		{
			title: 'Create or update scopes',
			description:
				'Set single or multiple scope mode, and add, rename or drop scopes (matched by id or name). Dropping a scope that has assessment units needs confirm_units_lost: true. There is always at least one scope.',
			inputSchema: z.object({
				engagement_id: engagementId,
				mode: z.enum(['single', 'multiple']).optional(),
				scopes: z
					.array(
						z.object({
							id: z.string().optional(),
							name: z.string().min(1).describe('New name, or the name to match when no id is given.'),
							description: z.string().nullable().optional(),
							drop: z.boolean().optional().describe('Take this scope out of the engagement.'),
							confirm_units_lost: z.boolean().optional()
						})
					)
					.max(50)
					.optional()
			})
		},
		({ engagement_id, mode, scopes }) =>
			run(() => {
				const e = engagement(engagement_id);
				return app.sqlite.transaction(() => {
					if (mode && mode !== e.scopeMode) setScopeMode(app, actor, e.id, e.version, mode);
					const results = (scopes ?? []).map((s) => {
						const existing = listScopes(app, e.id).find((x) =>
							s.id ? x.id === s.id : x.name.toLowerCase() === s.name.toLowerCase()
						);
						if (s.drop) {
							if (!existing) throw new NotFoundError(`No scope ${s.id ?? s.name}.`);
							const units = unitsInScope(app, existing.id);
							if (units && !s.confirm_units_lost)
								throw new ValidationError(
									`Scope ${existing.name} has ${units} assessment units; ask the auditor, then pass confirm_units_lost: true.`
								);
							removeScope(app, actor, existing.id, existing.version);
							return { id: existing.id, name: existing.name, status: 'dropped' };
						}
						if (existing) {
							const res = updateScope(app, actor, existing.id, existing.version, {
								name: s.name,
								...(s.description !== undefined ? { description: s.description } : {})
							});
							return { id: existing.id, name: s.name, status: res.changed ? 'updated' : 'unchanged' };
						}
						const row = addScope(app, actor, e.id, { name: s.name, description: s.description ?? null });
						return { id: String(row.id), name: s.name, status: 'created' };
					});
					return {
						mode: getEngagement(app, e.id).scopeMode,
						scopes: results,
						assessment_units: countUnits(app, e.id)
					};
				})();
			})
	);

	// Criticality and the library version of a selected requirement (#252), as on Set-up, Requirements.
	server.registerTool(
		'set_requirement_criticality',
		{
			title: 'Set the criticality of selected requirements',
			description:
				'Override the criticality (high, medium, low) of selected requirements, or clear it (null) to take it from the linked risks again. Criticality decides how much evidence a requirement needs and is shown with each one; give the reason in your summary. A versioned change the auditor can revert.',
			inputSchema: z.object({
				engagement_id: engagementId,
				items: z
					.array(z.object({ requirement: reqRef, criticality: z.enum(['high', 'medium', 'low']).nullable() }))
					.min(1)
					.max(500)
			})
		},
		({ engagement_id, items }) =>
			run(() => {
				const e = engagement(engagement_id);
				app.sqlite.transaction(() => {
					for (const i of items)
						setCriticality(app, actor, e.id, requirement(e, i.requirement), i.criticality);
				})();
				const crit = criticalityOf(app, e.id);
				return {
					requirements: items.map((i) => {
						const id = requirement(e, i.requirement);
						const c = crit.get(id);
						return { requirement: i.requirement, criticality: c?.level, from: c?.from };
					})
				};
			})
	);

	server.registerTool(
		'upgrade_requirement_version',
		{
			title: 'Use the newer library version of selected requirements',
			description:
				'A selected requirement is pinned at the library version it had when selected. When the library has a newer confirmed version, move the pin to it (as Set-up, Requirements offers). Its findings stay; say in your summary what changed in the wording. Refused while the newer version is still a proposed library change.',
			inputSchema: z.object({ engagement_id: engagementId, requirements: z.array(reqRef).min(1).max(500) })
		},
		({ engagement_id, requirements }) =>
			run(() => {
				const e = engagement(engagement_id);
				app.sqlite.transaction(() => {
					for (const r of requirements) upgradePin(app, actor, e.id, requirement(e, r));
				})();
				const pinned = new Map(listSelected(app, e.id).map((x) => [x.requirementId, x.pinned.version]));
				return {
					requirements: requirements.map((r) => ({
						requirement: r,
						pinned_version: pinned.get(requirement(e, r))
					}))
				};
			})
	);

	server.registerTool(
		'list_carry_over_candidates',
		{
			title: "List internal requirements from the auditee's earlier engagements",
			description:
				"The confirmed internal requirements of this auditee from its other engagements: what carrying over would bring into this one. Switching carry-over on is the auditor's decision (Set-up, Documents); recommend it in your summary when these still apply. Never another auditee's.",
			inputSchema: z.object({ engagement_id: engagementId })
		},
		({ engagement_id }) =>
			run(() => {
				const e = engagement(engagement_id);
				return {
					carry_over_on: e.carryOverInternal,
					candidates: carryOverCandidates(app, e.id).map((r) => ({
						id: r.id,
						ref: r.refCode,
						title: r.title,
						source: r.sourceTitle
					}))
				};
			})
	);

	server.registerTool(
		'set_scope_handling',
		{
			title: 'Set scope handling',
			description:
				'Per selected requirement: common (one finding for all scopes) or per_scope (a finding per scope). Only matters with multiple scopes. Assessment units are regenerated; existing units are kept.',
			inputSchema: z.object({
				engagement_id: engagementId,
				items: z
					.array(z.object({ requirement: reqRef, handling: z.enum(['common', 'per_scope']) }))
					.min(1)
					.max(500)
			})
		},
		({ engagement_id, items }) =>
			run(() => {
				const e = engagement(engagement_id);
				const res = setScopeHandling(
					app,
					actor,
					e.id,
					items.map((i) => ({ requirementId: requirement(e, i.requirement), scopeHandling: i.handling }))
				);
				return { ...res, assessment_units: countUnits(app, e.id) };
			})
	);

	server.registerTool(
		'upsert_people',
		{
			title: 'Propose roles',
			description:
				"Add or update the auditee's roles (people to engage with). Role is required; name, email and unit are optional. Matched by id, else by role. Everything written is proposed for the auditor to accept. Give the source document and section a role was found in.",
			inputSchema: z.object({
				engagement_id: engagementId,
				people: z
					.array(
						z.object({
							id: z.string().optional(),
							role: z.string().min(1),
							name: z.string().nullable().optional(),
							email: z.string().nullable().optional(),
							unit: z.string().nullable().optional(),
							responsibilities: z.array(z.string()).optional(),
							source_document: z.string().nullable().optional(),
							source_section: z.string().nullable().optional()
						})
					)
					.min(1)
					.max(100)
			})
		},
		({ engagement_id, people }) =>
			run(() => {
				const e = engagement(engagement_id);
				return {
					people: app.sqlite.transaction(() =>
						people.map((p) => {
							const existing = listPeople(app, e.auditeeId).find((x) =>
								p.id ? x.id === p.id : x.role.toLowerCase() === p.role.toLowerCase()
							);
							if (p.id && !existing) throw new NotFoundError(`No role ${p.id} for this auditee.`);
							const { id: _id, ...rest } = p;
							const input = Object.fromEntries(
								Object.entries(rest).filter(([, v]) => v !== undefined)
							) as unknown as PersonInput;
							// Matched by role: keep the role as the auditor wrote it.
							if (existing && existing.role.toLowerCase() === p.role.toLowerCase())
								input.role = existing.role;
							const person = existing
								? updatePerson(app, actor, existing.id, existing.version, input)
								: addPerson(app, actor, e.auditeeId, input);
							return { id: person.id, role: person.role, status: person.status, created: !existing };
						})
					)()
				};
			})
	);

	server.registerTool(
		'upsert_risks',
		{
			title: 'Create or update risks',
			description:
				"Add or update risks, matched by id, else by title. Each risk has a level (high, medium, low), an origin (auditee_register for risks from the auditee's register, research for a current risk you found by research that the register lacks, with its sources in the description; auditor for your own view) and the selected requirements it affects; optional scopes by name or id. Risks you write are proposed until the auditor accepts them; an accepted risk's level becomes the default criticality of the requirements it affects (the highest one wins).",
			inputSchema: z.object({
				engagement_id: engagementId,
				risks: z
					.array(
						z.object({
							id: z.string().optional(),
							title: z.string().min(1),
							description: z.string().nullable().optional(),
							level: z.enum(RISK_LEVELS).optional(),
							origin: z.enum(RISK_ORIGINS).optional(),
							requirements: z.array(reqRef).optional(),
							scopes: z.array(z.string()).optional()
						})
					)
					.min(1)
					.max(100)
			})
		},
		({ engagement_id, risks }) =>
			run(() => {
				const e = engagement(engagement_id);
				return {
					risks: app.sqlite.transaction(() =>
						risks.map((r) => {
							const existing = listRisks(app, e.id).find((x) =>
								r.id ? x.id === r.id : x.title.toLowerCase() === r.title.toLowerCase()
							);
							if (r.id && !existing) throw new NotFoundError(`No risk ${r.id} in this engagement.`);
							const input = {
								title: r.title,
								...(r.description !== undefined ? { description: r.description } : {}),
								...(r.level ? { level: r.level } : {}),
								...(r.origin ? { origin: r.origin } : {}),
								...(r.requirements ? { requirement_ids: r.requirements.map((x) => requirement(e, x)) } : {}),
								...(r.scopes ? { scope_ids: scopeIds(e, r.scopes) } : {})
							};
							const risk = existing
								? updateRisk(app, actor, existing.id, existing.version, input)
								: addRisk(app, actor, e.id, input);
							return {
								id: risk.id,
								title: risk.title,
								level: risk.level,
								created: !existing,
								...(risk.proposed ? { proposed: true } : {})
							};
						})
					)()
				};
			})
	);

	// ---- Artifacts

	server.registerTool(
		'list_artifacts',
		{
			title: 'List documents',
			description:
				"The engagement's documents and other artifacts with ids, kind (null when not set), proposed_kind (recognised, waiting for the auditor), what recognition noted, state (received or mentioned) and whether their text could be read. A document with replaced_by set is an earlier version; read the newer one. looks_like_new_version_of names an earlier document a file probably replaces (same name once versions and dates are left out, different content): the auditor confirms it in the app. Documents with an event_id were captured at a meeting.",
			inputSchema: z.object({ engagement_id: engagementId }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id }) =>
			run(() => {
				const id = engagement(engagement_id).id;
				const earlier = likelyEarlierVersions(app, id);
				return {
					artifacts: listArtifacts(app, id).map((a) => ({
						id: a.id,
						// The evidence register ID (#163) reports and statements cite: DOC-nn or SYS-nn.
						evidence_id: a.registerCode,
						title: a.displayName,
						filename: a.filename,
						kind: a.kind,
						proposed_kind: a.proposedKind,
						recognition: a.recognition,
						event_id: a.eventId,
						state: a.state,
						text: a.textStatus,
						text_length: a.textLength,
						version_label: a.versionLabel,
						approval_date: a.approvalDate,
						language: a.language,
						replaces: a.supersedesId,
						replaced_by: a.replacedBy?.id ?? null,
						looks_like_new_version_of: earlier.has(a.id)
							? { id: earlier.get(a.id)!.id, title: earlier.get(a.id)!.displayName }
							: null
					}))
				};
			})
	);

	server.registerTool(
		'recognise_documents',
		{
			title: 'Recognise documents',
			description: `Propose each document's kind and note what it holds for later steps. kind is one of: ${ARTIFACT_KINDS.join(', ')}. Use risk_register, incident_register, nonconformity_register and statement_of_applicability for those registers; evidence for screenshots, exports and similar proof; record for other records. The kind is stored as proposed until the auditor confirms it; a kind equal to the one already set confirms nothing and changes nothing. references: the external laws, regulations and standards the document says the auditee follows, as written (title), with the library source code when search_requirements finds it (source). sites: the sites, locations or organisational units the document names that could be audit scopes. reason: one line on why this kind.`,
			inputSchema: z.object({
				engagement_id: engagementId,
				documents: z
					.array(
						z.object({
							artifact_id: z.string().min(1),
							kind: z.enum(ARTIFACT_KINDS).nullable().optional(),
							reason: z.string().max(300).nullable().optional(),
							references: z
								.array(z.object({ title: z.string().min(1), source: z.string().nullable().optional() }))
								.max(30)
								.optional(),
							sites: z.array(z.string().min(1)).max(30).optional()
						})
					)
					.min(1)
					.max(200)
			})
		},
		({ engagement_id, documents }) =>
			run(() => {
				const e = engagement(engagement_id);
				const r = proposeRecognition(app, actor, e.id, documents);
				return {
					...r,
					next: 'The auditor confirms each kind on Set-up, Documents. Documents found there are reused on Risks and Requirements.'
				};
			})
	);

	server.registerTool(
		'get_artifact_text',
		{
			title: 'Read document text',
			description:
				'Read a document\'s extracted text in pages. Each page has a locator ("p. 3" for PDFs, otherwise a character range) to cite. Continue with offset = next_offset until it is null.',
			inputSchema: z.object({
				engagement_id: engagementId,
				artifact_id: z.string().min(1),
				offset: z.number().int().min(0).optional(),
				max_chars: z.number().int().min(500).max(20000).optional()
			}),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id, artifact_id, offset, max_chars }) =>
			run(() => {
				const e = engagement(engagement_id);
				if (!listArtifacts(app, e.id).some((a) => a.id === artifact_id))
					throw new NotFoundError('Document not found in this engagement.');
				const page = getArtifactText(app, artifact_id, offset ?? 0, max_chars ?? 8000);
				return {
					artifact_id: page.artifactId,
					title: page.title,
					locator: page.locator,
					offset: page.offset,
					next_offset: page.nextOffset,
					total_length: page.totalLength,
					text: page.text
				};
			})
	);

	server.registerTool(
		'register_artifact',
		{
			title: 'Register an artifact',
			description:
				'Store text as an artifact of the engagement: an interview transcript, meeting notes, or a document fetched from another system. With mentioned: true and no text, record a document that was named but not received yet; with receives and text, give a mentioned document its text when it arrives. With replaces, the text is a new version of that document: the old one stays, marked as replaced.',
			inputSchema: z.object({
				engagement_id: engagementId,
				title: z.string().min(1),
				text: z.string().max(2_000_000).optional(),
				mentioned: z.boolean().optional(),
				kind: z.enum(ARTIFACT_KINDS).optional(),
				language: z.string().optional(),
				received_from: z.string().optional().describe('Who or which system it came from.'),
				filename: z.string().optional(),
				receives: z
					.string()
					.optional()
					.describe(
						'Id of a mentioned document (state mentioned) this text is, now that it has arrived (#137): that document becomes received with the text.'
					),
				replaces: z
					.string()
					.optional()
					.describe(
						'Id of the document this text is a new version of: from list_artifacts, or, for a document of an earlier engagement whose internal requirements are carried over, the document id list_internal_requirements gives.'
					)
			})
		},
		({
			engagement_id,
			title,
			text,
			mentioned,
			kind,
			language,
			received_from,
			filename,
			receives,
			replaces
		}) =>
			run(() => {
				const e = engagement(engagement_id);
				if (receives) {
					const a = receiveMentionedText(app, actor, loadConfig().filesDir, e.id, receives, {
						text: text ?? '',
						receivedFrom: received_from ?? null
					});
					return { id: a.id, title: a.displayName, state: a.state, text: a.textStatus };
				}
				if (replaces && !mentioned) {
					const { artifact: a, recheck } = registerNewTextVersion(app, actor, loadConfig().filesDir, e.id, {
						title,
						text: text ?? '',
						kind: kind ?? null,
						language: language ?? null,
						receivedFrom: received_from ?? null,
						filename: filename ?? null,
						supersedesId: replaces
					});
					return {
						id: a.id,
						title: a.displayName,
						state: a.state,
						text: a.textStatus,
						replaces: a.supersedesId,
						internal_requirements: { unchanged: recheck.unchanged, needs_review: recheck.needsReview }
					};
				}
				const a = mentioned
					? addMentionedDocument(app, actor, e.id, title, { kind: kind ?? null })
					: registerTextArtifact(app, actor, loadConfig().filesDir, e.id, {
							title,
							text: text ?? '',
							kind: kind ?? null,
							language: language ?? null,
							receivedFrom: received_from ?? null,
							filename: filename ?? null
						});
				return { id: a.id, title: a.displayName, state: a.state, text: a.textStatus };
			})
	);

	// ---- Recheck after a new version (#76)

	server.registerTool(
		'compare_with_new_version',
		{
			title: 'Compare internal requirements with the new version',
			description:
				"The internal requirements that need review after a new version of their document: each one's old quote with the text around it in the previous version, and the closest passage of the new version with the text around it. Use it to decide, for each, whether the rule changed (propose an update with a quote from the new text) or is gone (propose removing it), with propose_recheck.",
			inputSchema: z.object({
				engagement_id: engagementId,
				artifact_id: z.string().optional().describe('Only the requirements of this new version.')
			}),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id, artifact_id }) =>
			run(() => ({
				requirements: recheckComparison(app, engagement(engagement_id).id, {
					artifactId: artifact_id
				}).map((r) => ({
					id: r.id,
					ref: r.ref,
					title: r.title,
					text: r.text,
					old_quote: r.quote,
					section: r.section,
					document: r.document,
					previous_document: r.previousDocument,
					previous_context: r.previousContext,
					closest_passage: r.closestPassage,
					closest_section: r.closestSection,
					new_context: r.newContext,
					proposal: r.proposal
				}))
			}))
	);

	server.registerTool(
		'propose_recheck',
		{
			title: 'Propose the outcome of a recheck',
			description:
				'For internal requirements that need review after a new version: propose an update (new title or text, and a quote copied exactly from the new version; the section follows the quote) or removal, each with a reason citing the new version. Stored as a proposal the auditor accepts or rejects. A quote not found in the new version is refused.',
			inputSchema: z.object({
				engagement_id: engagementId,
				items: z
					.array(
						z.object({
							ref: z.string().describe('INT-n from compare_with_new_version.'),
							action: z.enum(['update', 'remove']),
							reason: z.string().min(1).describe('Why, citing the new version (section, words).'),
							title: z.string().optional(),
							text: z.string().nullable().optional(),
							quote: z.string().optional().describe('Exact words from the new version.'),
							section: z.string().optional()
						})
					)
					.min(1)
					.max(100)
			})
		},
		({ engagement_id, items }) =>
			run(() => {
				const e = engagement(engagement_id);
				const own = new Map(
					listInternal(app, e.id)
						.filter((r) => !r.carriedOver)
						.map((r) => [r.refCode, r.id])
				);
				// One by one, so a refused item does not undo the others; refusals come back to correct.
				return {
					results: items.map((it) => {
						const id = own.get(it.ref);
						if (!id) return { ref: it.ref, ok: false, error: `No internal requirement ${it.ref} here.` };
						try {
							const r = proposeRecheck(app, actor, e.id, id, {
								action: it.action,
								reason: it.reason,
								...(it.title !== undefined ? { title: it.title } : {}),
								...(it.text !== undefined ? { text: it.text } : {}),
								...(it.quote !== undefined ? { quote: it.quote } : {}),
								...(it.section !== undefined ? { section: it.section } : {})
							});
							return { ref: r.refCode, ok: true, proposal: r.recheckProposal, section: r.section };
						} catch (err) {
							if (err instanceof ValidationError || err instanceof NotFoundError)
								return { ref: it.ref, ok: false, error: err.message };
							throw err;
						}
					})
				};
			})
	);

	// ---- Statement of Applicability (#81)

	server.registerTool(
		'record_soa',
		{
			title: 'Record the Statement of Applicability',
			description:
				"Record the lines of the auditee's Statement of Applicability (ISO/IEC 27001 or 27701), one per Annex control: whether it applies, the justification and the implementation status as written, and where in the document. Read the document with get_artifact_text first. The app then compares the SoA with the audit scope (get_soa_check); the auditor decides what to do with each conflict.",
			inputSchema: z.object({
				engagement_id: engagementId,
				artifact_id: z.string().min(1).describe('The SoA document (kind statement_of_applicability).'),
				entries: z
					.array(
						z.object({
							requirement: reqRef.describe('The control, for example "iso27001-2022:A.5.1".'),
							applicable: z.boolean(),
							justification: z.string().nullable().optional(),
							implementation: z
								.string()
								.nullable()
								.optional()
								.describe('Implementation status as the SoA states it, for example "Implemented".'),
							locator: z.string().nullable().optional().describe('Row, page or cell range.')
						})
					)
					.min(1)
					.max(200)
			})
		},
		({ engagement_id, artifact_id, entries }) =>
			run(() => {
				const e = engagement(engagement_id);
				const res = recordSoa(
					app,
					actor,
					e.id,
					artifact_id,
					entries.map((x) => ({
						requirementId: resolveRequirementRef(app, x.requirement, { engagementId: e.id }),
						applicable: x.applicable,
						justification: x.justification ?? null,
						implementation: x.implementation ?? null,
						locator: x.locator ?? null
					}))
				);
				const check = soaCheck(app, e.id);
				return { ...res, conflicts: check.conflicts.length };
			})
	);

	server.registerTool(
		'get_soa_check',
		{
			title: 'Check the scope against the SoA',
			description:
				"Compare the audit scope with the recorded Statement of Applicability: selected requirements the SoA excludes or does not list (conflicts, with the auditor's decision if any), and controls the SoA marks applicable that the audit leaves out. Only for ISO/IEC 27001 and 27701 requirements.",
			inputSchema: z.object({ engagement_id: engagementId }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id }) =>
			run(() => {
				const c = soaCheck(app, engagement(engagement_id).id);
				return {
					relevant: c.relevant,
					soa: c.soa,
					entries: c.entries,
					conflicts: c.conflicts.map((x) => ({
						requirement: `${x.sourceCode}:${x.refCode}`,
						title: x.title,
						kind: x.kind,
						justification: x.justification,
						kept_in_scope: x.kept ? (x.kept.note ?? true) : null
					})),
					applicable_not_in_scope: c.applicableNotInScope.map((x) => x.refCode)
				};
			})
	);

	// ---- Internal requirements

	server.registerTool(
		'list_internal_requirements',
		{
			title: 'List internal requirements',
			description:
				"The auditee's internal requirements in this engagement (and carried over ones), with what they implement and their status.",
			inputSchema: z.object({ engagement_id: engagementId }),
			annotations: { readOnlyHint: true }
		},
		({ engagement_id }) =>
			run(() => ({
				internal_requirements: listInternal(app, engagement(engagement_id).id).map((r) => ({
					id: r.id,
					ref: r.refCode,
					title: r.title,
					section: r.section,
					document: r.artifactId ? { id: r.artifactId, title: r.sourceTitle } : null,
					status: r.status,
					carried_over: r.carriedOver,
					implements: r.implements.map((l) => ({
						ref: `${l.other.sourceCode}:${l.other.refCode}`,
						coverage: l.coverage
					})),
					version: r.version
				}))
			}))
	);

	server.registerTool(
		'upsert_internal_requirements',
		{
			title: 'Propose internal requirements',
			description:
				"Propose requirements the auditee set for itself in one of its documents, each with a short quote in the original language, the section, and the external requirements it implements (coverage full or partial). Give ref (INT-n) to update one. Everything written is proposed for the auditor to accept. Never use another auditee's documents.",
			inputSchema: z.object({
				engagement_id: engagementId,
				artifact_id: z.string().optional().describe('The document they come from.'),
				requirements: z
					.array(
						z.object({
							ref: z.string().optional().describe('INT-n of an existing one to update.'),
							title: z.string().min(1).describe('Short statement of the rule.'),
							text: z.string().nullable().optional(),
							quote: z.string().nullable().optional(),
							section: z.string().nullable().optional(),
							language: z.string().optional(),
							implements: z
								.array(z.object({ requirement: reqRef, coverage: z.enum(['full', 'partial']) }))
								.optional()
						})
					)
					.min(1)
					.max(200)
			})
		},
		({ engagement_id, artifact_id, requirements }) =>
			run(() => {
				const e = engagement(engagement_id);
				if (
					artifact_id &&
					getArtifact(app, artifact_id) &&
					!listArtifacts(app, e.id).some((a) => a.id === artifact_id)
				)
					throw new NotFoundError('Document not found in this engagement.');
				return {
					internal_requirements: app.sqlite.transaction(() =>
						requirements.map((r) => {
							const implementsIds = (r.implements ?? []).map((l) => ({
								requirementId: requirement(e, l.requirement),
								coverage: l.coverage
							}));
							if (r.ref) {
								const existing = listInternal(app, e.id).find((x) => x.refCode === r.ref && !x.carriedOver);
								if (!existing)
									throw new NotFoundError(`No internal requirement ${r.ref} in this engagement.`);
								const patch = Object.fromEntries(
									Object.entries({
										title: r.title,
										text: r.text,
										quote: r.quote,
										section: r.section,
										language: r.language
									}).filter(([, v]) => v !== undefined)
								);
								updateInternal(app, actor, e.id, existing.id, existing.version, patch);
								for (const l of implementsIds) setImplements(app, actor, e.id, existing.id, l);
								const now = getInternal(app, e.id, existing.id);
								return { id: now.id, ref: now.refCode, status: now.status, created: false };
							}
							const created = addInternal(app, actor, e.id, {
								title: r.title,
								text: r.text ?? null,
								quote: r.quote ?? null,
								section: r.section ?? null,
								language: r.language ?? null,
								artifactId: artifact_id ?? null,
								implements: implementsIds
							});
							return { id: created.id, ref: created.refCode, status: created.status, created: true };
						})
					)()
				};
			})
	);
}
