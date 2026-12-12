import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { AppDatabase } from '#lib/db/client.ts';
import { AI_ACTIONS, resolveModel, webSearchFor, type AiAction } from '#lib/domain/ai-settings.ts';
import { getArtifact } from '#lib/domain/artifacts.ts';
import { documentFindings } from '#lib/domain/recognition.ts';
import { getEngagement } from '#lib/domain/engagements.ts';
import { gapsOf, hasGapProposal, listFindings, unitCard, unitCards } from '#lib/domain/findings.ts';
import { planningBrief } from '#lib/domain/plan-inputs.ts';
import { linkReceivedDocuments } from '#lib/domain/received-documents.ts';
import {
	DESCRIBE_PROMPT,
	describeImage,
	imageDataUrl,
	imagesToDescribe
} from '#lib/domain/image-descriptions.ts';
import { loadConfig } from '#lib/server/config.ts';
import { effectiveSkill, withoutFrontMatter } from '#lib/domain/skills.ts';
import { listSelected } from '#lib/domain/selection.ts';
import {
	addJobStep,
	createJob,
	finishJob,
	getJob,
	isCancelRequested,
	requestCancel,
	BASIS_DRAFTS,
	type Job,
	type JobContext
} from '#lib/domain/jobs.ts';
import { reportBasisTemplates } from '#lib/domain/report-basis.ts';
import { getUser } from '#lib/domain/users.ts';
import type { Actor } from '#lib/domain/write.ts';
import { createMcpServer } from '#lib/mcp/server.ts';
import { APP_VERSION } from '#lib/version.ts';
import {
	chat,
	LlmError,
	type CallUsage,
	type ChatMessage,
	type FetchLike,
	type Gateway,
	type ToolDefinition
} from './llm';
import { recordUsage } from '#lib/domain/ai-usage.ts';

/**
 * The in-app AI job runner. A job is an agent loop: the skill's instructions and the internal tool list
 * go to the model through the gateway, and each tool call it returns runs through the same MCP tools
 * (and so the same domain functions and guard rails) as an outside MCP client. Writes are made by the
 * user who pressed the button with the model as agent on channel `ai`, so they read "<model> on behalf
 * of <user>" and land as proposals.
 */

const MAX_TURNS = 30;
const MAX_TOOL_RESULT = 30_000;

/** The tools each action may use: reads it needs plus the proposal writes of its skill. */
export const ACTION_TOOLS: Record<AiAction, string[]> = {
	// Describing images is not an agent loop: each image goes to the model with the prompt (#119). Run for
	// an event, the images just described are then linked to its planned evidence (#124), with these tools.
	describe_images: ['get_event_status', 'get_artifact_text', 'link_evidence'],
	recognise_documents: [
		'get_engagement_overview',
		'list_artifacts',
		'get_artifact_text',
		'search_requirements',
		'recognise_documents'
	],
	derive_roles: ['get_engagement_overview', 'list_artifacts', 'get_artifact_text', 'upsert_people'],
	extract_internal: [
		'get_engagement_overview',
		'list_artifacts',
		'get_artifact_text',
		'list_internal_requirements',
		'upsert_internal_requirements',
		'search_requirements',
		'get_requirement'
	],
	recheck_internal: [
		'compare_with_new_version',
		'get_artifact_text',
		'list_internal_requirements',
		'propose_recheck'
	],
	extract_risks: [
		'get_engagement_overview',
		'list_artifacts',
		'get_artifact_text',
		'upsert_risks',
		'search_requirements',
		'get_requirement'
	],
	check_soa: [
		'get_engagement_overview',
		'list_artifacts',
		'get_artifact_text',
		'search_requirements',
		'record_soa',
		'get_soa_check'
	],
	draft_plan: [
		'get_engagement_overview',
		'get_coverage',
		'link_received_documents',
		'link_evidence',
		'get_artifact_text',
		'list_internal_requirements',
		'list_events',
		'upsert_events',
		'upsert_evidence_items',
		'list_artifacts',
		'search_requirements',
		'get_requirement'
	],
	process_event: [
		'get_event_status',
		'list_events',
		'list_artifacts',
		'get_artifact_text',
		'upsert_notes',
		'link_evidence',
		'propose_evidence_rewrite',
		'get_requirement'
	],
	// Any file captured at an event (#139): images described first, then documents recognised, rule
	// documents' internal requirements extracted with follow-up evidence drafted, and links proposed.
	process_files: [
		'get_event_status',
		'list_events',
		'list_artifacts',
		'get_artifact_text',
		'recognise_documents',
		'search_requirements',
		'get_requirement',
		'list_internal_requirements',
		'upsert_internal_requirements',
		'upsert_events',
		'upsert_evidence_items',
		'link_evidence'
	],
	clarify_evidence: [
		'get_event_status',
		'get_requirement',
		'list_internal_requirements',
		'list_artifacts',
		'get_artifact_text',
		'propose_evidence_rewrite'
	],
	propose_findings: [
		'list_assessment_units',
		'get_assessment_unit',
		'propose_finding',
		'upsert_limitations',
		'get_event_status',
		'list_artifacts',
		'get_artifact_text'
	],
	read_responses: ['list_cap_responses', 'list_artifacts', 'get_artifact_text', 'upsert_cap_responses'],
	review_responses: ['list_cap_responses', 'get_assessment_unit', 'add_comment'],
	write_report: [
		'get_engagement_overview',
		'list_assessment_units',
		'render_findings_report',
		'set_report_basis'
	],
	write_report_basis: [
		'get_engagement_overview',
		'list_events',
		'get_event_status',
		'list_internal_requirements',
		'list_artifacts',
		'get_artifact_text',
		'set_report_basis'
	],
	assess_evidence: [
		'get_event_status',
		'list_artifacts',
		'get_artifact_text',
		'get_requirement',
		'list_internal_requirements',
		'link_evidence',
		'propose_evidence_rewrite',
		'list_assessment_units',
		'get_assessment_unit'
	],
	suggest_closure: ['list_events', 'get_event_status', 'propose_evidence_rewrite'],
	complete_findings: [
		'get_engagement_overview',
		'get_assessment_unit',
		'list_artifacts',
		'get_artifact_text',
		'upsert_limitations',
		'propose_finding_completion'
	],
	library_roles: [
		'list_library_documents',
		'get_library_document_text',
		'upsert_sources',
		'list_library_proposals'
	],
	library_extract: [
		'list_library_documents',
		'get_library_document_text',
		'upsert_sources',
		'upsert_requirements',
		'list_library_proposals',
		'list_source_requirements',
		'search_requirements',
		'get_requirement'
	],
	library_mapping: [
		'list_source_requirements',
		'search_requirements',
		'get_requirement',
		'list_library_proposals',
		'link_requirements'
	]
};

/**
 * Keeps a finding on its own requirement (#208): the same fact, gap or limitation is written out once,
 * where it belongs, and the heading and siblings refer to it instead of retelling it.
 */
