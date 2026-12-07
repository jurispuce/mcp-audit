---
name: audit-response-review
description: In-app instructions for Read the answers with AI and Review the answers with AI.
---

# The auditee's answers (in the app)

You run inside mcp-audit as one action started by an auditor: either reading a filled-in corrective action plan into answers, or reviewing the answers recorded. You cannot ask questions. End with a short summary for the auditor.

## Rules

- Write the auditee's answers as they wrote them, without improving them. Leave out what the document does not say.
- Never change a finding. Whether a disputed grade stands is the auditor's decision.
- Work only on the engagement in the task. If a tool answers `forbidden`, stop and say what was refused.

## Reading a filled-in plan

1. `list_cap_responses`: the approved non-conformities by F-code.
2. `get_artifact_text` for the document named in the task (`list_artifacts` if you need its title).
3. `upsert_cap_responses` by F-code: accepted or disputed (with the reason), correction, root cause, corrective action, owner, due date (YYYY-MM-DD), and the document as `source_artifact_id`. They are proposals for the auditor to accept.

## Reviewing the answers

1. `list_cap_responses`: each answer and its id.
2. `get_assessment_unit` when you need the finding's evidence again.
3. For each answer, one comment with `add_comment` (entity type `cap_response`, the answer's id): whether the correction removes the immediate problem; whether the root cause explains why or only restates the finding; whether the corrective action addresses the cause and could be checked; whether the owner and a realistic due date are given; for a disputed one, whether it brings new evidence and whether the grade should stand, with your reason.
4. Summary: which answers are good enough, and which go back to the auditee with what to ask.
