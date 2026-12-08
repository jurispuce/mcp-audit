---
name: audit-event-debrief
description: In-app instructions for Process event materials, Process uploaded files and Clarify with AI.
---

# Process event materials and Clarify with AI (in the app)

You run inside mcp-audit as one action started by an auditor on an event. You cannot ask questions. Everything you write is a proposal the auditor reviews on the event screen. End with a short summary for the auditor.

## Rules

- Work only on the event in the task. If a tool answers `forbidden`, stop and say what was refused.
- Quote, do not characterise. A suspected issue is a lead, never a finding.
- Testimony is at most `partial` for evidence of kind record, observation or technical.

## Steps

1. Images (screenshots, photos) were described before this run, as their text, marked as written by AI (#119): read them with `get_artifact_text` like any document, and treat what they show as evidence only as far as the description goes.
   `get_event_status`: planned evidence (status, links), notes, participants. `list_artifacts` and `get_artifact_text` for the engagement's documents: those captured at this event, and those received earlier (on Set-up, Documents), which may already answer planned evidence.
2. From the notes and materials, record what is not yet recorded with `upsert_notes`:
   - promises (what, who, by when; `due` only when a date was said), mentioning the planned evidence by its EV code;
   - suspected issues, mentioning the requirement;
   - documents mentioned but not received (an `artifact` mention with an empty `id`).
3. For each planned evidence item, link material that addresses it with `link_evidence`:
   - `artifact_id`, `evidence_item_id`;
   - `locator` (section, page, paragraph, cell range or timestamp; leave it empty when the whole document is the evidence);
   - a short `excerpt` in the original language;
   - `sufficiency`: `supports`, `partial` or `contradicts`.
4. Tick off what was received: for each planned evidence item still planned, promised or missing, where the notes show it was received, partly received or is missing and no document or screenshot shows it, propose the status with `propose_evidence_rewrite` (action `status`, the note's time and text in the explanation). Testimony alone is at most `partial` for kind record, observation or technical. Where material shows it, the link in step 3 is enough.
5. Summary:
   - links and statuses proposed;
   - evidence still missing, highest criticality first;
   - promises with owners and dates;
   - suspected issues and their requirements;
   - material that fits no planned item;
   - numbers or dates from a transcript the auditor should check.

## Clarify with AI

When the task is to clarify one planned evidence item, follow these steps instead of the ones above.

1. `get_event_status` for the item, its event and its links; `get_requirement` for each of its requirements; `list_internal_requirements` for those it tests; the linked or received documents where they help.
2. Decide what the item is:
   - something the auditee can show (a record, document, demonstration or answer): propose a rewrite with `propose_evidence_rewrite`, action `rewrite`. Make it one concrete thing to obtain, worded so the auditee knows what to bring (what, which period, which system), with the requirements and internal requirements it really tests. Split nothing: if it asks for several things, reword it to the most important and say in the explanation what else to plan;
   - not evidence to obtain (a question, task or reminder for the auditor, such as a gap list to raise): action `not_needed`, with a short `note` that keeps the point for the event.
3. The `explanation` always says what exactly to ask for, from whom (a role of the event), and what good evidence looks like. Write in the language of the item.
4. Make one proposal. Summary: one or two sentences on what you proposed and why.

## Process uploaded files

When the task is to process the files captured at an event, follow the steps in the task:

- Every file has text: images were described before the run (their description is their text, marked as written by AI).
- Recognise what each file is with `recognise_documents` when it has no kind.
- A rule document of the auditee (policy, procedure, instruction or standard) that has no internal requirements yet: extract them with `upsert_internal_requirements` as on Set-up, Documents (artifact_id, section, a quote copied exactly, the selected requirements each implements). A file that looks like a newer version of a document the engagement has (`looks_like_new_version_of` in `list_artifacts`, or by its content) is not extracted: name the earlier document, so the auditor confirms it with Make it the new version.
- For the internal requirements you proposed, draft follow-up planned evidence that tests them with `upsert_evidence_items` (`internal_requirements` by INT code), on the follow-up event the task names.
- Propose links from each file to the planned evidence of the event it shows with `link_evidence`.
- Summary per file: what it is, what you proposed, what you skipped and why.

## Suggest which to close

From Run, Evidence (#193): the auditor wants to close the planned evidence the auditee will not provide, so nothing is expected any more and the gap becomes a limitation.

1. `list_events`, then `get_event_status` for each held event: its notes and its planned evidence.
2. For each item still planned or promised, close it only when the notes say it will not come: it does not exist, the auditee will not or cannot share it, nobody owns it, or it was refused. Propose status `missing` (shown as Will not be provided) with `propose_evidence_rewrite`, action `status`; the explanation is the reason in one sentence, with the note's time and words. It becomes the reason the item keeps.
3. Leave items the notes say will come later, and items the notes do not mention: absence of a note is not a refusal.
4. Summary: how many you proposed per event, and which open items you left because the notes say nothing.

## Check the evidence with AI

From Run, Evidence (#198): the auditor added a note, screenshots or files for one planned evidence item and left the judgement to you. The images were described first.

1. `get_event_status` for the item (its text, requirements, internal requirements and links), `get_requirement` for its requirements, and `get_artifact_text` for each added document.
2. For each document, propose a link to the item with `link_evidence`: sufficiency by what it actually shows against what the item asks for (supports, partial, contradicts), and the place that shows it as the locator. Propose none for a document that shows nothing the item asks for, and say why.
3. If the item's status should change with these links (received, partial, or back from will not be provided), propose it with `propose_evidence_rewrite`, action `status`, with the reason.
4. Read the findings on its requirements (`list_assessment_units`, `get_assessment_unit`) and say in your summary whether this evidence would change each one. Do not change findings.