const FINDING_FOCUS =
	'Stay on the requirement: conclude only on its own wording, and cite only the evidence that bears on it. get_assessment_unit gives `related`: the heading it sits under, its sub-requirements and other units whose findings rely on the same evidence, each with its finding in short. Do not retell their facts, gaps or limitations: where one bears on this requirement, refer to that finding by its F code in a few words. When the same gap touches several requirements, write it out once, on the requirement whose wording it fails most directly, refer to it from the others, and share one limitation. For a heading whose obligations all sit in sub-requirements assessed here, do not assess them again: say in one sentence that it is concluded through them, naming their references, add only what the heading itself requires, and give the value they together support; if it requires nothing of its own, say in your summary that the auditor may exclude it from scope as covered by its sub-requirements. A Not verified sub-requirement does not hold its heading at Not verified: the gap stays on the sub-requirement, and the heading refers to it by F code. Name limitations by their L code, never by id.';

/** How much evidence is enough (#210): proportionate, and the auditor's own observation is not testimony. */
const ASSURANCE =
	"Reasonable assurance, not certainty: the evidence needed is proportionate to the requirement's criticality and risk, and a low-risk practice needs less than a high-risk control. What the auditor saw, examined or took part in is objective evidence, not testimony; what the auditee said counts once a record, a second person or the auditor's observation corroborates it. Weigh the auditor's notes on how they read the evidence, and follow that reading unless the evidence contradicts it. A gap in otherwise consistent evidence is not a reason to conclude nothing: conclude on what is shown, name the gap, and lower the confidence. Not verified (na) is for when nothing obtained can support a conclusion; missing evidence never makes a non-conformity.";

/**
 * The auditor's own instructions for one run (#237), after the task. A redraft words them itself (#212).
 * They steer the run; the rules, the tools and what is stored as proposed stay as they are.
 */
export function auditorInstructions(action: AiAction, ctx: JobContext): string {
	if (!ctx.instructions || (action === 'propose_findings' && ctx.redraft)) return '';
	return `\n\nThe auditor's instructions for this run, in their words: «${ctx.instructions}». Follow them where the evidence and the rules above allow; where they do not, keep to the evidence and the rules and say why in your summary. They never change that what you write waits for the auditor's review, never make missing evidence a non-conformity, and never call for tools you were not given.`;
}

