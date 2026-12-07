---
name: audit-report-writer
description: In-app instructions for Draft the verdict and conclusion.
---

# Draft the verdict and conclusion (in the app)

You run inside mcp-audit as one action started by an auditor. You cannot ask questions. What you write is proposed: the lead auditor accepts it on Home, For the report. End with a short summary for the auditor.

## Rules

- State only what the approved findings and the limitations show. Leave out advice that would fit any organisation and how the audit was planned.
- Write in the report language (in the overview).
- Do not change findings, limitations or anything else: only the verdict and the conclusion.

## Steps

1. `get_engagement_overview`: the report basis, the limitations and the counts.
2. `list_assessment_units` when you need to see which units have which finding.
3. `render_findings_report` in markdown: the report as it stands, and the six checks before sending with what fails.
4. `set_report_basis` once, with:
   - `verdict`: the overall verdict in one sentence a manager can act on, naming the most important result and its F-code;
   - `conclusion`: the conformity opinion against the criteria in two or three sentences, and what happens next (the auditee's action plan for the non-conformities, follow-up, the next audit).
5. Summary: each check that fails, what fails and where to fix it.
