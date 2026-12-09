# Data model

Twenty-four entities in three groups: the library, the engagement set-up and the evidence trail. The assessment unit (one engagement requirement in one scope) is the pivot that evidence and findings attach to.

Every entity also carries `id`, `current_version`, `created_at`, `created_by` and `deleted`.

```mermaid
erDiagram
  SOURCE ||--o{ REQUIREMENT : contains
  REQUIREMENT ||--o{ REQUIREMENT_LINK : "from / to"
  REQUIREMENT ||--o{ GUIDANCE : has
  REQUIREMENT ||--o{ CRITERION : has
  AUDITEE ||--o{ ENGAGEMENT : "is audited in"
  AUDITEE ||--o{ PERSON : has
  AUDITEE ||--o{ SOURCE : "owns internal"
  ENGAGEMENT ||--o{ SCOPE : has
  ENGAGEMENT ||--o{ RISK : has
  ENGAGEMENT ||--o{ ENGAGEMENT_REQUIREMENT : selects
  REQUIREMENT ||--o{ ENGAGEMENT_REQUIREMENT : "pinned version"
  ENGAGEMENT_REQUIREMENT ||--o{ ASSESSMENT_UNIT : "split by scope"
  SCOPE ||--o{ ASSESSMENT_UNIT : in
  ENGAGEMENT ||--o{ EVENT : plans
  EVENT ||--o{ EVIDENCE_ITEM : expects
  EVENT ||--o{ NOTE : records
  EVENT ||--o{ ARTIFACT : produces
  EVIDENCE_ITEM }o--o{ ASSESSMENT_UNIT : "planned evidence for"
  ARTIFACT ||--o{ EVIDENCE_LINK : cited_in
  EVIDENCE_ITEM ||--o{ EVIDENCE_LINK : satisfied_by
  ASSESSMENT_UNIT ||--o| FINDING : "one finding"
```

`revision` and `comment` attach to every entity and are left out of the diagram.

## Library (shared across engagements)