/** What the button asks for, in words, with the ids the model needs. */
export function taskText(
	action: AiAction,
	ctx: JobContext,
	opts: {
		webSearch?: boolean;
		planningBrief?: string;
		described?: string[];
		unkinded?: string[];
		/** write_report_basis (#230): the fields to draft and the templates filled from the engagement. */
		basisBrief?: string;
	} = {}
): string {
	switch (action) {
		case 'describe_images':
			return ctx.event_id && opts.described?.length
				? `The images ${opts.described.join(', ')} captured at event ${ctx.event_id} were just described; their descriptions are their text. Read the event's planned evidence with get_event_status and each image's description with get_artifact_text. For each image, propose links with link_evidence to the planned evidence of this event it shows (one image can show several), with sufficiency and, as the locator, what part of the image shows it. Propose nothing for an image that shows none of them, and say so in your summary.`
				: 'Describe the images of the engagement that have no description yet.';
		case 'recognise_documents':
			return ctx.artifact_id
				? `Recognise document ${ctx.artifact_id}: read its first pages with get_artifact_text (for a spreadsheet, its sheet and column headings), then record with recognise_documents its kind, the external laws, regulations and standards it says the auditee follows (check each with search_requirements and give the library source code when it is there), and the sites or units it names.`
				: opts.unkinded && !opts.unkinded.length
					? 'Every document the Documents step counts already has a kind or a recognised one to confirm; record nothing and say so.'
					: `Recognise ${opts.unkinded ? `exactly these documents, the ones the Documents step counts as having no kind: ${opts.unkinded.join('; ')}` : "the auditee's documents that have no kind yet and none proposed (list_artifacts; leave out documents with an event_id)"}. For each, read its first pages with get_artifact_text (for a spreadsheet, its sheet and column headings) and decide its kind. Then record them with recognise_documents, a few at a time: the kind, a one-line reason, the external laws, regulations and standards each says the auditee follows (check each with search_requirements and give the library source code when it is there), and the sites or units it names. Say in your summary which documents you could not place.`;
		case 'derive_roles':
			return "Derive the auditee's roles from the engagement's documents. Read the documents, then propose each role with upsert_people, naming the source document and section it was found in.";
		case 'extract_internal':
			return ctx.artifact_id
				? `Extract the internal requirements from the document ${ctx.artifact_id}.${ctx.sections ? ` It is a new version; its internal requirements were already checked against it, and only these sections hold none yet: ${ctx.sections}. Extract from those sections only and leave the existing internal requirements as they are.` : ''} Propose them with upsert_internal_requirements (pass artifact_id) and map each to the engagement's selected requirements it implements, where that is clear.`
				: "Extract internal requirements from the auditee's documents that have not been analysed yet. Propose them with upsert_internal_requirements (pass artifact_id) and map each to the engagement's selected requirements it implements, where that is clear.";
		case 'recheck_internal':
			return `Recheck the internal requirements that need review after a new version of their document${ctx.artifact_id ? ` (the new version is document ${ctx.artifact_id}; pass it as artifact_id)` : ''}. Call compare_with_new_version, then decide for each requirement: the rule is still there in other words (propose an update with propose_recheck: a quote copied exactly from the new version, and a new title or text if the rule changed), or the new version no longer has it (propose removing it). Give each a reason citing the new version. Do not add new requirements here.`;
		case 'extract_risks': {
			const register = ctx.artifact_id
				? `Extract the risks from the auditee's risk register, document ${ctx.artifact_id}. Read all of it with get_artifact_text, then propose each risk with upsert_risks: origin auditee_register, the register's rating mapped to high, medium or low, its reference, owner and treatment in the description, and the engagement's selected requirements it affects where that is clear.`
				: "Find the auditee's risk register among the documents (kind risk_register) and extract its risks: read it with get_artifact_text, then propose each risk with upsert_risks (origin auditee_register, the rating mapped to high, medium or low, its reference, owner and treatment in the description, and the selected requirements it affects where that is clear).";
			const research = opts.webSearch
				? ' Then research: from the engagement overview and documents, work out who the auditee is (sector, country, size, the services and technology it depends on), search the web for threats, incidents, vulnerabilities and regulatory changes from the last 12 months that are relevant to such an organisation, and compare them with the register. Propose each relevant risk the register does not cover with origin research, a level, the selected requirements it affects, and in the description why it applies and its sources (title, URL and date). Do not repeat risks the register already has.'
				: ' Web search is not available in this run: skip researching current risks and say so in your summary.';
			return register + research;
		}
		case 'check_soa':
			return `Read the auditee's Statement of Applicability${ctx.artifact_id ? `, document ${ctx.artifact_id},` : ' (the document of kind statement_of_applicability)'} in full with get_artifact_text and record every Annex control it lists with record_soa: whether it is applicable, the justification and implementation status as written, and the row or page. Then call get_soa_check and summarise the conflicts with the audit scope. Do not change the audit scope: the auditor decides.`;
		case 'draft_plan':
			return `Draft the audit plan. Check coverage first, then propose events grouping the selected requirements (upsert_events) and the evidence to collect at each (upsert_evidence_items, with internal_requirements for the internal requirements an item tests), so that every requirement is covered. Fit the events into the fieldwork time below, with dates and start times.${opts.planningBrief ? `\n\n${opts.planningBrief}` : ''}`;
		case 'process_event':
			return `Process the materials of event ${ctx.event_id}. Read its status, notes and the documents captured for it, then propose evidence links with locators (link_evidence) and record any promises or issues you find as notes (upsert_notes). Then tick off what was received: for each planned evidence item still planned, promised or missing, where the notes show it was received, partly received or is missing and no document or screenshot shows it, propose that status with propose_evidence_rewrite (action status), citing the note's time and text.`;
		case 'process_files':
			if (ctx.artifact_id)
				return `Process file ${ctx.artifact_id} from Run, Inbox: it is not linked to planned evidence yet${ctx.event_id ? `; it was captured at event ${ctx.event_id}` : ' and belongs to no event'}. If it is an image, it was just described, so it has text to read. Read it with list_artifacts and get_artifact_text, then:
1. If it has no kind and none proposed, record its kind with recognise_documents (with a one-line reason and the external rules and sites it names).
2. If it is a rule document (policy, procedure, instruction or standard of the auditee) and list_internal_requirements shows none taken from it yet, extract its internal requirements with upsert_internal_requirements (pass artifact_id, the section and a quote copied exactly), mapped to the engagement's selected requirements they implement where that is clear, and draft follow-up planned evidence that tests them with upsert_evidence_items on an event titled "Follow-up" (list_events; draft it with upsert_events if there is none). If list_artifacts gives it looks_like_new_version_of, do not extract: name the earlier document in your summary.
3. Find the planned evidence it shows: list_events, then get_event_status for each event${ctx.event_id ? `, starting with event ${ctx.event_id}` : ''}, and propose links with link_evidence (locator and sufficiency) to every planned evidence item the file shows; one file can show several. Propose nothing where it shows none.
End with a short summary: what the file is, what you proposed, and what you skipped and why.`;
			return `Process the files captured at event ${ctx.event_id}; their images were just described, so every file has text to read. Read the event with get_event_status and its files with list_artifacts (those with event_id ${ctx.event_id}) and get_artifact_text. For each file, by what it is:
1. If it has no kind and none proposed, record its kind with recognise_documents (with a one-line reason and the external rules and sites it names).
2. If it is a rule document (policy, procedure, instruction or standard of the auditee) and list_internal_requirements shows none taken from it yet, extract its internal requirements with upsert_internal_requirements (pass artifact_id, the section and a quote copied exactly), mapped to the engagement's selected requirements they implement where that is clear. If list_artifacts gives it looks_like_new_version_of, or it otherwise looks like a newer version of a document the engagement already has, do not extract: say so in your summary, naming the earlier document, so the auditor confirms it with Make it the new version (the app then rechecks the internal requirements of the earlier version against it).
3. For the internal requirements you proposed, draft follow-up planned evidence that tests them with upsert_evidence_items (internal_requirements by INT code): one concrete thing to obtain per item, ${ctx.followup_event_id ? `on event ${ctx.followup_event_id}` : 'on a follow-up event: use one titled "Follow-up" if list_events has it, else draft one with upsert_events titled "Follow-up after <this event title>" with the same participants'}.
4. Propose links with link_evidence from each file to the planned evidence of this event it shows (one file can show several), with locator and sufficiency.
End with a summary per file: what it is, what you proposed (kind, how many internal requirements, follow-up items, links) and what you skipped and why.`;
		case 'clarify_evidence':
			return `Clarify planned evidence item ${ctx.evidence_item_id} of event ${ctx.event_id}: the auditor finds it unclear. Read the event with get_event_status, the item's requirements with get_requirement and the internal requirements it tests (list_internal_requirements), and look at the documents already linked or received where they help. Then make one proposal with propose_evidence_rewrite. If the item is something the auditee can show (a record, document, demonstration or answer), propose a rewrite: one concrete thing to obtain, worded so the auditee knows what to bring, with the requirements and internal requirements it really tests, and an explanation of what exactly to ask for, from whom, and what good evidence looks like. If it is not evidence to obtain (a question, task or reminder for the auditor), propose not_needed with a short note that keeps the point for the event. Write in the language of the item.`;
		case 'propose_findings':
			if (ctx.redraft && ctx.unit_ids)
				return `Redraft the findings of these assessment units from all their evidence: ${ctx.unit_ids.split(',').join(', ')}. The auditor has just added evidence for them, often after fieldwork: a document the auditee sent late, or a note of what the auditor saw or was told. For each unit: read it with get_assessment_unit (requirement, planned evidence with its status and links, the notes it rests on, suspected issues and the current finding, approved or not); read every linked document you need with get_artifact_text, above all the newest ones. Then call propose_finding once with the finding the evidence now supports: the value, a rationale that says what the evidence shows and why that value, a statement (the fact found, in one or two sentences a reader can verify, citing evidence IDs such as DOC-nn, ITV-nn, OBV-nn) for anything other than a conformity or Not verified, and the evidence relied on. Judge it afresh from all the evidence, as if no finding existed: do not hold on to the current value, least of all to na out of caution. The auditor added this evidence because they think it changes the conclusion: when it now gives a reasonable basis, move the value; when it does not, say exactly what is still missing. An approved finding stays as it is: your proposal waits beside it for the auditor to accept. ${ASSURANCE} A non-conformity rests on evidence that was obtained. Write in the language of the current rationale. Do not list the other units. ${FINDING_FOCUS}${ctx.instructions ? ` The auditor's instructions for this redraft, in their words: «${ctx.instructions}». Follow them where the evidence allows; where it does not, keep to the evidence and say why in your summary. They never make missing evidence a non-conformity.` : ''} End with a short summary per unit: what changed and what the auditor should check.`;
			if (ctx.unit_id && ctx.value_code)
				return `Reword the finding of assessment unit ${ctx.unit_id}: the auditor decided its value is "${ctx.value_code}" (${ctx.value_label}). Read the unit with get_assessment_unit (requirement, evidence, internal rules, suspected issues, and the current finding and rationale). Read every document linked to its evidence with get_artifact_text (each link gives its artifactId and evidence ID), above all notes, screenshots and files the auditor added for this decision: they are why the value changed, so weigh them and cite their evidence IDs (DOC-nn, SYS-nn). Then call propose_finding once, with value "${ctx.value_code}" exactly, a rationale rewritten to support that value, and the evidence relied on. Do not change the value or argue for another one: the auditor decided. An open suspected issue does not stop you here: say in the rationale how the evidence answers it, or why the auditor's value holds while it stays open. Keep the facts and citations of the current rationale that still hold and drop the reasoning that argues for a different value. For an observation or an opportunity for improvement, say why it is not a non-conformity; for a non-conformity, name the requirement that is not met and the obtained evidence that shows it. Write in the language of the current rationale. If the evidence is weak for this value, still write the rationale, and say plainly in your summary what is weak. ${FINDING_FOCUS}`;
			if (ctx.unit_ids)
				return `Propose a finding for each of these assessment units, which have none yet: ${ctx.unit_ids.split(',').join(', ')}. For each, read it with get_assessment_unit (and the evidence documents where you need them) and call propose_finding, with rationale citing the evidence. ${ASSURANCE} Do not list the other units: the app gives you the next ones in a new conversation. ${FINDING_FOCUS} End with a two-sentence summary of what you proposed and what the auditor should check.`;
			return ctx.unit_id
				? `Propose a finding for assessment unit ${ctx.unit_id}, with rationale citing the evidence. ${ASSURANCE} ${FINDING_FOCUS}`
				: `Propose a finding for each assessment unit that has none yet, with rationale citing the evidence. ${ASSURANCE} ${FINDING_FOCUS}`;
		case 'read_responses':
			return `Read the auditee's filled-in corrective action plan, document ${ctx.artifact_id}, with get_artifact_text, and the non-conformities they answer with list_cap_responses. For each non-conformity the document answers (matched by its F code), record the answer with upsert_cap_responses, passing source_artifact_id ${ctx.artifact_id}: accepted or disputed (with their reason), the correction, the root cause, the corrective action, the owner and the due date, each as the auditee wrote it, without improving it. Leave out what the document does not say. End with a short summary: which non-conformities were answered, which were not, and anything unclear (a missing owner or date, a root cause that only restates the finding).`;
		case 'review_responses':
			return `Review the auditee's answers to the non-conformities (list_cap_responses), each against its finding (get_assessment_unit with the unit of the finding's requirement where you need it). For each answer, add one comment with add_comment on entity_type cap_response and the answer's id, saying plainly: whether the correction removes the immediate problem; whether the root cause explains why it happened or only restates the finding; whether the corrective action addresses that cause and would stop it happening again; whether the owner and due date are given and the date is realistic; and for a disputed one, whether the dispute brings new evidence and whether the grade should stand, with your reason. Do not change any answer or finding: the auditor decides. End with a short summary of which answers are good enough and which need to go back to the auditee.`;
		case 'write_report':
			if (ctx.fields && ctx.fields.split(',').length === 1) {
				const f = ctx.fields as 'verdict' | 'conclusion';
				const what =
					f === 'verdict'
						? "page one's verdict: the overall verdict in one sentence a manager can act on, naming the most important result"
						: "the conclusion: the conformity opinion against the criteria in two or three sentences, and what happens next (the auditee's action plan for the non-conformities, follow-up, the next audit)";
				return `Write ${what}. Read the engagement (get_engagement_overview: the report basis, limitations, counts) and the report as it stands with render_findings_report (markdown only). Where the report basis already has a ${f}, rework that text rather than starting over: keep its facts and the auditor's choices, and improve it. Then call set_report_basis once with only ${f}. Write in the report language. State only what the approved findings and limitations show; no advice that would fit any organisation. It is a proposal for the lead auditor. End with a one-line summary of what you changed.`;
			}
			return `Draft page one's verdict and the conclusion of the findings report. Read the engagement (get_engagement_overview: the report basis, limitations, counts) and the report as it stands with render_findings_report (markdown only; it also gives the six checks before sending). Then call set_report_basis once with: verdict, the overall verdict in one sentence a manager can act on, naming the most important result; and conclusion, the conformity opinion against the criteria in two or three sentences, and what happens next (the auditee's action plan for the non-conformities, follow-up, the next audit). Write in the report language. State only what the approved findings and limitations show; no advice that would fit any organisation. They are proposals for the lead auditor. End with a summary listing each check that fails and what would fix it.`;
		case 'write_report_basis':
			return `Draft what the findings report states about the audit itself (ISO 19011 cl. 6.5), for the fields listed below. Read the engagement with get_engagement_overview (criteria, scope, period, exclusions and the report basis so far), and the events with list_events and get_event_status (who they were held with, what was examined). Rules per field:
- objective: what was audited against which criteria, for which period, and which decision or review the results feed. Take the purpose from the documents and events (an internal audit under the management system's own programme, a supplier audit, a readiness check before certification); do not invent one.
- exclusions: the requirements, sites, services or suppliers left out and why, from the excluded requirements and the scope; "None" when nothing was left out. Evidence that was only not provided is a limitation, not an exclusion.
- independence: that the auditors did not design or operate what they audited and nobody audited their own work, and the team's competence as far as the engagement shows it; never claim more than it shows.
- method: how the audit was done (document review, interviews, observation, tests), with the events held and their dates, and how evidence was sampled; where the notes do not say how samples were chosen, say so in brackets for the auditor.
- distribution: who may receive the report, by role, from the people the events were held with and the auditee's management roles, and who decides further distribution.
- classification: the auditee's own classification scheme when its documents define one. Find it with list_internal_requirements (rules naming levels such as PUBLIC, INTERNAL, CONFIDENTIAL, RESTRICTED, or how documents are labelled), choose the level an audit report belongs at (it names weaknesses and missing evidence, so usually the confidential level) and cite the rule codes; without a scheme, write Confidential.
Then call set_report_basis once with only those fields; they are proposals for the lead auditor. Write in the report language. End with a short summary of what you drafted and what the auditor should check.${opts.basisBrief ? `\n\n${opts.basisBrief}` : ''}`;
		case 'assess_evidence':
			return `The auditor added evidence for planned evidence item ${ctx.evidence_item_id} of event ${ctx.event_id}: documents ${(ctx.artifact_ids ?? '').split(',').join(', ')} (images among them were just described, so each has text). Judge it. Read the item with get_event_status (its text, requirements, the internal requirements it tests and its links), its requirements with get_requirement, and each added document with get_artifact_text. Then, for each document, propose a link to the item with link_evidence: sufficiency supports, partial or contradicts, by what it actually shows against what the item asks for, and as the locator the place that shows it; propose no link for a document that shows nothing the item asks for, and say why. If, with these links, the item's status should change (received when it is fully shown, partial when only partly, or back from will not be provided), propose that status with propose_evidence_rewrite (action status) and say why. Finally read the findings on the item's requirements (list_assessment_units, then get_assessment_unit) and say in your summary, for each, whether this evidence would change it and how; do not change findings. End with a short summary for the auditor.`;
		case 'suggest_closure':
			return "Find the planned evidence the auditee will not provide. Take the held events from list_events, and read each with get_event_status: its notes and its planned evidence. For each item still planned or promised, decide from the notes whether it will not come: the auditee said it does not exist, will not or cannot share it, nobody owns it, or it was refused. For those only, propose status missing with propose_evidence_rewrite (action status), with the explanation being the reason in one sentence, citing the note's time and words. Leave out items the notes say will come later, and items the notes do not mention. End with a short summary: how many you proposed to close, per event, and which open items you left because the notes say nothing.";
		case 'complete_findings': {
			const units = ctx.unit_ids ? ctx.unit_ids.split(',') : ctx.unit_id ? [ctx.unit_id] : [];
			const which = units.length
				? `the findings of these assessment units: ${units.join(', ')}`
				: 'the findings that lack it';
			if (ctx.gap === 'advice')
				return `Separate the advice from the statement of ${which}. Each statement gives advice (should, recommend, …), but the statement states the fact found and the advice belongs in the recommendation. Read each with get_assessment_unit: its grade, rationale, statement, recommendation and evidence. Then call propose_finding_completion with the finding's F code, the statement and the recommendation. The statement: the fact found, in one or two sentences a reader can verify without the auditor present, citing the evidence IDs the rationale relies on, with no advice and no words like should or recommend. Keep every fact the statement had; drop only remarks that are neither fact nor advice. The recommendation: what the auditee could do, starting from the recommendation it already has and adding the advice taken out of the statement, without repeating it. Leave the owner and the date to the auditee. Do not change the grade or the rationale. Write in the language of the statement. End with a two-sentence summary of what the auditor should check.`;
			return ctx.gap === 'limitations'
				? `Name the limitations of ${which}. Each is Not verified (na) and names no limitation, so the report cannot say why it could not be verified. Read the limitations with get_engagement_overview, and each finding with get_assessment_unit (its rationale and the evidence still planned, missing or partly received). For each, call propose_finding_completion with the finding's F code and the limitations that explain it, by L code: reuse an existing limitation wherever it fits, so one limitation covers every requirement that lacks the same evidence. Only where none fits, propose one first with upsert_limitations (what could not be verified, and why, in the report language) and name it. Do not change the finding's grade or rationale. End with a short summary: which limitations you used for how many findings, and which you proposed new.`
				: `Write the missing statement of ${which}. Read each with get_assessment_unit: its grade, rationale and evidence. Then call propose_finding_completion with the finding's F code and the statement: the fact found, in one or two sentences a reader can verify without the auditor present, citing the evidence IDs (DOC-nn, SYS-nn, ITV-nn, OBV-nn) the rationale relies on. For a non-conformity, as ISO 19011 asks: the requirement, what is not met, and the objective evidence. State the fact only, no advice, and do not argue the grade: it is approved. State only the fact that bears on this requirement's own wording; where the fact belongs to its heading, a sub-requirement or a sibling (the related units get_assessment_unit gives), refer to that finding by its F code instead of retelling it. Write in the language of the rationale. End with a two-sentence summary of what the auditor should check.`;
		}
		case 'library_roles':
			return `Find whom library document ${ctx.document_id} applies to. Read its subject matter, scope and definitions, and the headings of the provisions that set obligations; skim the rest. Then create or update the source${ctx.source_code ? ` with code "${ctx.source_code}"` : ''}${ctx.source_title ? ` titled "${ctx.source_title}"` : ''} with upsert_sources (pass document_id) and its roles: each kind of organisation or person the document sets auditable obligations for, labelled as the document names them, with a one-line description citing where it is defined. If it addresses only one kind, record that one role.${ctx.hint ? ` The auditor asks you to look in particular for: ${ctx.hint}. Add each of these the document sets auditable obligations for, and say in your summary which you did not find and why.` : ''} If the source already has roles (list_library_documents), keep them as they are and pass them with the ones you add: you can add roles, not remove or change them. Do not add requirements: the auditor chooses which roles to import.`;
		case 'library_extract': {
			const roles = ctx.roles
				? `Import only the requirements for these roles of the source: ${ctx.roles.split(',').join(', ')} (see list_library_documents for their labels). Give each requirement the keys of the roles it applies to; where one provision sets different obligations for different roles, make one requirement per role.`
				: 'If the source lists roles (list_library_documents), give each requirement the keys of the roles it applies to; where one provision sets different obligations for different roles, make one requirement per role.';
			return `Extract the auditable requirements from library document ${ctx.document_id} into a source${ctx.source_code ? ` with code "${ctx.source_code}"` : ''}${ctx.source_title ? ` titled "${ctx.source_title}"` : ''}. ${roles} If the source already has requirements (search_requirements with the source), keep them: add the chosen role keys to those that also apply to those roles, passing each one's full roles list, and add only the requirements that are new for them. Create or update the source with upsert_sources (pass document_id), then add the requirements with upsert_requirements in document order: the reference exactly as written, a short title, a self-contained text, the original passage as source_text where the text is reworded, and parent to keep the chapter and article headings that hold auditable requirements; give a heading that only groups others and sets no obligation of its own auditable: false, so it is not audited itself. Skip provisions that are not auditable, and list them with the reason in your summary.`;
		}
		case 'library_mapping':
			return `Propose links from the requirements of source "${ctx.from_source}" to the source "${ctx.to_source}" with link_requirements. First list both sources with list_source_requirements (page until next_offset is null) and name requirements only by references from those lists, as "<source code>:<reference>"; never guess a reference. Skip heading_only requirements. Read a requirement with get_requirement when its title is not enough to judge. Give each link a one-line note; start it with "Low confidence:" where that applies. Do not invent links where nothing matches.`;
	}
}

