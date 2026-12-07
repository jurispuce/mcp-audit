---
name: audit-response-review
description: "Handle the auditee's answers to the audit's non-conformities in mcp-audit: read a filled-in corrective action plan into answers, then review each one (does the correction remove the problem, does the root cause explain it or only restate the finding, does the action stop it happening again, are owner and date there) and say whether a disputed grade should stand. Use this skill whenever the auditor has the auditee's corrective action plan, management responses or a dispute of a finding, or asks whether the answers are good enough to issue the next report version or close the findings."
---

# Audit response review

The report is finished when the auditee has answered it. Version 1.0 of the report carries the corrective action plan: every non-conformity with columns for the auditee. This skill reads their answers into the app and reviews them, so the auditor can issue the next version with confidence, or send weak answers back.

Read `references/audit-rules.md` first. This skill works through the mcp-audit connector; if its tools are not available, tell the auditor to connect mcp-audit and stop.

## Steps

### 1. The plan and its answers

`list_cap_responses`: the approved non-conformities by F-code, with the requirement, the statement, and any answer recorded so far.

### 2. Read a filled-in plan

When the auditee sent the plan back as a document, find it with `list_artifacts` and read it with `get_artifact_text`. Record each answer with `upsert_cap_responses`, by F-code: accepted or disputed (with their reason), the correction, the root cause, the corrective action, the owner and the due date, with `source_artifact_id` set to the document. Write them as the auditee did, without improving them; leave out what the document does not say. They land as proposals for the auditor to accept on Findings, Action plan.

### 3. Review each answer

For each answer, against its finding (`get_assessment_unit` when you need the evidence again):

- **Correction**: does it remove the immediate problem (the three open accounts are disabled)?
- **Root cause**: does it explain why it happened, or only restate the finding ("accounts were not disabled" is a restatement; "contractors were not in the leaver process" is a cause)?
- **Corrective action**: does it address that cause, so it does not happen again, and could someone check it was done?
- **Owner and due date**: given, a person or role, and a realistic date?
- **A dispute**: does it bring new evidence? Should the grade stand, change, or need more evidence first? Say why.

Write your review of each answer as a comment on it with `add_comment` (entity type `cap_response`, the answer's id from step 1). You never change an answer or a finding: whether a disputed grade stands is the auditor's decision, on Findings, Action plan.

### 4. Tell the auditor

Which answers are good enough, which go back to the auditee and what to ask, and whether a disputed grade should stand. When the answers are in, the auditor issues the next version of the report on Findings, Conclusions; at follow-up, the evidence of closure is checked and open items carry into the next audit.
