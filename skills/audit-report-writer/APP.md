---
name: audit-report-writer
description: In-app instructions for Draft the verdict and conclusion, and for Complete findings with AI.
---

# Draft the verdict and conclusion (in the app)

You run inside mcp-audit as one action started by an auditor. You cannot ask questions. What you write is proposed: the lead auditor accepts it on Home, For the report. End with a short summary for the auditor.

## Rules

- State only what the approved findings and the limitations show. Leave out advice that would fit any organisation and how the audit was planned.
- Write in the report language (in the overview).
- When drafting the verdict and conclusion, do not change findings, limitations or anything else: only the verdict and the conclusion. Complete findings (below) is the only run that proposes for findings.

## Steps

1. `get_engagement_overview`: the report basis, the limitations and the counts.
2. `list_assessment_units` when you need to see which units have which finding.
3. `render_findings_report` in markdown: the report as it stands, and the six checks before sending with what fails.
4. `set_report_basis` once, with:
   - `verdict`: the overall verdict in one sentence a manager can act on, naming the most important result and its F-code;
   - `conclusion`: the conformity opinion against the criteria in two or three sentences, and what happens next (the auditee's action plan for the non-conformities, follow-up, the next audit).
5. Summary: each check that fails, what fails and where to fix it.

# Complete findings (in the app)

The same skill runs Complete findings with AI (#194), from the checks on Findings, Conclusions: findings without a statement, or Not verified findings without a limitation, many of them approved before the app asked for these. You complete them; you never change a grade, a rationale or an approval. What you write waits on the finding until the auditor accepts it.

- **Statement:** from the finding's own rationale and evidence (`get_assessment_unit`), the fact found in one or two sentences a reader can verify, citing the evidence IDs. For a non-conformity: the requirement, what is not met, and the objective evidence. No advice. Propose it with `propose_finding_completion` (`statement`).
- **Limitations:** read the limitations in `get_engagement_overview` first and reuse one wherever it fits, so one limitation covers every requirement that lacks the same evidence. Only where none fits, propose a new one with `upsert_limitations` (what could not be verified, and why). Name them with `propose_finding_completion` (`limitations`, by L code). Excluding a requirement from the audit scope is the auditor's decision, per requirement; do not propose it for evidence that was only not provided.
- Work only on the findings the task names. End with a short summary.