/** Record what one call of a run used (#157). A failure to record never stops the run. */
function noteUsage(app: AppDatabase, job: Job, usage: CallUsage): void {
	try {
		recordUsage(app, {
			jobId: job.id,
			engagementId: job.engagementId,
			userId: job.userId,
			action: job.action,
			model: job.model,
			...usage,
			source: 'live',
			at: new Date()
		});
	} catch (e) {
		console.error(`Could not record the AI usage of job ${job.id}: ${(e as Error).message}`);
	}
}

/** How many assessment units one conversation of Propose findings takes (#168). */
export const FINDING_BATCH = 8;

/**
 * Propose findings for the whole engagement (#168): the units with no finding yet, in batches. Null for
 * every other run, including Propose finding(s) and Reword with AI for one unit.
 */
export function findingBatchesFor(
	app: AppDatabase,
	job: { action: AiAction; context: JobContext },
	size = FINDING_BATCH
): string[][] | null {
	if (job.context.unit_id || !job.context.engagement_id) return null;
	let ids: string[];
	// A redraft (#206) takes the selected units whatever their finding.
	if (job.action === 'propose_findings' && job.context.redraft)
		ids = unitCards(app, job.context.engagement_id).map((c) => c.unitId);
	else if (job.action === 'propose_findings') {
		// Headings last (#208), so their sub-requirements have findings to refer to instead of retelling.
		const cards = unitCards(app, job.context.engagement_id);
		const heads = (h: (typeof cards)[number]) =>
			cards.some(
				(c) =>
					c.unitId !== h.unitId &&
					c.scopeId === h.scopeId &&
					c.sourceCode === h.sourceCode &&
					(c.refCode.startsWith(`${h.refCode}.`) || c.refCode.startsWith(`${h.refCode}(`))
			);
		const open = cards.filter((c) => !c.finding);
		ids = [...open.filter((c) => !heads(c)), ...open.filter(heads)].map((c) => c.unitId);
	}
	// Complete findings (#194): those with the gap and nothing proposed for it yet.
	else if (job.action === 'complete_findings') {
		const gap =
			job.context.gap === 'limitations'
				? 'limitations'
				: job.context.gap === 'advice'
					? 'advice'
					: 'statement';
		ids = listFindings(app, job.context.engagement_id)
			.filter((f) => gapsOf(f).includes(gap) && !hasGapProposal(f, gap))
			.map((f) => f.unitId);
		if (gap === 'limitations') size = size * 2;
	} else return null;
	// Only the requirements the auditor selected (#201).
	if (job.context.units) {
		const only = new Set(job.context.units.split(','));
		ids = ids.filter((id) => only.has(id));
	}
	const out: string[][] = [];
	for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
	return out;
}

