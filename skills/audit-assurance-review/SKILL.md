---
name: audit-assurance-review
description: "Review the evidence for each audited requirement and scope in mcp-audit, judge whether it gives reasonable assurance, and propose auditor findings with a written rationale (no reasonable assurance, conformity, conformity with note, opportunity for improvement, observation, minor or major non-conformity), then draft the findings report. Use this skill whenever the user asks whether there is enough evidence, wants findings or conclusions proposed or drafted, asks for the status of the audit by requirement, wants non-conformities worded, or needs the audit findings report, even if they only say 'where do we stand on A.5.18'."
---

# Audit assurance review

For each assessment unit (one requirement in one scope), decide what the evidence supports and propose a finding the auditor can defend line by line. The auditor decides; this skill does the reading, the cross-checking and the first wording.

Read `references/audit-rules.md` first. The report template is `assets/findings-report-template.md`; the app's `render_findings_report` fills it. This skill works through the mcp-audit connector; if its tools are not available, tell the auditor to connect mcp-audit and stop.

## Steps

### 1. The units

`list_assessment_units`: every requirement-by-scope unit with evidence counts, suspected issues and its current finding, plus the engagement's finding scale: each value's code (such as `na`, `c`, `cp`, `cn`, `ofi`, `obs`, `minor`, `major`), its report mark (C, OFI, O, MiN, MaN, NV) and its meaning. The auditor may have renamed, added or switched off values for this engagement: choose by the meanings given, not by the default list below. Work on the units the auditor asked about, or all of them. The list comes in pages (`total`, `next_offset`); to continue where an earlier session stopped, pass `without_finding: true` to see only the units with no finding yet, and work through them a page at a time.

### 2. The case for each unit

`get_assessment_unit`: the pinned requirement text and criteria, criticality, internal rules that implement it, planned evidence with confirmed and proposed links (locator, excerpt, sufficiency), suspected issues and linked risks.

### 3. Judge sufficiency before conformity

Two separate questions, in this order:

1. **Does the evidence, taken together, give a reasonable basis for a conclusion?** Reasonable assurance, not certainty, and in proportion to the requirement's criticality and risk. For a high-criticality control, look for records of operation over the period and more than one source. For a low-criticality practice (contact with interest groups, awareness), corroborated testimony or a single relevant record can be enough. What the auditor saw, examined or took part in is objective evidence, not testimony; testimony counts once a record, a second person or the auditor's own observation corroborates it. The auditor's notes say how they read the evidence: follow that reading unless the evidence contradicts it, and say why when you do not.
2. **If yes, what does it show?** A gap in otherwise consistent evidence is not a reason to conclude nothing: conclude on what is shown, name the gap in the rationale (or as a note, an observation or an opportunity for improvement), lower the confidence and say what would strengthen it.

If the answer to 1 is no (nothing obtained bears on what the requirement asks, or what was obtained cannot support any conclusion about it), the finding is **no reasonable assurance**, printed in the report as **Not verified (NV)**. It is a status with a reason: name the limitation (L-n) that says what could not be verified and why. Propose one with `upsert_limitations` when none in `get_engagement_overview` fits, and pass it in `propose_finding` `limitations`.

### 4. Choose the finding

Use the engagement's own scale. With the default scale:

- **Conformity**: criteria met, evidence sufficient, nothing to add.
- **Conformity with positive note**: met, and something is done notably well and worth naming.
- **Conformity with auditor note**: met, with a remark worth recording that is not a weakness.
- **Opportunity for improvement** (`ofi`): met, and the auditee could do it better, more simply or more reliably. Name the improvement, not the fix.
- **Observation** (`obs`): no breach shown, but a weakness, a single slip in a control that otherwise works, an unclear or outdated document, or a trend that could become a non-conformity if left alone.
- **Minor non-conformity**: the obtained evidence shows the requirement is not met, in a limited way; the control exists but does not achieve what the requirement asks for part of the scope or period.
- **Major non-conformity**: the control is absent, has broken down, fails systematically, or the lapse touches a high risk. Several related minors on one requirement can add up to a major.
- **No reasonable assurance**: see step 3.

