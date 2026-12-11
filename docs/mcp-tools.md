# MCP tools, skills and in-app AI

## Tools

About 48 tools, grouped by what they work on. Write tools accept several items per call.

| Group | Tools | Purpose |
| --- | --- | --- |
| Orientation | list_engagements, get_engagement_overview | Overview returns the audit path (five steps of numbered substeps, each with its state and fact), what the documents hold for later steps (`documents_found`), counts and what is next, and the audit team (#252; changed in the app only). |
| Library | search_requirements, get_requirement, upsert_sources, upsert_requirements, link_requirements, set_guidance, set_criteria | get_requirement returns text with links, guidance and criteria, the source text and whom it applies to. upsert_sources takes `roles`; upsert_requirements takes `roles` (keys of the source's roles) and `source_text` (#108). Sources, requirements and links written by AI are proposed until reviewed. |
| Library import | list_library_documents, get_library_document_text, list_library_proposals | Read the laws and standards uploaded on Library, Import, and see what waits on Library, Review and Mapping. |
| Set-up | select_requirements, upsert_scopes, set_scope_handling, set_requirement_criticality, upgrade_requirement_version, list_carry_over_candidates, upsert_people, upsert_risks, record_soa, get_soa_check | set_requirement_criticality overrides or clears a requirement's criticality and upgrade_requirement_version moves its pin to the newer library version (#252); list_carry_over_candidates lists what carry-over would bring in, which the auditor switches on. select_requirements takes `select_source: { source, role? }` to select a whole source, or everything for one of its roles; search_requirements takes `role` with `source` (#110). set_scope_handling regenerates assessment units. upsert_people takes roles; name and email are optional. Risks written by AI are proposed and set no criticality until the auditor accepts them (#78). record_soa stores the lines of an ISO/IEC 27001 or 27701 Statement of Applicability; get_soa_check reports conflicts with the audit scope (excluded or not listed); keeping or removing a conflicting requirement is the auditor's, in the app (#81). |
| Artifacts | list_artifacts, get_artifact_text, register_artifact, recognise_documents, get_artifact_image, describe_image | get_artifact_image (#119) returns a screenshot or photo (PNG, JPEG, WebP, GIF) for the assistant to look at; describe_image records what it shows as its text, marked as written by AI. The in-app action Describe images does both through the gateway (on an event screen only that event's images, and it then proposes evidence links from them to the event's planned evidence, #124), and Process event materials and Recognise documents describe images first. recognise_documents (#115) proposes each document's kind (stored as proposed until the auditor confirms it on Set-up, Documents) and notes the external rules it refers to and the sites it names; the in-app action Recognise documents runs it. Text is returned in pages with locators. register_artifact stores text or a transcript, including one fetched from a third-party MCP server, or records a mentioned document; with `receives`, it gives a mentioned document its text when it arrives (#137). With `replaces`, the text is a new version of that document: the internal requirements taken from the old version move to it, and each quote is checked against the new text (found: unchanged; not found: needs review, with the closest passage). Written through MCP, each of those changes is a proposal. `replaces` may also name a document of an earlier engagement whose internal requirements are carried over: they are copied into this engagement under the same INT codes and checked the same way, and carry-over then takes the newest version. |
| Internal requirements | list_internal_requirements, upsert_internal_requirements | Per auditee document, with quote, section and implements links. Always proposed. Never readable from another auditee's engagement. |
| Recheck after a new version | compare_with_new_version, propose_recheck | For requirements that need review: the old quote in the context of the previous version next to the closest passage of the new one; then an update (with a quote that must be found in the new version) or a removal, each with a reason, stored as a proposal on the requirement for the auditor to accept or reject. |
| Planning | set_planning_inputs, link_received_documents, list_events, upsert_events, upsert_evidence_items, get_coverage, render_audit_plan | set_planning_inputs records the fieldwork days, hours, target number of meetings and exceptions the auditor gave (ask first) and returns how many meetings fit and the schedule rules (opening and closing meetings, daily summary, 10 minutes after each meeting, lunch). link_received_documents proposes links from documents already received to rule evidence, by the sections of their internal requirements or as the whole document, without AI; it also runs after Draft plan (#83). Events and evidence written by AI are drafts until accepted. upsert_evidence_items takes `internal_requirements` (INT codes or ids) for the internal requirements an item tests (#117); INT codes in the text are linked too. get_coverage returns, per requirement, the events that include it. render_audit_plan returns Markdown, or saves DOCX or PDF as a generated report. |
| Execution | get_event_status, upsert_notes, update_notes, link_evidence, withdraw_evidence_link, propose_evidence_rewrite, render_post_event_report | upsert_notes writes typed notes with mentions; update_notes (#252) edits, closes (a promise: fulfilled or withdrawn), reopens and removes notes (only AI's own; a false positive is the auditor's call); withdraw_evidence_link withdraws a link still proposed; a promise on planned evidence sets it to promised. link_evidence proposes links. Planned evidence carries an EV code (#122) in get_event_status and list_events, and `internal_sources` (#123): where each internal requirement it tests is written (document, section); upsert_notes (mentions or a code in the text), link_evidence, upsert_evidence_items and propose_evidence_rewrite take it in place of the id. propose_evidence_rewrite (#121) proposes rewording an unclear planned evidence item (text, kind, requirements, internal requirements), dropping it as not needed with a note to keep, or (#128) its status (received, partial, missing) from the event's notes when no document shows it, always with an explanation of what to ask for, from whom and what good evidence looks like; it waits on the item for the auditor to accept or reject. |
| Conclusion | get_assessment_unit, list_assessment_units, propose_finding, render_findings_report | get_assessment_unit returns requirement, criteria, risks, evidence links with excerpts, suspected issues, the notes the requirement rests on (from any event, the Post-audit review included, #206) a redraft waiting beside an approved finding, and `related` (#208): the heading it sits under, its sub-requirements and other units whose findings rely on the same evidence, each with its finding in short, so a finding stays on its own requirement and refers to the others by F code. A finding's limitations come with their L code and text (#210), never as bare ids. The assurance review judges reasonable assurance in proportion to criticality (#210): the auditor's own observation is objective evidence, corroborated testimony counts, a gap in consistent evidence gives a conclusion with lower confidence rather than Not verified, and a redraft is judged afresh instead of keeping the current value. propose_finding on an approved finding stores a redraft beside it (#206) instead of refusing: the approved finding stays until the auditor accepts it in the app. In the app, Save and redraft with AI on Conclusions runs propose_findings with `redraft` and the selected `units`. |
| Cross-cutting | add_comment, get_history, revert | Work on any entity type. |

## Rules built into the tools

- Every write is versioned with the token owner as user and the AI as agent.
- `link_evidence`, `propose_evidence_rewrite`, `propose_finding`, AI-created events, roles, internal requirements, library sources, requirements and requirement links always land as proposed.
- No tool approves a finding, sets plan status, or deletes an artifact file.
- Tools refuse to run on an engagement where `ai_allowed` is off.
- Tools refuse cross-auditee reads of internal requirements. Engagement tools take `engagement_id`; `get_requirement`, `add_comment`, `get_history` and `revert` take it too, to reach an engagement's own items.
- Results are compact by default and include ids.

## Skills

Each of the nine skills in `skills/<name>/` comes in two sets (#80):

- `SKILL.md`: for the auditor's own Claude with the mcp-audit connector. Conversational: it asks before drafting, confirms with the auditor and may research online. Shipped as an Agent Skill with `references/audit-rules.md` (the rules every skill follows) and, where it has one, a report template in `assets/` (the same template the app's render functions fill). Downloadable on Settings, Skills, and offered as an MCP prompt of the same name.
- `APP.md`: for the in-app AI buttons. One run with the inputs from the screen; it never asks, and names only the tools its actions are given (`ACTION_TOOLS`).

Admins edit either set on Settings, Skills. An edit is stored in `skill_override` (versioned through `write()`), applies to the whole instance, and records which default it was based on, so the screen can say when a release brought a newer default. Reset deletes the override and the default applies again. Files mode (YAML folders without the app) was retired.

| Skill | Substeps of the audit path | Main tools |
| --- | --- | --- |
| audit-engagement-setup | 1.1, 1.3, 1.4, 1.6 | upsert and select tools |
| audit-role-discovery | 1.5 | get_artifact_text, upsert_people |
| audit-document-analysis | 1.2, 2.1, 2.2 | get_artifact_text, recognise_documents, upsert_internal_requirements, set_criteria |
| audit-plan-builder | 3.1 to 3.4 | list_events, upsert_events, upsert_evidence_items, get_coverage, render_audit_plan |
| audit-event-debrief | 4.1 to 4.3 | get_event_status, upsert_notes, link_evidence, propose_evidence_rewrite, render_post_event_report |
| audit-assurance-review | 5.1 to 5.3 | list_assessment_units, get_assessment_unit, propose_finding (statement, recommendation, priority, limitations), upsert_limitations, render_findings_report |
| audit-report-writer | 5.3 | get_engagement_overview, set_report_basis, render_findings_report (with the six checks), upsert_limitations (#167), propose_finding_completion (a missing statement or limitation, also on approved findings, #194), propose_exclusion (a requirement out of the audit scope, with the reason; the auditor accepts it, #201) |
| audit-response-review | after the report | list_cap_responses, upsert_cap_responses, add_comment (#167) |
| audit-library-curator | after | set_guidance, set_criteria, link_requirements |

Requirements can be named by id, by `"<source code>:<reference>"`, or within an engagement by the bare reference (`"A.8.23"`), with or without its title, when it names exactly one requirement of the selection; otherwise the error lists the choices (#118). Note mentions are found the same way, and an INT code, a document title, a role name or a planned evidence text works for those.

Report templates live in the skills' `assets/` folders and are used by the render tools.

## In-app AI actions

Five engagement buttons and two library buttons, each running the matching skill on the server through the same internal tools.

| Button | Where | Skill | Result |
| --- | --- | --- | --- |
| Derive roles from documents | Set-up, Auditee | audit-role-discovery | Proposed roles |
| Extract requirements | Set-up, Documents | audit-document-analysis | Proposed internal requirements and links |
| Recheck against new version | Set-up, Documents (banner after a new version) | audit-document-analysis | A proposed update or removal per requirement that needs review |
| Extract risks | Set-up, Risks (per uploaded register) | audit-engagement-setup | Proposed risks from the auditee register, with level and affected requirements |
| Check scope against SoA | Set-up, Requirements (ISO/IEC 27001 and 27701) | audit-engagement-setup | The SoA's lines recorded; conflicts with the scope flagged for the auditor |
| Draft plan | Plan, Events | audit-plan-builder | Proposed events and planned evidence |
| Process event materials | Event screen | audit-event-debrief | Proposed evidence links, statuses, draft report |
| Process uploaded files | Event screen | audit-event-debrief | Images described, kinds, internal requirements from new rule documents with follow-up evidence, links |
| Clarify with AI | Event screen, per planned evidence | audit-event-debrief | A proposed rewrite of the item, or not needed with a note, with an explanation |
| Propose finding(s) | Findings | audit-assurance-review | Proposed findings with statement, rationale, recommendation and priority |
| Draft or rework the verdict, the conclusion and the other written parts | Findings, Report, per part | audit-report-writer | Each as a proposal beside the current text on Findings, Report (#249); the checks that fail |
| Draft the report basis | Home, For the report (all unwritten fields, or one field); the checks on Findings, Conclusions | audit-report-writer | The objective, exclusions, independence, method, distribution and classification as proposals to accept (#230); the classification from the auditee's own scheme in its internal requirements, else Confidential. Each field also has Use a template, filled from the engagement. |
| Read the answers with AI | Findings, Action plan | audit-response-review | The auditee's answers from a filled-in plan, as proposals |
| Review the answers with AI | Findings, Action plan | audit-response-review | A comment on each answer: correction, root cause, action, owner and date, a dispute |
| Find roles | Library, Import | audit-library-curator | A proposed source with whom the document applies to, for the auditor to choose from (#108) |
| Extract requirements | Library, Import | audit-library-curator | The auditable requirements for the roles chosen, self-contained, with the original passage as source text, reviewed on Library, Review |
| Propose mapping | Library, Mapping | audit-library-curator | Proposed links to the chosen source, reviewed on Library, Mapping |

How it works:

- A button starts a background job with visible progress; it can be cancelled.
- The job is an agent loop: the server sends skill instructions and the tool list to the model through LiteLLM and executes the tool calls it returns.
- Everything written is marked proposed and versioned as AI on behalf of the user who pressed the button.
- A proposal bar on the screen leads to a review list: accept, edit or reject each, or accept all.
- Per engagement: `ai_allowed` switches AI off; `llm_profile` limits the engagement to one model. A model must pass the tool-calling check before it can run an action.

Implementation (`src/lib/ai/runner.ts`):

- The job runs the MCP server in process with the actor `{ user: who pressed the button, agent: the model, channel: ai }` and the action's name as revision note, so the review list can say which action proposed what.
- Each action gets a fixed tool allowlist (`ACTION_TOOLS`): the reads it needs plus its skill's proposal writes. No render, revert or comment tools. The model cannot leave the engagement: a different `engagement_id` is refused and the job's own is filled in; library actions refuse any `engagement_id`.
- System prompt: a short preamble (no one to ask, proposals only, finish with a summary) and the action's in-app skill (`APP.md`, or its edit from Settings, Skills). The first user message carries `Action:` and `Context:` lines and the task in words.
- At most 30 rounds; tool results over 30,000 characters are cut. Jobs are recorded in `ai_job` (status, steps, summary, error); a restart closes jobs left running. Only the starter or an admin can cancel.
- Settings live in `app_setting`: `ai.gateway` (address and write-only key), `ai.models` (each with its tool-calling check), `ai.assignments` (model per action and a default).
- Tests use `e2e/fake-llm.mjs`, a scripted OpenAI-compatible gateway that calls the real tools.

## Skills over MCP (#254)

The connector skills are also served through the official Skills extension (`io.modelcontextprotocol/skills`): `skills/list` and `skills/get` return each as `skill://<name>/SKILL.md` with its frontmatter and a manifest of every file (SKILL.md as edited on Settings, Skills; `references/`; `assets/` report templates) with SHA-256 digests and sizes, and `resources/read` (and directory reads) serve the files. Lists and files are private, reused for a minute at most. The prompts stay for clients without the extension.