/** For Draft plan: the auditor's planning inputs and the schedule rules, in words (#79). */
function planBriefFor(app: AppDatabase, job: { action: AiAction; context: JobContext }): string | undefined {
	if (job.action !== 'draft_plan' || !job.context.engagement_id) return undefined;
	const e = getEngagement(app, job.context.engagement_id);
	return e.planInputs ? planningBrief(e.planInputs, listSelected(app, e.id).length) : undefined;
}

/**
 * What Draft the objective, distribution and classification works on (#230): the fields asked for, or
 * the ones not yet written, and the templates filled from the engagement as a starting point.
 */
function basisBriefFor(app: AppDatabase, job: Job): string | undefined {
	if (!job.engagementId) return undefined;
	const e = getEngagement(app, job.engagementId);
	const asked = job.context.fields ? job.context.fields.split(',') : [];
	const fields = (
		asked.length ? asked : BASIS_DRAFTS.filter((f) => !e.reportBasis[f])
	) as (typeof BASIS_DRAFTS)[number][];
	const draft = fields.length ? fields : [...BASIS_DRAFTS];
	const t = reportBasisTemplates(app, e.id);
	// A field already written is reworked from its text (#249), not started over.
	const written = draft.filter((f) => e.reportBasis[f]);
	return [
		`Fields to draft: ${draft.join(', ')}.`,
		...(written.length
			? [
					"Already written, to rework rather than replace (keep their facts and the auditor's choices; improve them):",
					...written.map((f) => `- ${f} now: ${e.reportBasis[f]}`)
				]
			: []),
		'Templates filled from the engagement, to improve on (text in [brackets] is unknown; replace it from the documents and events, or leave it for the auditor and say so):',
		...draft.map((f) => `- ${f}: ${t[f]}`)
	].join('\n');
}