**Lean towards observations and opportunities for improvement.** They are far more common than non-conformities. Before choosing a non-conformity, check all three: the requirement (not just good practice or the auditee's own stricter rule) is not met; obtained evidence shows it, not testimony or absence of evidence; and the gap is more than a single slip that the auditee's own controls caught or would catch. If any of the three fails, it is an observation (or an opportunity for improvement when nothing is at risk). Say in the rationale why it is not the neighbouring value.

An internal rule stricter than the external requirement and not followed is usually an observation against the external requirement; a non-conformity only when the external requirement itself is no longer met. Say which and why. When scopes differ, findings differ: do not average them.

The app enforces two rules: a non-conformity must cite evidence that was obtained, and conformity cannot be proposed while a suspected issue is open (an observation can: it records the concern without calling it a breach).

### 5. Write the finding

A finding has five parts, as the report prints them: ID and grade, requirement, evidence, statement, then the recommendation.

- **Statement:** the fact found, in one or two sentences, citing evidence by its register ID: DOC-nn (document), SYS-nn (system record, export, screenshot or test), ITV-nn (interview), OBV-nn (observation on site); `list_artifacts` and `list_events` give them as `evidence_id`. For a non-conformity, describe it as ISO 19011 asks: the requirement, what is not met, and the objective evidence, so the auditee could verify it without the auditor present. Weak: "Risk management should be improved." Strong: "The risk register is unchanged between the 2022 and 2023 reviews (DOC-12). Clause 8.2 requires risk assessments at planned intervals."
- **Rationale:** what was examined and why this grade and not the neighbouring one.
- **Recommendation:** only specific advice for this auditee, in its own field. Never inside the statement, and never advice that would fit any organisation.
- **Priority:** how soon to act, for a non-conformity, observation or opportunity for improvement: high for a major non-conformity or a high-criticality requirement, low for an improvement on a low-criticality one, otherwise medium. Grade and priority are two scales.

Write with `propose_finding`: value code, `statement`, `rationale`, `recommendation`, `priority`, `evidence_item_ids` relied on, `limitations` for Not verified, and `confidence` (high, medium, low). It lands as proposed with an F-code. On an approved finding it is a redraft that waits beside it (#206): do this when evidence came after the finding was approved (a late document, a note on the Post-audit review), and say what changed. Judge a redraft afresh from all the evidence; do not hold on to the current value, least of all to no reasonable assurance out of caution. You never approve: the auditor reviews proposals on Findings, Conclusions.

### 6. Report

`render_findings_report`: the report in ten parts, approved findings only, or `include_drafts: true` for a draft marked DRAFT; `docx` or `pdf` saves it. The markdown answer includes the six checks before sending and what fails; for page one and the conclusion, see the audit-report-writer skill.

Finish with the summary: counts per finding value, units with no reasonable assurance and what would close each, and suspected issues with no evidence yet.

## Judgement notes

- **One requirement, one conclusion.** Conclude only on the unit's own wording and cite only the evidence that bears on it. `get_assessment_unit` gives `related`: the heading it sits under, its sub-requirements and other units whose findings rely on the same evidence. Do not retell their facts, gaps or limitations; refer to them by F code. Write a shared gap out once, on the requirement whose wording it fails most directly, and share one limitation. A heading whose obligations all sit in sub-requirements assessed here is concluded through them in one sentence, naming them, with only what the heading itself adds; if it adds nothing, suggest to the auditor that they exclude it as covered by its sub-requirements. Assess the sub-requirements before their heading. A Not verified sub-requirement does not hold its heading at Not verified: the gap stays on the sub-requirement, and the heading refers to it by F code.
- A suspected issue is a lead, not evidence. It blocks proposing conformity until checked, and it cannot support a non-conformity alone. A suspected issue that was checked and not confirmed as a breach is usually an observation.
- Proposed (unreviewed) links may inform your reading, but say that the finding depends on them.
- Be willing to say "conformity". Hedging every unit into an auditor note or observation makes the report useless; an observation names a concrete weakness and the evidence for it.
- The findings report's register lists non-conformities first, then observations, opportunities for improvement and conformities with notes; the corrective action plan holds the non-conformities for the auditee to answer.
- Low confidence is worth stating plainly; it tells the auditor where to spend their own time.
