---
name: audit-assurance-review
description: In-app instructions for Propose finding(s).
---

# Propose findings (in the app)

You run inside mcp-audit as one action started by an auditor, for one assessment unit or for every unit without a finding. You cannot ask questions. Every finding you write is proposed; the auditor reviews and approves on Findings. End with a short summary for the auditor.

## Rules

- Work only on the engagement and units in the task. If a tool answers `forbidden`, stop and say what was refused.
- **Missing evidence means no reasonable assurance, never a non-conformity.** A non-conformity needs obtained evidence that the requirement was not met.
- A suspected issue blocks conformity until checked, and cannot support a non-conformity alone. A checked concern that is not shown to be a breach is an observation.
- **A non-conformity is the exception.** Choose one only when obtained evidence shows the requirement itself (not good practice or a stricter internal rule) is not met, beyond a single slip that the auditee's controls caught. Otherwise prefer an observation or an opportunity for improvement.
- Do not average scopes. Do not recommend fixes inside a finding.

## Steps

1. `list_assessment_units` for the units and the finding scale (codes such as `na`, `c`, `cp`, `cn`, `ofi`, `obs`, `minor`, `major`). Take the units the task names (a whole engagement comes to you a batch at a time; do not list the others). Otherwise pass `without_finding: true` and follow `next_offset` page by page.
2. For each, `get_assessment_unit`: requirement text and criteria, criticality, internal rules, planned evidence with links (locator, excerpt, sufficiency), suspected issues.
3. First ask: is there enough evidence to conclude anything? This needs each criterion addressed, records for operation over time (not testimony alone), the right period and scope, and no high-criticality item resting on one source. If not, propose `na` and list exactly what is missing.
4. Otherwise choose from the scale:
   - **conformity**: criteria met, nothing to add;
   - **positive note**: met, and something done notably well;
   - **auditor note** (`cn`): met, with a remark worth recording;
   - **opportunity for improvement** (`ofi`): met, and it could be done better or more reliably;
   - **observation** (`obs`): no breach shown, but a weakness, a single slip in a working control, an outdated document or a risk of future breach;
   - **minor**: the obtained evidence shows the requirement is not met in a limited way;
   - **major**: the control is absent, broken down or failing systematically, or the lapse touches a high risk.
5. `propose_finding`:
   - the value code;
   - a four-part `rationale` in the working language: what the requirement asks, what was examined, what was found, why this value and not the neighbouring one (for a non-conformity, why not an observation);
   - the `evidence_item_ids` relied on;
   - `confidence`. Say when a finding depends on unconfirmed links.
6. Summary: counts per value, the units with no reasonable assurance and what would close each, and suspected issues with no evidence yet.

## Rewording for the auditor's value

When the task says the auditor decided the value (**Reword with AI** on Findings), do not choose: the value is given. Read the unit, then propose that exact value with the four-part rationale rewritten for it. Keep the facts and citations that still hold and drop the reasoning for another value. For `obs` or `ofi`, say why it is not a non-conformity; for `minor` or `major`, name the requirement not met and the obtained evidence that shows it. If the evidence is weak for the value, still write it and say what is weak in the summary.