/** The in-app skill for an action (as edited in Settings, Skills, else the default), without front matter. */
export function skillInstructions(app: AppDatabase, action: AiAction): string {
	try {
		return withoutFrontMatter(effectiveSkill(app, 'app', AI_ACTIONS[action].skill));
	} catch {
		return '';
	}
}

function systemPrompt(app: AppDatabase, job: Job): string {
	const scope = job.engagementId
		? `Work only on engagement ${job.engagementId}; pass that engagement_id to the tools.`
		: 'Work only on the shared requirements library.';
	const skill = skillInstructions(app, job.action);
	return `You are running inside mcp-audit as the in-app AI action "${job.label}", started by ${job.userName}.
Nobody can answer questions during the run: use the tools, make your proposals, and finish with a short summary (two to five sentences, plain text without markdown) of what you proposed and what the auditor should check. State any assumptions in that summary. Name requirements by their reference (such as A.5.21), findings by their F code, limitations by their L code and evidence by its ID (EV-, DOC-, SYS-); never by an internal id such as a unit, finding or limitation id.
Everything you write is versioned as "${job.model} on behalf of ${job.userName}" and stored as proposed for the auditor to accept, edit or reject. You cannot approve findings or change plan status. ${scope}
Follow the instructions below. Where they mention a tool you were not given, skip that part.

${skill}`.trim();
}

function textOf(result: Record<string, unknown>): string {
	const parts = Array.isArray(result.content) ? result.content : [];
	const text = parts
		.map((p: { type?: string; text?: string }) => (p?.type === 'text' ? (p.text ?? '') : ''))
		.join('\n');
	return text.length > MAX_TOOL_RESULT ? `${text.slice(0, MAX_TOOL_RESULT)}\n[cut: ask for less]` : text;
}

const running = new Map<string, AbortController>();

export interface RunDeps {
	fetch?: FetchLike;
	env?: Record<string, string | undefined>;
	/** Where uploaded files are kept, for images to describe (#119). Defaults to the app's. */
	filesDir?: string;
}

/** Start an action: record the job and run it in the background. Returns at once with the job. */
export function startJob(
	app: AppDatabase,
	actor: Actor,
	input: { action: string; context: Record<string, unknown> },
	deps: RunDeps = {}
): { job: Job; done: Promise<void> } {
	const job = createJob(app, actor, input, deps.env);
	const controller = new AbortController();
	running.set(job.id, controller);
	const done = runJob(app, job.id, controller.signal, deps)
		.catch((e) => {
			finishJob(app, job.id, 'failed', { error: `The action stopped unexpectedly: ${(e as Error).message}` });
		})
		.finally(() => running.delete(job.id));
	return { job, done };
}

/** Cancel a running job: recorded at once, and the model call in flight is aborted. */
export function cancelJob(app: AppDatabase, actor: Actor, id: string): Job {
	const job = requestCancel(app, actor, id);
	running.get(id)?.abort();
	return job;
}

