---
name: audit-report-writer
description: "Write the audit report in mcp-audit the way a good one reads: page one with the verdict in one sentence, the numbers, the top findings, the priority actions, the strengths and the limitations; the conclusion and next steps; and the six checks before it goes out. Use this skill whenever the auditor asks to write, finish, check or send the audit report, the executive summary, the verdict or the conclusion, or asks whether the report is ready, even if they only say 'can we send it'."
---

# Audit report writer

A report serves three readers. **Management** reads page one: the verdict, the findings that matter and what to do first. **Process owners** read their own findings: the requirement, the evidence and an action they can carry out. **The next auditor** reads scope and method: can they rely on what was done, and see what was not? A report that only its author can follow has failed all three.

Read `references/audit-rules.md` first. The app builds the report in ten parts from its data with `render_findings_report`; this skill writes the parts only a person can (the verdict and the conclusion), fills what the report needs to know about the audit, and checks the report before it goes out. It works through the mcp-audit connector; if its tools are not available, tell the auditor to connect mcp-audit and stop.

## Steps

### 1. Where the report stands

`get_engagement_overview`: the report basis (objective, exclusions, independence, method and sampling, distribution, classification, verdict, conclusion), the limitations (L-n) and the counts. Then `render_findings_report` with the default markdown format: the report as it stands and the six checks before sending, each with what fails.

### 2. What the report must state about the audit

Part 2 and part 3 let someone else rely on the conclusions (ISO 19011 cl. 6.5). For each missing field, draft what the engagement shows and ask the auditor for the rest; do not invent it:

- **objective**: why the audit was done and which decision it supports;
- **exclusions**: which sites, services, processes or suppliers were left out, and why ("None" when nothing was);
- **independence**: that nobody audited their own work, and the team's competence;
- **method**: document review, interviews, observation, tests, and what was sampled and how;
- **distribution**: who may receive the report, by role (the people the events were held with, the auditee's management), and who decides further distribution;
- **classification**: the auditee's own level when its documents define a scheme. Look for it with `list_internal_requirements` (rules naming levels such as PUBLIC, INTERNAL, CONFIDENTIAL, RESTRICTED, or how documents are labelled) and cite the rule codes; an audit report names weaknesses, so it usually belongs at the confidential level. Without a scheme, "Confidential".

Templates the auditor can start from (the app's Use a template fills them from the engagement):

- Objective: "To determine whether {the management system} of {auditee} conforms to {criteria and version}, in the audit held {period}, and to report the findings and what could not be verified as input to {the management review / the decision on …}."
- Distribution: "{auditee}: {roles}. Audit team: the lead auditor. Further distribution within {auditee} is decided by {role}. Not to be passed outside {auditee} without its written consent."
- Classification: "{level}, under {auditee}'s classification scheme ({rule codes}); handled as that level requires." or "Confidential."

Record them with `set_report_basis`. Written through the connector they are proposals: the lead auditor accepts each on Home, For the report.

### 3. Page one

Write the **verdict** in one sentence a manager can act on, naming the most important result: "Access control conforms except for leavers, whose accounts stay open too long (F-01)." Not "The audit went well."

The rest of page one comes from the data: the numbers (requirements per status, matching the matrix), the top findings with ID, grade and requirement, the priority actions in order of priority, and the strengths, stated as specifically as the gaps. If priorities are missing or a strength reads as generic, say which findings to fix on Findings; you do not change approved findings.

### 4. The conclusion

Two or three sentences: the conformity opinion against the criteria, and what happens next (the auditee's corrective action plan for each non-conformity, the follow-up, the next audit). Leave out how the audit was planned and advice that would fit any organisation.

Propose both with `set_report_basis` (`verdict`, `conclusion`). Written through the connector they are proposals: the lead auditor accepts them on Home, For the report.

### 5. Before you send it

The six checks, as `render_findings_report` returns them:

1. Page one states the verdict and the counts, and they match the matrix.
2. Every finding has a requirement, evidence IDs, a statement and a grade.
3. Every "conforms" has evidence behind it.
4. Scope, exclusions and limitations are written down.
5. Recommendations sit apart from findings; owner and date are left for the auditee.
6. Version, date, authors, distribution and sign-off are on the document.

For each one that fails, say what fails and where to fix it. A finding without a statement, or a Not verified result without a limitation, is completed without reopening it: propose the statement or the limitations with `propose_finding_completion` (an existing limitation where one fits, else a new one with `upsert_limitations` first). The auditor accepts them on Findings, Conclusions, in the requirements list. Excluding a requirement from the audit scope is decided per requirement, with the reason the report prints under Exclusions: where the auditor says a requirement is out of scope, propose it with `propose_exclusion`. A limitation is never excluded itself; it stays in part 4. The report is issued in the app, on Findings, Conclusions, as version 1.0 with the corrective action plan for the auditee to fill in; after their answers (`list_cap_responses`), as 1.1.

## Judgement notes

- Count, do not characterise: "Of 98 requirements: 20 conform, 35 partly conform, 2 do not conform, 3 are not applicable, 7 could not be verified, 31 await evidence" says more than any adjective.
- A strength is as specific as a gap: "Awareness training reaches every new employee in the first week (DOC-07)", not "good security culture".
- Sensitive evidence is referenced by its ID, not reproduced.