| Entity | Key fields | Notes |
| --- | --- | --- |
| Source | type (law, standard, internal document), title, edition, language, licence_note, auditee_id, artifact_id, roles | auditee_id is empty for external sources. Internal sources belong to one auditee and never appear in another client's engagement. `roles` (#108) lists whom the source addresses, as `{ key, label, description }` in the document's order, for example essential and important entities. |
| Requirement | source_id, ref_code, title, text, language, translation_of, locator, parent_id, origin (external, internal), status (proposed, confirmed), quote, roles | ref_code such as "A.5.15". parent_id gives the tree. `quote` is the original passage: for internal requirements a short quote; for library requirements (#108) the source text beside a `text` reworded to stand on its own (empty when `text` is the original wording). `roles` (#108) are the keys of the source's roles it applies to; empty means all. |
| RequirementLink | from_id, to_id, type, coverage, note | Directional. Types: details, explains, implements, equivalent, conflicts. `coverage` (full, partial) applies to implements. |
| Guidance | requirement_id, body | The auditor's "how to audit this". Versioned separately. |
| Criterion | requirement_id, engagement_id, text, expected_evidence | engagement_id empty means general. |

## Engagement set-up

| Entity | Key fields | Notes |
| --- | --- | --- |
| User | name, email, role | Auditors only. |
| Auditee | name, description | The client boundary. Owns its people and internal sources. |
| Person | auditee_id, **role**, name, email, unit, responsibilities, source (document, section), status (proposed, confirmed) | **Role is required; name, email and unit are optional.** Roles can be derived from documents and then arrive as proposed. |
| Engagement | name, auditee_id, start_date, end_date, description, status, scope_mode, finding_scale_id, working_language, report_language, carry_over_internal, ai_allowed, llm_profile, **plan_status (draft, sent, agreed), plan_status_at**, report_basis | Plan status is for the plan as a whole. `report_basis` (#162, JSON): objective, exclusions, independence, method and sampling, distribution, classification: what the report states about the audit itself. |
| EngagementMember | engagement_id, user_id, role | Lead auditor, auditor, reviewer. |
| Scope | engagement_id, name, description | Always at least one. |
| EngagementRequirement | engagement_id, requirement_id, pinned_version, scope_handling (common, per-scope), criticality | Versioned; this is the requirement selection. |
| AssessmentUnit | engagement_requirement_id, scope_id, **excluded_reason**, proposed_exclusion_reason | Generated. One row if common, one per scope if per-scope. Excluded from the audit scope per requirement (#201), by a person, with the reason the report prints under Exclusions; outside the conformity opinion, printed as Excluded. AI proposes an exclusion in proposed_exclusion_reason. |
| Risk | engagement_id, title, description, origin (auditee register, auditor), level (high, medium, low), **requirements (many)**, scopes (many) | Drives criticality of planned evidence: highest level of any risk linked to the requirement. |
| FindingScale, FindingValue | name; label, order, tone, is_nonconformity, **mark, meaning, active** (#164) | Default: no reasonable assurance, conformity, conformity with positive note, conformity with auditor note, opportunity for improvement (`ofi`), observation (`obs`), minor non-conformity, major non-conformity. Only the last two are non-conformities. |

## Evidence trail

| Entity | Key fields | Notes |
| --- | --- | --- |
| Event | engagement_id, title, format, date, **start_time**, duration_min, participants (roles), requirements (many), status (**planned, held**), proposed, post_audit | A requirement may sit in several events. `proposed` marks an AI draft awaiting accept or reject; it stays editable. `post_audit` (#206) marks the engagement's **Post-audit review**: one held event without a date, made on first use, that holds the auditor's own notes and the evidence received after fieldwork; it stays out of the audit plan, the schedule, coverage and the plan's change time (the earlier "Findings review" event became it). |
| EvidenceItem | ref_code, event_id, text, kind (rule, record, observation, testimony, technical), criticality, requirements (many), internal requirements (many), scope, status (planned, received, partial, promised, missing), promised_by, promised_due, closed_reason | Planned evidence. `missing` reads "Will not be provided" (#193): setting it needs `closed_reason`, the item is no longer expected (step 4.3 counts only planned and promised), and another status clears the reason. Closing several at once can record a limitation that Not verified findings on their requirements name. Internal requirements (#117) are those of the engagement's auditee the item tests, own or carried over; an INT code named in the text links it too. `rewrite_proposal` (#121) holds AI's proposal to reword the item, drop it as not needed, or (#128) set its status from the event's notes, with its explanation, as JSON; it changes nothing in the item until a person accepts it, and writing it leaves an accepted item accepted. Removing an item (Not needed, or on Plan, Events) removes its evidence links with it. `ref_code` (#122) is EV-1, EV-2, ... per engagement, given at creation and never reused (removed items keep theirs); notes mention planned evidence by it, and reports and lists show it before the text. |
| **Note** | event_id, type (note, promise, issue), text, mentions (type, id, label), at, resolution (false_positive, fulfilled, withdrawn), resolution_reason, resolved_by | Auditor notes taken during an event. Mentions point at requirements, internal requirements, documents, roles or planned evidence. A promise mentioning an evidence item sets it to promised. A suspected issue is auditor-only. A person closes a note (#127): a suspected issue as a false positive (with a reason; it no longer blocks conformity and the Findings card lists it as dismissed), a promise as fulfilled or withdrawn (withdrawing sets the evidence it had promised back to planned). Closed notes stay; Reopen opens them again. |
| Artifact | engagement_id, kind, proposed_kind, recognition, file_hash, filename, title, extracted_text, language, origin, state (received, mentioned), received_from, received_at, event_id, report_late | Documents are uploaded without title or kind; both are editable afterwards. `mentioned` marks a document named in an interview and not yet received; when it arrives, the same document receives its file or its text (#137) and becomes received. `proposed_kind` (#115) is a kind AI recognised that waits for a person; setting the kind clears it. `recognition` holds what AI noted: the external rules the document refers to (`references`, with the library source when it matched), the sites it names and a one-line reason. Kinds include risk, incident and non-conformity registers, the Statement of Applicability and evidence (screenshots, exports). `register_code` (#163) is its evidence register ID: DOC-nn for a document, SYS-nn for a screenshot, export or record, given at creation and never reused (events of format interview get ITV-nn, site visits and walkthroughs OBV-nn, technical tests SYS-nn, sharing SYS numbering). `description` (#119) is what an image shows, written by AI or a person with a header naming who; it is versioned and is also the image's searchable text. `received_at` can be set by the auditor to when the auditee sent it (#206); `report_late` is the auditor's choice to name it in part 3 of the report as received after fieldwork, with that date. |
| EvidenceLink | artifact_id, evidence_item_id, locator, excerpt, sufficiency (supports, partial, contradicts), status (proposed, confirmed) | Confirming a link sets planned or missing evidence to received. |
| **CapResponse** | engagement_id, finding_id, decision (accepted, disputed), dispute_reason, correction, root_cause, action, owner, due_date, received_on, source_artifact_id, dispute_outcome (upheld, changed), dispute_note, proposed | #166. The auditee's answer to one approved non-conformity; AI reads it from a filled-in plan as proposed. Whether a disputed grade stands is the auditor's decision (a change reopens, re-grades and re-approves the finding). |
| **ReportVersion** | engagement_id, label (1.0, 1.1, …), change, artifact_id, issued_on, override_reason | #166. Issued in the app by a person; never changes. While a check before sending fails, only a lead auditor or admin issues it, with the reason. |
| **Limitation** | engagement_id, ref_code (L-n), text (what could not be verified), reason, proposed | #162. Numbered per engagement, never reused. Every Not verified finding names at least one; approving one without makes one from the finding (requirement, and its rationale as the reason). A limitation a finding names cannot be removed. AI writes stay proposed. A limitation is never excluded itself (#201): excluding is per requirement, on the assessment unit; every accepted limitation is in part 4. |
| Finding | assessment_unit_id, **ref_code (F-01, #163)**, finding_value_id, **statement**, rationale, **recommendation**, **priority (high, medium, low)**, cited evidence, **limitation_ids** (#162), confidence, status (proposed, draft, approved), approved_by, approved_at, approved_version, proposed_statement, proposed_limitation_ids, **proposed_revision** | An approved finding is a conclusion, locked except for a gap (#194): a person may fill an empty statement, or name limitations on a Not verified finding that names none, without reopening it. AI's proposals for such a gap wait in the proposed_ columns and leave the status as it is. `proposed_revision` (#206) is AI's redraft of an approved finding from evidence added after it (grade, rationale, statement, recommendation, priority, evidence relied on, limitations, confidence, as JSON); the approved finding stays in force until a person accepts it, which reopens, applies and approves it again in one step (the history keeps each), or rejects it. |
| AiUsage | job_id, engagement_id, user_id, action, model, prompt_tokens, completion_tokens, cost, request_id, source (live, gateway_log), at | What each model call of an in-app AI run used (#157), with the cost the gateway reported; usage data like ai_job, written once and not versioned. `request_id` (the gateway's call id) keeps a call from being counted twice when the gateway's logs are read in (#159). |
| Comment | entity_type, entity_id, body, author, created_at | Append-only. |
| Revision | entity_type, entity_id, version, snapshot, author_user, author_agent, channel, note, reverted_from, created_at | See architecture.md. |

## Derived values (not stored)

- **Coverage:** for each selected requirement, the events that include it. Requirements in no event must be visible before the plan is sent.
- **Path progress:** the audit path on Home and in the path bar (five steps of substeps) is computed from counts (see workflow-and-screens.md).
- **Suspected issues per unit:** notes of type issue whose mentions include the unit's requirement. They block proposing conformity (an observation, an opportunity for improvement or no reasonable assurance can still be proposed) and cannot support a non-conformity alone.

## Changes made after prototype testing

| Area | Before | Now |
| --- | --- | --- |
| Person | name required | role required; name, email, unit optional; can be derived from documents |
| Documents | title and kind at upload | multi-file upload first, metadata later |
| Event status | draft, proposed, agreed, held per event | planned, held; plan status on the engagement |
| Event fields | date | date and start time |
| Risk | one requirement | many requirements, searchable picker |
| Notes | artifact of kind "auditor note" | own entity with types and mentions |
| Coverage | not specified | derived view with add, remove, navigate and create event |