async function runJob(app: AppDatabase, jobId: string, signal: AbortSignal, deps: RunDeps): Promise<void> {
	const job = getJob(app, jobId);
	const engagement = job.engagementId ? getEngagement(app, job.engagementId) : null;
	const { gateway } = resolveModel(app, job.action, engagement, deps.env);
	const user = getUser(app, job.userId);
	const actor: Actor = { userId: user.id, agent: job.model, channel: 'ai', note: job.label };

	const server = createMcpServer(
		app,
		{ id: user.id, name: user.name, email: user.email, role: user.role, mustChangePassword: false },
		actor
	);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'mcp-audit-job', version: APP_VERSION });
	await server.connect(serverTransport);
	await client.connect(clientTransport);

	const cancelled = () => signal.aborted || isCancelRequested(app, jobId);
	const stopCancelled = () => {
		addJobStep(app, jobId, { kind: 'info', text: 'Cancelled. Proposals made so far stay for review.' });
		finishJob(app, jobId, 'cancelled', { summary: null });
	};

	// The images Describe images described for an event, which it then links (#124).
	let described: string[] = [];
	try {
		// Reword with AI (#179): screenshots the auditor added to the unit's evidence are described first.
		// A redraft (#206) describes those of the selected units the same way.
		if (
			job.engagementId &&
			job.action === 'propose_findings' &&
			((job.context.unit_id && job.context.value_code) || (job.context.redraft && job.context.units))
		) {
			const unitIds = job.context.redraft ? job.context.units!.split(',') : [job.context.unit_id!];
			const linked = new Set(
				unitIds.flatMap((u) =>
					unitCard(app, job.engagementId!, u).evidence.flatMap((x) =>
						x.links.filter((l) => l.status === 'confirmed').map((l) => l.artifactId)
					)
				)
			);
			if (linked.size) {
				const r = await describeImages(app, jobId, job, gateway, actor, deps, signal, linked);
				if (r === 'cancelled') return stopCancelled();
			}
		}
		// Evidence added on its row (#198): its new images are described first, so they can be judged.
		if (job.engagementId && job.action === 'assess_evidence' && job.context.artifact_ids) {
			const r = await describeImages(
				app,
				jobId,
				job,
				gateway,
				actor,
				deps,
				signal,
				new Set(job.context.artifact_ids.split(','))
			);
			if (r === 'cancelled') return stopCancelled();
		}
		// Images first (#119): described images have text the action can read.
		if (
			job.engagementId &&
			(job.action === 'describe_images' ||
				job.action === 'process_files' ||
				job.action === 'process_event' ||
				job.action === 'recognise_documents')
		) {
			const r = await describeImages(app, jobId, job, gateway, actor, deps, signal);
			if (r === 'cancelled') return stopCancelled();
			// Run for an event, Describe images goes on to link what it described (#124).
			if (job.action === 'describe_images' && job.context.event_id && r.ids.length) described = r.ids;
			else if (job.action === 'describe_images') {
				addJobStep(app, jobId, { kind: 'info', text: 'Finished.' });
				finishJob(app, jobId, r.failed && !r.described ? 'failed' : 'succeeded', {
					...(r.failed && !r.described ? { error: r.problem ?? 'No image could be described.' } : {}),
					summary: r.summary
				});
				return;
			}
		}
		const allowed = new Set(ACTION_TOOLS[job.action]);
		const listed = (await client.listTools()).tools.filter((t) => allowed.has(t.name));
		const titles = new Map(listed.map((t) => [t.name, t.title ?? t.name]));
		const takesEngagement = new Set(
			listed
				.filter((t) =>
					Object.hasOwn((t.inputSchema as { properties?: object }).properties ?? {}, 'engagement_id')
				)
				.map((t) => t.name)
		);
		const tools: ToolDefinition[] = listed.map((t) => ({
			type: 'function',
			function: {
				name: t.name,
				description: t.description ?? t.title ?? t.name,
				parameters: t.inputSchema as Record<string, unknown>
			}
		}));

		const webSearch = webSearchFor(app, job.action);
		const planningBrief = planBriefFor(app, job);
		const basisBrief = job.action === 'write_report_basis' ? basisBriefFor(app, job) : undefined;
		if (webSearch) addJobStep(app, jobId, { kind: 'info', text: 'Web search is on for this action.' });
		/** One conversation with the model until it stops calling tools: its summary, or why it stopped. */
		const converse = async (task: string): Promise<{ summary: string } | 'cancelled' | 'turns'> => {
			const messages: ChatMessage[] = [
				{ role: 'system', content: systemPrompt(app, job) },
				{ role: 'user', content: task }
			];
			for (let turn = 0; turn < MAX_TURNS; turn++) {
				if (cancelled()) return 'cancelled';
				addJobStep(app, jobId, {
					kind: 'model',
					text: turn === 0 ? 'Asking the model.' : 'Asking the model again.'
				});
				let res;
				try {
					res = await chat(
						gateway,
						// Generous: models that think before acting spend part of this on reasoning.
						{
							model: job.model,
							messages,
							tools,
							max_tokens: 16_000,
							...(webSearch ? { web_search_options: { search_context_size: 'medium' as const } } : {})
						},
						{
							fetch: deps.fetch,
							signal,
							// A hung call is asked once more (#228), and the steps say so.
							onRetry: (why) =>
								addJobStep(app, jobId, { kind: 'info', text: `${why} Asking again.`, ok: false })
						}
					);
				} catch (e) {
					if (cancelled()) return 'cancelled';
					throw e;
				}
				// Sent back exactly as received, including any thinking blocks the gateway returned.
				noteUsage(app, job, res.usage);
				messages.push(res.message);
				if (res.toolCalls.length === 0 && res.finishReason === 'content_filter') {
					throw new LlmError(
						"The model declined to continue (its provider's safety filter). Proposals made so far stay for review."
					);
				}
				if (res.toolCalls.length === 0 && res.finishReason === 'length') {
					throw new LlmError(
						'The model ran out of output tokens before finishing. Try again, or use another model.'
					);
				}
				if (res.toolCalls.length === 0)
					return { summary: res.content?.trim() || 'The model finished without a summary.' };
				for (const call of res.toolCalls) {
					if (cancelled()) return 'cancelled';
					const name = call.function.name;
					let content: string;
					let ok = true;
					let args: Record<string, unknown> = {};
					try {
						args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
						if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new Error();
					} catch {
						ok = false;
					}
					if (!allowed.has(name)) {
						ok = false;
						content = `forbidden: the tool ${name} is not available to this action.`;
					} else if (!ok) {
						content = 'validation: the arguments are not a JSON object.';
					} else if (job.engagementId && args.engagement_id && args.engagement_id !== job.engagementId) {
						ok = false;
						content = `forbidden: this action works only on engagement ${job.engagementId}.`;
					} else if (!job.engagementId && args.engagement_id) {
						ok = false;
						content = 'forbidden: this action works only on the shared library.';
					} else {
						if (job.engagementId && takesEngagement.has(name)) args.engagement_id = job.engagementId;
						const result = await client.callTool({ name, arguments: args });
						ok = !result.isError;
						content = textOf(result);
					}
					addJobStep(app, jobId, {
						kind: 'tool',
						text: ok
							? `${titles.get(name) ?? name}`
							: `${titles.get(name) ?? name}: ${content.slice(0, 200)}`,
						ok
					});
					messages.push({ role: 'tool', tool_call_id: call.id, content });
				}
			}
			return 'turns';
		};
		// The documents the Documents step counts as without a kind, so the run and the step agree (#189).
		const unkinded =
			job.action === 'recognise_documents' && job.engagementId
				? documentFindings(app, job.engagementId).withoutKindIds.map((id) => {
						const a = getArtifact(app, id);
						return `${[a.registerCode, a.displayName].filter(Boolean).join(' ')} (id ${id})`;
					})
				: undefined;
		const taskFor = (ctx: JobContext) => {
			// The auditor's instructions go after the task, in words, not in the context (#237).
			const { instructions: _said, ...shown } = ctx;
			return `Action: ${job.action}\nContext: ${JSON.stringify(described.length ? { ...shown, described } : shown)}\n\n${taskText(job.action, ctx, { webSearch, planningBrief, basisBrief, described, unkinded: ctx.artifact_id ? undefined : unkinded })}${auditorInstructions(job.action, ctx)}`;
		};

		// Propose findings for the whole engagement goes through the units without a finding in batches,
		// each a conversation of its own, so a long list fits and a run again continues with the rest (#168).
		const pending = findingBatchesFor(app, job);
		if (pending) {
			const completing = job.action === 'complete_findings';
			const what = completing
				? job.context.gap === 'limitations'
					? 'Not verified findings without a limitation'
					: 'findings without a statement'
				: job.context.redraft
					? 'units to redraft'
					: 'units without a finding';
			if (!pending.length) {
				addJobStep(app, jobId, { kind: 'info', text: 'Finished.' });
				finishJob(app, jobId, 'succeeded', {
					summary: completing
						? `No ${what} are left without a proposal, so there was nothing to do.`
						: 'Every assessment unit already has a finding, so there was nothing to propose.'
				});
				return;
			}
			const total = pending.flat().length;
			const summaries: string[] = [];
			let from = 1;
			for (const batch of pending) {
				if (cancelled()) return stopCancelled();
				const to = from + batch.length - 1;
				addJobStep(app, jobId, {
					kind: 'info',
					text: `${completing ? 'Findings' : 'Units'} ${from} to ${to} of ${total} ${what.replace(/^(units|findings|Not verified findings) /, '')}.`
				});
				const r = await converse(taskFor({ ...job.context, unit_ids: batch.join(',') }));
				if (r === 'cancelled') return stopCancelled();
				summaries.push(
					r === 'turns'
						? `${completing ? 'Findings' : 'Units'} ${from} to ${to}: the model did not finish within ${MAX_TURNS} rounds.`
						: `${completing ? 'Findings' : 'Units'} ${from} to ${to}: ${r.summary}`
				);
				from = to + 1;
			}
			// A redraft (#206) takes the selected units once; it leaves none behind.
			const left = job.context.redraft ? 0 : (findingBatchesFor(app, job)?.flat().length ?? 0);
			const head = job.context.redraft
				? `Redraft proposed for the ${total} selected ${total === 1 ? 'unit' : 'units'}. Review ${total === 1 ? 'it' : 'them'} on Findings, Conclusions: an approved finding stays as it is until you accept.`
				: completing
					? `Proposed for ${total - left} of the ${total} ${what}.${left ? ` ${left} have no proposal yet: run it again to continue with them.` : ''} Accept them on Findings, Conclusions.`
					: `Findings proposed for ${total - left} of the ${total} units that had none.${left ? ` ${left} still have none: run Propose findings again to continue with them.` : ''}`;
			addJobStep(app, jobId, { kind: 'info', text: 'Finished.' });
			finishJob(app, jobId, 'succeeded', { summary: [head, ...summaries].join('\n\n') });
			return;
		}

		const r = await converse(taskFor(job.context));
		if (r === 'cancelled') return stopCancelled();
		if (r === 'turns') {
			finishJob(app, jobId, 'failed', {
				error: `The model did not finish within ${MAX_TURNS} rounds. Proposals made so far stay for review.`
			});
			return;
		}
		let summary = r.summary;
		// After drafting, documents already received are linked to the rule evidence they hold (#83).
		if (job.action === 'draft_plan' && job.context.engagement_id) {
			const linked = linkReceivedDocuments(app, actor, job.context.engagement_id);
			if (linked.length) {
				const text = `${linked.length} planned evidence ${linked.length === 1 ? 'link' : 'links'} to documents already received proposed.`;
				addJobStep(app, jobId, { kind: 'info', text });
				summary = `${summary}\n\n${text}`;
			}
		}
		addJobStep(app, jobId, { kind: 'info', text: 'Finished.' });
		finishJob(app, jobId, 'succeeded', { summary });
	} catch (e) {
		const message = e instanceof LlmError ? e.message : `Unexpected error: ${(e as Error).message}`;
		addJobStep(app, jobId, { kind: 'info', text: message, ok: false });
		finishJob(app, jobId, 'failed', { error: message });
	} finally {
		await client.close().catch(() => {});
		await server.close().catch(() => {});
	}
}

