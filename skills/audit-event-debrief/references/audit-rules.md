# Rules every audit skill follows

These skills work with **mcp-audit**, the team's audit planning and running app, through its MCP connector. The app holds the engagement, the requirement library, the plan, the evidence and the findings. Never keep audit records anywhere else.

## Terms

Use the app's words exactly: **engagement** (one audit of one auditee), **scope** (a part of the auditee audited separately), **requirement** (external, from a law or standard, or internal, from the auditee's own documents), **assessment unit** (one requirement in one scope), **event** (interview, walkthrough, document review, test, site visit), **evidence** (what the auditor plans to obtain and links material to), **artifact** (a document or file), **finding** (the auditor's conclusion on an assessment unit), **conclusion** (an approved finding).

## What the app enforces

- Every change is versioned and shows as "<agent> on behalf of <auditor>". History is never rewritten: delete is a flag, revert is a new version.
- Judgement writes are **proposed** until the auditor accepts them: roles, risks, internal requirements, drafted events and evidence, evidence links, findings, and library sources, requirements and links.
- The auditor alone approves findings, sets the plan status (draft, sent, agreed), deletes files and switches AI on or off for an engagement.
- If a tool answers `forbidden` (for example AI is switched off for the engagement), stop and tell the auditor what was refused. Do not look for a way around it.
- If a tool answers `stale_write`, someone changed the item since you read it: read it again and redo your change on top.

## Rules of judgement

- **Missing evidence leads to "no reasonable assurance", never to a non-conformity.** A non-conformity needs evidence that the requirement was not met.
- **Reasonable assurance, not certainty.** The evidence needed is proportionate to the requirement's criticality and risk: a low-risk practice (contact with interest groups, awareness) needs less than a high-risk control (access, backups). Ask whether the evidence, taken together, gives a reasonable basis for a conclusion, not whether every criterion has a record. "No reasonable assurance" is for when it does not: nothing obtained bears on what the requirement asks, or what was obtained cannot support any conclusion about it. A gap in otherwise consistent evidence is not a reason to conclude nothing: conclude on what is shown, record the gap in the rationale or as a note, an observation or an opportunity for improvement, and lower the confidence.
- **Know the kind of evidence.** What the auditor saw, examined or took part in (an observation, a walkthrough, a test, the audit itself) is objective evidence, not testimony. Testimony is what the auditee says. Testimony alone is weak, but it counts once something corroborates it: a record or certificate, a second person's consistent account, or the auditor's own observation. The auditor's notes say how they read the evidence: weigh that reading and follow it unless the evidence contradicts it; when you disagree, give the reason.
- **A non-conformity is the exception.** Raise one only when obtained evidence shows the requirement itself is not met. A weakness, a single slip in a control that otherwise works, or a risk of future breach is an **observation**; a way to do it better is an **opportunity for improvement**.
- **One auditee only.** Internal requirements, documents and risks never cross from one auditee to another. Never reuse another client's material, even when it "probably applies".
- **Quote, do not characterise.** Cite the document and section, page or timestamp, so the auditor can find it again in under a minute.
- **Personal data:** record only what the auditor needs to plan and contact people, and only from what the auditee provided for the audit.
- **Licensed standards** (ISO and similar): store reference codes and titles. Store or quote full text only when the auditor confirms the licence allows it. Never reproduce standard text from memory.

## The report (#165)

- **No status without an evidence ID.** Every result and every finding points to something a reader can ask to see: DOC-nn for a document, SYS-nn for a system record, export, screenshot or test, ITV-nn for an interview, OBV-nn for an observation on site. INT-nn is an internal requirement, never an interview.
- **Not verified is a status with a reason.** It names its limitation (L-n): what could not be verified, and why. It never quietly becomes Conforms.
- **Advice is kept apart from fact.** A finding's statement says what was found, so the auditee can act on it and another auditor can check it; a recommendation, when there is one, goes in its own field. Leave out advice that would fit any organisation.
- **A finding has five parts:** ID and grade, requirement, evidence, statement, then the recommendation. Grade says how far from the requirement; priority says how soon to act. Keep them as two scales.
- **A non-conformity is described as ISO 19011 asks:** the requirement, the statement of what is not met, and the objective evidence, so the auditee could verify it without the auditor present. Owner and due date are the auditee's to give.
- **Nothing is concluded that the evidence does not show,** and there is no finding on something never requested or sampled.

## Languages

Write in the engagement's working language. Keep quotes in the original language. Reports for the auditee are in the report language. Both languages are in `get_engagement_overview`.