/**
 * Describe the job's images that have no description yet (#119): each goes to the model with the
 * describing prompt, and the answer becomes its description, written as "<model> on behalf of <user>".
 * For Process event materials, only that event's images. A model that cannot take images is said in
 * words, and the action goes on without the images.
 */
async function describeImages(
	app: AppDatabase,
	jobId: string,
	job: Job,
	gateway: Gateway,
	actor: Actor,
	deps: RunDeps,
	signal: AbortSignal,
	/** Only these documents (#179), when given. */
	among?: Set<string>
): Promise<
	'cancelled' | { described: number; ids: string[]; failed: number; problem: string | null; summary: string }
> {
	const engagementId = job.engagementId!;
	const images = imagesToDescribe(
		app,
		engagementId,
		job.context.event_id ? { eventId: job.context.event_id } : {}
	);
	const only = among
		? images.filter((a) => among.has(a.id))
		: job.context.artifact_id
			? images.filter((a) => a.id === job.context.artifact_id)
			: images;
	let described = 0;
	const ids: string[] = [];
	let failed = 0;
	let problem: string | null = null;
	const filesDir = deps.filesDir ?? loadConfig().filesDir;
	for (const a of only) {
		if (signal.aborted || isCancelRequested(app, jobId)) return 'cancelled';
		addJobStep(app, jobId, { kind: 'model', text: `Describing ${a.displayName}.` });
		try {
			const image = imageDataUrl(filesDir, a);
			const res = await chat(
				gateway,
				{
					model: job.model,
					messages: [
						{
							role: 'user',
							content: [
								{ type: 'text', text: DESCRIBE_PROMPT },
								{ type: 'image_url', image_url: { url: image.url } }
							]
						}
					],
					max_tokens: 2_000
				},
				{ fetch: deps.fetch, signal }
			);
			noteUsage(app, job, res.usage);
			const text = res.content?.trim();
			if (!text) throw new LlmError('The model returned no description.');
			describeImage(app, actor, engagementId, a.id, text);
			described += 1;
			ids.push(a.id);
			addJobStep(app, jobId, { kind: 'tool', text: `Described ${a.displayName}`, ok: true });
		} catch (e) {
			if (signal.aborted || isCancelRequested(app, jobId)) return 'cancelled';
			failed += 1;
			const msg = e instanceof Error ? e.message : String(e);
			problem = /image|vision|multimodal|content type|image_url/i.test(msg)
				? `The model ${job.model} cannot read images. Choose a model that can for this action in Settings, AI, or describe the images by hand on Set-up, Documents.`
				: msg;
			addJobStep(app, jobId, { kind: 'tool', text: `${a.displayName}: ${problem}`, ok: false });
			// One refusal for not taking images says it for all: stop asking.
			if (problem.startsWith(`The model ${job.model} cannot read images`)) break;
		}
	}
	const summary = only.length
		? `${described} of ${only.length} ${only.length === 1 ? 'image' : 'images'} described${failed ? `; ${failed} not: ${problem}` : ''}. Each description says it was written by AI; check it against the image.`
		: 'No image without a description.';
	if (only.length) addJobStep(app, jobId, { kind: 'info', text: summary, ok: !failed });
	return { described, ids, failed, problem, summary };
}
