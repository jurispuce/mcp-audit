import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { listArtifacts, uploadArtifacts } from './artifacts';
import './entities';
import { createEngagement, findingScaleOf, type Engagement } from './engagements';
import { ForbiddenError, ValidationError } from './errors';
import {
	acceptAllLinks,
	addEvidenceLink,
	addNote,
	confirmLink,
	inbox,
	listLinks,
	listNotes,
	mentionOptions,
	setEventHeld,
	suspectedIssues
} from './execution';
import {
	acceptProposal,
	approveAllDrafts,
	approveFinding,
	approveFindings,
	acceptAllFindingGaps,
	fillFindingGap,
	proposeFindingGap,
	reviewFindingGap,
	proposeFinding,
	saveAndApprove,
	rejectProposal,
	reopenFinding,
	saveDraft,
	separateAdvice,
	unitCards
} from './findings';
import { splitAdvice } from './advice';
import { itemLinks, unlinkItem } from './item-links';
import { addLimitation, listLimitations, rejectLimitation, removeLimitation } from './limitations';
import { excludeUnits, includeUnit, proposeExclusion, reviewExclusion } from './exclusions';
import { nameLimitation, requirementsToReport } from './report-readiness';
import { buildFindingsReport, reportChecks } from './reports';
import { getItemHistory } from './items';
import { addInternal } from './internal';
import { addTestingEvidence, internalEvidence, linkDocumentToInternal } from './internal-evidence';
import { findRequirement, getSourceByCode, resolveRequirementRef } from './library';
import { importBuiltInSource, importSourceYaml } from './library-import';
import { engagementOverview } from './overview';
import { addPerson, type Person } from './people';
import { addEvent, addEvidence, listEvidence, type PlanEvent } from './planning';
import { selectRequirements } from './selection';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let ai: Actor;
let e: Engagement;
let head: Person;
let ev: PlanEvent;
let files: string;
const req = (p: string) => findRequirement(app, getSourceByCode(app, 'nis2')!.id, `Art. 21(2)(${p})`)!.id;
const value = (code: string) => findingScaleOf(app, e.id).find((v) => v.code === code)!.id;

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Juris',
		email: 'juris@example.test',
		password: 'correct horse battery'
	});
	human = { userId: a.id, channel: 'ui' };
	ai = { userId: a.id, agent: 'Claude', channel: 'mcp' };
	importBuiltInSource(
		app,
		human,
		'nis2-art21.yaml',
		path.resolve(import.meta.dirname, '../../../seed/library')
	);
	e = createEngagement(app, human, {
		name: 'NIS 2 audit',
		auditeeName: 'Baltic Freight SIA',
		startDate: '2026-11-16'
	});
	selectRequirements(app, human, e.id, [req('b'), req('i')]);
	head = addPerson(app, human, e.auditeeId, { role: 'Head of IT' });
	ev = addEvent(app, human, e.id, {
		title: 'Access interview',
		participant_ids: [head.id],
		requirement_ids: [req('i'), req('b')]
	});
	files = mkdtempSync(path.join(tmpdir(), 'mcpa-exec-'));
});
afterEach(() => {
	app.close();
	rmSync(files, { recursive: true, force: true });
});

const leaverList = () =>
	addEvidence(app, human, e.id, ev.id, { text: 'Leaver list for 2026', requirement_ids: [req('i')] });
async function upload(name: string, text: string) {
	const [r] = await uploadArtifacts(
		app,
		human,
		files,
		e.id,
		[{ name, type: 'text/plain', bytes: new TextEncoder().encode(text) }],
		{ eventId: ev.id }
	);
	return r!.artifact!;
}

describe('auditor notes (#53)', () => {
	it('stores type, text, mentions and time; offers requirements, internal rules, documents, roles and this event’s evidence', () => {
		const item = leaverList();
		addInternal(app, human, e.id, {
			title: 'Leavers disabled within a day',
			implements: [{ requirementId: req('i'), coverage: 'full' }]
		});
		const options = mentionOptions(app, e.id, ev.id);
		expect(options.map((o) => o.type)).toEqual([
			'requirement',
			'requirement',
			'internal_requirement',
			'person',
			'evidence_item'
		]);
		const { note } = addNote(app, human, e.id, ev.id, {
			text: 'Access review done twice a year',
			mentions: [{ type: 'requirement', id: req('i'), label: 'Art. 21(2)(i)' }],
			at: Date.parse('2026-11-17T10:04:10Z')
		});
		expect(note).toMatchObject({ type: 'note', mentions: [{ label: 'Art. 21(2)(i)' }] });
		expect(() =>
			addNote(app, human, e.id, ev.id, {
				text: 'x',
				mentions: [{ type: 'person', id: 'nobody', label: 'Ghost' }]
			})
		).toThrow(ValidationError);
		expect(listNotes(app, e.id, { eventId: ev.id })).toHaveLength(1);
		void item;
	});

	it('a promise mentioning evidence sets it to promised by the mentioned role, with a due date from the text', () => {
		const item = leaverList();
		const { effects } = addNote(app, human, e.id, ev.id, {
			type: 'promise',
			text: 'Head of IT will send the leaver list by 2026-11-20',
			mentions: [
				{ type: 'person', id: head.id, label: 'Head of IT' },
				{ type: 'evidence_item', id: item.id, label: item.text }
			]
		});
		expect(effects).toEqual(['Leaver list for 2026 set to promised by Head of IT']);
		expect(listEvidence(app, e.id)[0]).toMatchObject({
			status: 'promised',
			promisedBy: 'Head of IT',
			promisedDue: '2026-11-20'
		});
	});

	it('an unknown document name creates a mentioned document; a suspected issue shows for its requirement only', () => {
		const { note, effects } = addNote(app, human, e.id, ev.id, {
			type: 'issue',
			text: 'No access review in H1; they follow an onboarding checklist',
			mentions: [
				{ type: 'requirement', id: req('i'), label: 'Art. 21(2)(i)' },
				{ type: 'artifact', id: '', label: 'Onboarding checklist' }
			]
		});
		expect(effects).toEqual(['Onboarding checklist recorded as mentioned, not received']);
		expect(listArtifacts(app, e.id)).toMatchObject([
			{ displayName: 'Onboarding checklist', state: 'mentioned', eventId: ev.id }
		]);
		expect(note.mentions[1]!.id).toBeTruthy();
		expect(suspectedIssues(app, e.id, req('i')).map((n) => n.id)).toEqual([note.id]);
		expect(suspectedIssues(app, e.id, req('b'))).toEqual([]);
	});

	it('an issue on planned evidence or on an internal rule counts for the requirements behind it, on every card', () => {
		const item = leaverList();
		const rule = addInternal(app, human, e.id, {
			title: 'Backups tested monthly',
			implements: [{ requirementId: req('b'), coverage: 'full' }]
		});
		const onEvidence = addNote(app, human, e.id, ev.id, {
			type: 'issue',
			text: 'Leaver list incomplete',
			mentions: [{ type: 'evidence_item', id: item.id, label: item.text }]
		}).note;
		const onRule = addNote(app, human, e.id, ev.id, {
			type: 'issue',
			text: 'No restore test since March',
			mentions: [{ type: 'internal_requirement', id: rule.id, label: rule.refCode }]
		}).note;
		expect(suspectedIssues(app, e.id, req('i')).map((n) => n.id)).toEqual([onEvidence.id]);
		expect(suspectedIssues(app, e.id, req('b')).map((n) => n.id)).toEqual([onRule.id]);
		expect(
			Object.fromEntries(unitCards(app, e.id).map((c) => [c.refCode, c.suspectedIssues.map((n) => n.text)]))
		).toEqual({
			'Art. 21(2)(b)': ['No restore test since March'],
			'Art. 21(2)(i)': ['Leaver list incomplete']
		});
	});

	it('marks the event held', () => {
		expect(setEventHeld(app, human, e.id, ev.id, true).status).toBe('held');
		expect(setEventHeld(app, human, e.id, ev.id, false).status).toBe('planned');
	});
});

describe('artifact capture and inbox (#54)', () => {
	it('lists artifacts not linked to any planned evidence', async () => {
		const a = await upload('leavers.txt', 'leaver list');
		const b = await upload('notes.txt', 'meeting notes');
		const item = leaverList();
		expect(inbox(app, e.id).map((x) => x.id)).toEqual([a.id, b.id]);
		addEvidenceLink(app, human, e.id, { artifactId: a.id, evidenceItemId: item.id });
		expect(inbox(app, e.id).map((x) => x.id)).toEqual([b.id]);
	});
});

describe('evidence links (#55)', () => {
	it('links with locator, excerpt and sufficiency; confirming sets evidence received (partly for partial)', async () => {
		const a = await upload('leavers.txt', '41 accounts reviewed, 3 removed');
		const item = leaverList();
		const second = addEvidence(app, human, e.id, ev.id, {
			text: 'Access review records',
			requirement_ids: [req('i')]
		});
		const link = addEvidenceLink(app, human, e.id, {
			artifactId: a.id,
			evidenceItemId: item.id,
			locator: 'line 1',
			excerpt: '3 removed',
			sufficiency: 'supports'
		});
		expect(link).toMatchObject({ status: 'confirmed', sufficiency: 'supports', locator: 'line 1' });
		addEvidenceLink(app, human, e.id, {
			artifactId: a.id,
			evidenceItemId: second.id,
			sufficiency: 'partial'
		});
		expect(
			listEvidence(app, e.id)
				.map((x) => `${x.text}:${x.status}`)
				.sort()
		).toEqual(['Access review records:partial', 'Leaver list for 2026:received']);
		expect(() => addEvidenceLink(app, human, e.id, { artifactId: a.id, evidenceItemId: item.id })).toThrow(
			/already linked/
		);
	});

	it('AI links are proposed; a person confirms, rejects or accepts all', async () => {
		const a = await upload('leavers.txt', 'x');
		const b = await upload('review.txt', 'y');
		const item = leaverList();
		const second = addEvidence(app, human, e.id, ev.id, {
			text: 'Access review records',
			requirement_ids: [req('i')]
		});
		const p1 = addEvidenceLink(app, ai, e.id, { artifactId: a.id, evidenceItemId: item.id });
		addEvidenceLink(app, ai, e.id, {
			artifactId: b.id,
			evidenceItemId: second.id,
			sufficiency: 'contradicts'
		});
		expect(p1.status).toBe('proposed');
		expect(listEvidence(app, e.id).every((x) => x.status === 'planned')).toBe(true);
		expect(() => confirmLink(app, ai, e.id, p1.id)).toThrow(ForbiddenError);
		expect(confirmLink(app, human, e.id, p1.id).status).toBe('confirmed');
		expect(acceptAllLinks(app, human, e.id)).toBe(1);
		expect(listLinks(app, e.id).every((l) => l.status === 'confirmed')).toBe(true);
	});
});

describe('evidence for an internal requirement (#191)', () => {
	it('links a document through new or existing planned evidence, with how well it supports it', async () => {
		const rule = addInternal(app, human, e.id, {
			title: 'Leavers disabled within a day',
			implements: [{ requirementId: req('i'), coverage: 'full' }]
		});
		const doc = await upload('leavers.txt', 'Leaver list 2026');
		expect(internalEvidence(app, e.id, rule.id)).toMatchObject({ internal: { id: rule.id }, testing: [] });
		expect(internalEvidence(app, e.id, req('i'))).toBeNull();

		// No planned evidence tests it yet: a new one on the event, serving what it implements.
		expect(() =>
			linkDocumentToInternal(app, human, e.id, rule.id, { artifactId: doc.id, sufficiency: 'partial' })
		).toThrow(/Choose the event/);
		const { evidenceItemId } = linkDocumentToInternal(app, human, e.id, rule.id, {
			artifactId: doc.id,
			sufficiency: 'partial',
			locator: 'row 4',
			eventId: ev.id
		});
		const x = listEvidence(app, e.id).find((i) => i.id === evidenceItemId)!;
		expect(x).toMatchObject({ internalIds: [rule.id], requirementIds: [req('i')], eventId: ev.id });
		expect(internalEvidence(app, e.id, rule.id)!.testing).toEqual([
			expect.objectContaining({
				id: evidenceItemId,
				documents: [
					expect.objectContaining({ id: doc.id, sufficiency: 'partial', locator: 'row 4', proposed: false })
				]
			})
		]);

		// Existing planned evidence can test it too.
		const other = leaverList();
		addTestingEvidence(app, human, e.id, rule.id, other.id);
		expect(internalEvidence(app, e.id, rule.id)!.testing.map((t) => t.id)).toEqual(
			expect.arrayContaining([evidenceItemId, other.id])
		);
		expect(() =>
			linkDocumentToInternal(app, human, e.id, rule.id, {
				artifactId: doc.id,
				sufficiency: 'maybe',
				eventId: ev.id
			})
		).toThrow(/how well/);
	});
});

describe('findings and approval (#57, #58)', () => {
	it('one card per unit with evidence summary, internal rules, suspected issues and finding', async () => {
		const item = leaverList();
		const a = await upload('leavers.txt', 'x');
		addEvidenceLink(app, human, e.id, {
			artifactId: a.id,
			evidenceItemId: item.id,
			sufficiency: 'contradicts'
		});
		addInternal(app, human, e.id, {
			title: 'Leavers disabled within a day',
			implements: [{ requirementId: req('i'), coverage: 'partial' }]
		});
		addNote(app, human, e.id, ev.id, {
			type: 'issue',
			text: 'Three leavers still active',
			mentions: [{ type: 'evidence_item', id: item.id, label: item.text }]
		});
		const cards = unitCards(app, e.id);
		expect(cards.map((c) => c.refCode)).toEqual(['Art. 21(2)(b)', 'Art. 21(2)(i)']);
		const i = cards[1]!;
		expect(i.evidenceSummary).toMatchObject({ total: 1, received: 1, contradicts: 1 });
		expect(i.internalRules).toMatchObject([{ refCode: 'INT-1', coverage: 'partial' }]);
		expect(i.suspectedIssues.map((n) => n.text)).toEqual(['Three leavers still active']);
		expect(i.finding).toBeNull();
	});

	it('AI proposes; a suspected issue blocks proposing conformity; a person accepts, saves, approves, reopens', () => {
		const item = leaverList();
		const unit = unitCards(app, e.id)[1]!.unitId;
		addNote(app, human, e.id, ev.id, {
			type: 'issue',
			text: 'No review in H1',
			mentions: [{ type: 'requirement', id: req('i'), label: 'Art. 21(2)(i)' }]
		});
		expect(() =>
			proposeFinding(app, ai, e.id, unit, { findingValueId: value('c'), rationale: 'Looks fine' })
		).toThrow(/suspected issue/);
		const p = proposeFinding(app, ai, e.id, unit, {
			findingValueId: value('na'),
			rationale: 'Leaver list not yet received.',
			evidenceItemIds: [item.id]
		});
		expect(p.status).toBe('proposed');
		expect(() => approveFinding(app, human, e.id, p.id)).toThrow(/Accept the proposal/);
		expect(() => acceptProposal(app, ai, e.id, p.id)).toThrow(ForbiddenError);
		const d = acceptProposal(app, human, e.id, p.id);
		expect(d.status).toBe('draft');
		expect(() => approveFinding(app, ai, e.id, d.id)).toThrow(ForbiddenError);
		const approved = approveFinding(app, human, e.id, d.id);
		// Not verified without a limitation: one is made from the finding first (#162).
		expect(approved).toMatchObject({ status: 'approved', approvedByName: 'Juris', approvedVersion: 4 });
		expect(approved.limitationIds).toHaveLength(1);
		expect(() => saveDraft(app, human, e.id, unit, { rationale: 'changed' })).toThrow(/locked/);
		expect(() => proposeFinding(app, ai, e.id, unit, { rationale: 'AI edit' })).toThrow(/locked/);
		const reopened = reopenFinding(app, human, e.id, d.id);
		expect(reopened).toMatchObject({ status: 'draft', approvedAt: null, version: 5 });
		expect(getItemHistory(app, 'finding', d.id).map((h) => h.note)).toEqual([
			'Reopened',
			'Approved',
			'Limitation L-1 named',
			'Proposal accepted as draft',
			null
		]);
	});

	it('approves a selection: drafts with a value; proposals, drafts without a value and conclusions are skipped (#151)', () => {
		const [b, i] = unitCards(app, e.id).map((c) => c.unitId) as [string, string];
		const draft = saveDraft(app, human, e.id, b, { findingValueId: value('obs'), rationale: 'Outdated' });
		const proposed = proposeFinding(app, ai, e.id, i, {
			findingValueId: value('na'),
			rationale: 'Not received'
		});
		expect(() => approveFindings(app, ai, e.id, [draft.id])).toThrow(ForbiddenError);
		expect(() => approveFindings(app, human, e.id, [])).toThrow(/Select at least one/);
		const r = approveFindings(app, human, e.id, [draft.id, proposed.id, draft.id, 'nope']);
		expect(r.done).toBe(1);
		expect(r.skipped.map((x) => x.reason)).toEqual([
			'proposed by AI: accept it as a draft first.',
			'not found.'
		]);
		expect(approveFindings(app, human, e.id, [draft.id]).skipped).toEqual([
			{ id: draft.id, reason: 'already approved.' }
		]);
		const empty = saveDraft(app, human, e.id, i, { findingValueId: null, rationale: 'Not decided yet' });
		expect(approveFindings(app, human, e.id, [empty.id]).skipped[0]!.reason).toBe('no finding value.');
	});

	it('accepts and approves in one step: an unchanged proposal as it is, the card’s changes saved first (#155)', () => {
		const [b, i] = unitCards(app, e.id).map((c) => c.unitId) as [string, string];
		const p = proposeFinding(app, ai, e.id, b, {
			findingValueId: value('obs'),
			rationale: 'Line one.\nLine two.',
			evidenceItemIds: []
		});
		expect(() => saveAndApprove(app, ai, e.id, b, { findingValueId: value('obs') }, p.version)).toThrow(
			ForbiddenError
		);
		// The browser sends CRLF; the text is the same, so the proposal is accepted as it is.
		const a1 = saveAndApprove(
			app,
			human,
			e.id,
			b,
			{ findingValueId: value('obs'), rationale: 'Line one.\r\nLine two.', evidenceItemIds: [] },
			p.version
		);
		expect(a1).toMatchObject({ status: 'approved', rationale: 'Line one.\nLine two.' });
		expect(getItemHistory(app, 'finding', p.id).map((h) => [h.channel, h.note])).toEqual([
			['ui', 'Approved'],
			['ui', 'Proposal accepted as draft'],
			['mcp', null]
		]);
		expect(() => saveAndApprove(app, human, e.id, b, { findingValueId: value('obs') })).toThrow(/locked/);

		// Changed on the card: saved as the person's draft first, then approved.
		const q = proposeFinding(app, ai, e.id, i, { findingValueId: value('ofi'), rationale: 'Automate it' });
		expect(() =>
			saveAndApprove(app, human, e.id, i, { findingValueId: null, rationale: 'Undecided' }, q.version)
		).toThrow(/Choose a finding value before approving/);
		const a2 = saveAndApprove(
			app,
			human,
			e.id,
			i,
			{ findingValueId: value('obs'), rationale: 'Reviews are not recorded.', evidenceItemIds: [] },
			q.version
		);
		expect(a2).toMatchObject({
			status: 'approved',
			value: { code: 'obs' },
			rationale: 'Reviews are not recorded.'
		});
		expect(getItemHistory(app, 'finding', q.id).map((h) => [h.channel, h.note])).toEqual([
			['ui', 'Approved'],
			['ui', null],
			['mcp', null]
		]);
	});

	it('approving a selection can take AI proposals too, accepting each first (#155)', () => {
		const [b, i] = unitCards(app, e.id).map((c) => c.unitId) as [string, string];
		const p = proposeFinding(app, ai, e.id, b, { findingValueId: value('obs'), rationale: 'Outdated' });
		const d = saveDraft(app, human, e.id, i, { findingValueId: value('na'), rationale: 'Not received' });
		const r = approveFindings(app, human, e.id, [p.id, d.id], { acceptProposals: true });
		expect(r).toEqual({ done: 2, skipped: [] });
		expect(getItemHistory(app, 'finding', p.id).map((h) => h.note)).toEqual([
			'Approved',
			'Proposal accepted as draft',
			null
		]);
	});

	it('a Not verified finding names its limitations; approving one without makes it from the finding (#162)', () => {
		const [b, i] = unitCards(app, e.id).map((c) => c.unitId) as [string, string];
		const l = addLimitation(app, human, e.id, {
			text: 'The leaver list was confirmed but not handed over',
			reason: 'Its existence was assessed, not its content.'
		});
		expect(l.refCode).toBe('L-1');
		expect(() =>
			saveDraft(app, human, e.id, b, { findingValueId: value('na'), limitationIds: ['nope'] })
		).toThrow(/Name limitations of this engagement/);
		const named = saveDraft(app, human, e.id, b, {
			findingValueId: value('na'),
			rationale: 'Not handed over',
			limitationIds: [l.id]
		});
		expect(approveFinding(app, human, e.id, named.id).limitationIds).toEqual([l.id]);
		expect(listLimitations(app, e.id)).toHaveLength(1);
		expect(() => removeLimitation(app, human, e.id, l.id)).toThrow(
			/named by F-\d+\. Take it off that finding first/
		);

		const bare = saveDraft(app, human, e.id, i, {
			findingValueId: value('na'),
			rationale: 'Review records missing'
		});
		const approved = approveFinding(app, human, e.id, bare.id);
		const made = listLimitations(app, e.id).find((x) => x.id === approved.limitationIds[0])!;
		expect(made).toMatchObject({ refCode: 'L-2', reason: 'Review records missing', proposed: false });
		expect(made.text).toMatch(/^Art\. 21\(2\)\(i\) .*: not verified\.$/);
	});

	it('links show from both ends and can be removed; rejecting a proposed limitation takes it off open findings (#187)', () => {
		const unit = unitCards(app, e.id)[0]!.unitId;
		const l = addLimitation(app, ai, e.id, { text: 'HR sample not handed over', reason: 'Not received' });
		expect(l.proposed).toBe(true);
		const f = saveDraft(app, human, e.id, unit, {
			findingValueId: value('na'),
			rationale: 'Not handed over',
			limitationIds: [l.id]
		});
		const fromLimitation = itemLinks(app, 'limitation', l.id);
		expect(fromLimitation).toEqual([
			expect.objectContaining({
				relation: 'Findings that name it',
				type: 'finding',
				id: f.id,
				removable: true
			})
		]);
		expect(itemLinks(app, 'finding', f.id)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ relation: 'Limitations', id: l.id, removable: true }),
				expect.objectContaining({ relation: 'Assessment unit', id: unit, removable: false })
			])
		);
		// Removed from the limitation's end: a new version of the finding.
		unlinkItem(app, human, fromLimitation[0]!.key, e.id);
		expect(itemLinks(app, 'limitation', l.id)).toEqual([]);
		expect(getItemHistory(app, 'finding', f.id)[0]!.note).toMatch(/^Link removed: L-1 /);
		expect(() => unlinkItem(app, human, `finding.assessment_unit_id:${f.id}:${unit}`, e.id)).toThrow(
			/part of the item/
		);

		// Named by an approved finding: reopen it first. Named by an open one: rejecting takes it off.
		saveDraft(app, human, e.id, unit, { limitationIds: [l.id] });
		approveFinding(app, human, e.id, f.id);
		expect(() => rejectLimitation(app, human, e.id, l.id)).toThrow(/Reopen it first/);
		expect(() => unlinkItem(app, human, `finding.limitation_ids:${f.id}:${l.id}`, e.id)).toThrow(/locked/);
		reopenFinding(app, human, e.id, f.id);
		rejectLimitation(app, human, e.id, l.id);
		expect(listLimitations(app, e.id)).toEqual([]);
		expect(itemLinks(app, 'finding', f.id).some((x) => x.relation === 'Limitations')).toBe(false);
	});

	it('a shared requirement lists only the links of the engagement it is opened in (#187)', () => {
		const x = leaverList();
		const req = x.requirementIds[0]!;
		expect(itemLinks(app, 'requirement', req).map((l) => l.relation)).toEqual(['Source']);
		expect(itemLinks(app, 'requirement', req, e.id)).toEqual(
			expect.arrayContaining([expect.objectContaining({ relation: 'Planned evidence', id: x.id })])
		);
		expect(itemLinks(app, 'evidence_item', x.id)).toEqual(
			expect.arrayContaining([expect.objectContaining({ relation: 'Event', id: ev.id, removable: false })])
		);
	});

	it('an observation or opportunity for improvement can be proposed while a suspected issue is open (#145)', () => {
		leaverList();
		const unit = unitCards(app, e.id)[1]!.unitId;
		addNote(app, human, e.id, ev.id, {
			type: 'issue',
			text: 'No review in H1',
			mentions: [{ type: 'requirement', id: req('i'), label: 'Art. 21(2)(i)' }]
		});
		for (const code of ['c', 'cp', 'cn'])
			expect(() =>
				proposeFinding(app, ai, e.id, unit, { findingValueId: value(code), rationale: 'Looks fine' })
			).toThrow(/suspected issue/);
		expect(
			proposeFinding(app, ai, e.id, unit, { findingValueId: value('obs'), rationale: 'Review not evidenced' })
				.value
		).toMatchObject({ code: 'obs', isNonconformity: false });
		expect(
			proposeFinding(app, ai, e.id, unit, { findingValueId: value('ofi'), rationale: 'Automate the review' })
				.value
		).toMatchObject({ code: 'ofi', isNonconformity: false });
	});

	it('missing evidence never makes a non-conformity', () => {
		const item = leaverList();
		const unit = unitCards(app, e.id)[1]!.unitId;
		expect(() =>
			saveDraft(app, human, e.id, unit, {
				findingValueId: value('major'),
				rationale: 'No leaver list',
				evidenceItemIds: [item.id]
			})
		).toThrow(/no reasonable assurance/);
		expect(() => saveDraft(app, human, e.id, unit, { findingValueId: value('minor') })).toThrow(
			/no reasonable assurance/
		);
		expect(
			saveDraft(app, human, e.id, unit, { findingValueId: value('na'), rationale: 'No leaver list' }).value
				?.code
		).toBe('na');
	});

	it('approve all drafts in one action; reject a proposal; phase 8 counts conclusions', () => {
		const [b, i] = unitCards(app, e.id);
		saveDraft(app, human, e.id, b!.unitId, {
			findingValueId: value('c'),
			rationale: 'Incident log reviewed'
		});
		const p = proposeFinding(app, ai, e.id, i!.unitId, { findingValueId: value('na') });
		rejectProposal(app, human, e.id, p.id);
		saveDraft(app, human, e.id, i!.unitId, { findingValueId: value('cn'), rationale: 'Minor gaps' });
		expect(approveAllDrafts(app, human, e.id)).toBe(2);
		const o = engagementOverview(app, e.id);
		const approve = o.path.steps[4]!.subs.find((x) => x.key === 'approve')!;
		expect(approve).toMatchObject({ number: '5.2', done: true, fact: '2 of 2 assessment units approved' });
		expect(o.path.steps[4]!.subs.find((x) => x.key === 'propose')!.done).toBe(true);
		// 5.3 waits for the findings report.
		expect(o.path.steps[4]!.state).not.toBe('done');
	});
});

describe('requirements named as a model writes them (#118)', () => {
	it('finds a requirement by its bare reference, with or without its title, within the engagement', () => {
		expect(resolveRequirementRef(app, 'Art. 21(2)(b)', { engagementId: e.id })).toBe(req('b'));
		expect(resolveRequirementRef(app, 'Art. 21(2)(i) Human resources security', { engagementId: e.id })).toBe(
			req('i')
		);
		expect(resolveRequirementRef(app, 'nis2:Art. 21(2)(b) Incident handling')).toBe(req('b'));
		// Not selected here: not found within the engagement, but found in the library.
		expect(() => resolveRequirementRef(app, 'Art. 21(2)(c)', { engagementId: e.id })).toThrow(
			'No requirement'
		);
		expect(resolveRequirementRef(app, 'Art. 21(2)(c)')).toBe(req('c'));
		// Two sources with the same reference: the error lists both.
		importSourceYaml(
			app,
			human,
			'id: twin\ntitle: Twin source\ntype: standard\nrequirements:\n  - { id: "Art. 21(2)(b)", title: Twin incident handling }\n'
		);
		const twin = findRequirement(app, getSourceByCode(app, 'twin')!.id, 'Art. 21(2)(b)')!.id;
		selectRequirements(app, human, e.id, [twin]);
		expect(() => resolveRequirementRef(app, 'Art. 21(2)(b)', { engagementId: e.id })).toThrow(
			'"Art. 21(2)(b)" matches several requirements: '
		);
	});

	it('resolves note mentions by reference, INT code, document title, role and evidence text', async () => {
		const rule = addInternal(app, human, e.id, { title: 'Leavers disabled within a day' });
		const item = leaverList();
		const doc = await upload('access-policy.txt', 'Access policy');
		const { note } = addNote(app, ai, e.id, ev.id, {
			text: 'Discussed the leaver process.',
			mentions: [
				{ type: 'requirement', id: '', label: 'Art. 21(2)(i) Human resources security' },
				{ type: 'requirement', id: rule.refCode, label: rule.refCode },
				{ type: 'artifact', id: 'access-policy.txt', label: 'access-policy.txt' },
				{ type: 'person', id: 'Head of IT', label: 'Head of IT' },
				{ type: 'evidence_item', id: 'Leaver list for 2026', label: 'Leaver list for 2026' }
			]
		});
		expect(note.mentions.map((m) => [m.type, m.id])).toEqual([
			['requirement', req('i')],
			['internal_requirement', rule.id],
			['artifact', doc.id],
			['person', head.id],
			['evidence_item', item.id]
		]);
		// What names nothing known is refused, with the forms to use.
		expect(() =>
			addNote(app, ai, e.id, ev.id, {
				text: 'x',
				mentions: [{ type: 'requirement', id: 'A.8.23', label: 'A.8.23 Web filtering' }]
			})
		).toThrow('Mention a selected requirement by its id or reference');
	});
});

describe('gaps in approved findings, filled from the checks (#194)', () => {
	/** Approved before statements and limitations were asked for: an observation and a Not verified one. */
	function legacy() {
		const [b, i] = unitCards(app, e.id).map((c) => c.unitId) as [string, string];
		const obs = approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, b, { findingValueId: value('obs'), rationale: 'Policy is outdated.' }).id
		);
		const na = approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, i, { findingValueId: value('na'), rationale: 'Leaver list not received.' })
				.id
		);
		app.sqlite.prepare("UPDATE finding SET limitation_ids = '[]' WHERE id = ?").run(na.id);
		return { obs, na };
	}

	it('lists each gap in the checks, and a person fills it without reopening', () => {
		const { obs, na } = legacy();
		const checks = reportChecks(app, e.id);
		const gaps = checks.flatMap((c) => c.gaps.map((g) => `${c.key}:${g.gap}:${g.findingId}`));
		expect(gaps).toEqual([`findings:statement:${obs.id}`, `scope:limitations:${na.id}`]);
		expect(checks.find((c) => c.key === 'scope')!.problems).toContain(
			`${na.refCode} ${unitCards(app, e.id).find((c) => c.finding?.id === na.id)!.refCode} is Not verified without a limitation.`
		);

		expect(() => fillFindingGap(app, ai, e.id, obs.id, { statement: 'x' })).toThrow(ForbiddenError);
		const s = fillFindingGap(app, human, e.id, obs.id, { statement: 'The policy dates from 2019 (DOC-01).' });
		expect(s).toMatchObject({ status: 'approved', statement: 'The policy dates from 2019 (DOC-01).' });
		expect(getItemHistory(app, 'finding', obs.id)[0]!.note).toBe('Statement added after approval');
		// Only a gap: a statement that is there, the grade and the rationale stay locked.
		expect(() => fillFindingGap(app, human, e.id, obs.id, { statement: 'Other' })).toThrow(/Reopen/);
		expect(() => saveDraft(app, human, e.id, s.unitId, { rationale: 'changed' })).toThrow(/locked/);
		expect(() => fillFindingGap(app, human, e.id, obs.id, { limitationIds: ['x'] })).toThrow(
			/not Not verified/
		);

		const l = addLimitation(app, human, e.id, { text: 'Leaver list not handed over' });
		const n = fillFindingGap(app, human, e.id, na.id, { limitationIds: [l.id] });
		expect(n).toMatchObject({ status: 'approved', limitationIds: [l.id] });
		expect(reportChecks(app, e.id).flatMap((c) => c.gaps)).toEqual([]);
	});

	it('AI proposes what fills a gap; it waits on the approved finding until a person accepts it', () => {
		const { obs, na } = legacy();
		const p = proposeFindingGap(app, ai, e.id, obs.refCode!, { statement: 'The policy dates from 2019.' });
		expect(p).toMatchObject({
			status: 'approved',
			statement: null,
			proposedStatement: 'The policy dates from 2019.'
		});
		expect(() => proposeFindingGap(app, ai, e.id, obs.refCode!, { limitationIds: ['x'] })).toThrow(
			/needs no limitation/
		);
		// AI's new limitation is proposed; accepting the finding's proposal accepts it too.
		const l = addLimitation(app, ai, e.id, { text: 'Leaver list not handed over' });
		expect(l.proposed).toBe(true);
		proposeFindingGap(app, ai, e.id, na.id, { limitationIds: [l.id] });
		expect(
			reportChecks(app, e.id).flatMap((c) =>
				c.gaps.map((g) => g.proposedStatement ?? g.proposedLimitationIds[0])
			)
		).toEqual(['The policy dates from 2019.', l.id]);
		expect(() => reviewFindingGap(app, ai, e.id, obs.id, 'statement', 'accept')).toThrow(ForbiddenError);
		const rejected = reviewFindingGap(app, human, e.id, obs.id, 'statement', 'reject');
		expect(rejected).toMatchObject({ statement: null, proposedStatement: null });
		proposeFindingGap(app, ai, e.id, obs.id, { statement: 'Again.' });
		expect(acceptAllFindingGaps(app, human, e.id, 'statement')).toBe(1);
		expect(acceptAllFindingGaps(app, human, e.id, 'limitations')).toBe(1);
		expect(listLimitations(app, e.id).find((x) => x.id === l.id)!.proposed).toBe(false);
		const cards = unitCards(app, e.id);
		expect(cards.map((c) => c.finding!.statement ?? c.finding!.limitationIds[0])).toEqual(['Again.', l.id]);
	});

	it('a statement that gives advice is a gap: moved to the recommendation by hand or by AI (#236)', () => {
		const { obs } = legacy();
		const advice = 'The policy dates from 2019 (DOC-01). It should be reviewed every year.';
		fillFindingGap(app, human, e.id, obs.id, { statement: advice });
		const check = () => reportChecks(app, e.id).find((c) => c.key === 'advice')!;
		expect(check().gaps.map((g) => [g.gap, g.findingId])).toEqual([['advice', obs.id]]);
		const row = () => requirementsToReport(app, e.id).find((r) => r.findingId === obs.id)!;
		expect(row()).toMatchObject({ kinds: ['advice'], missing: ['Statement gives advice'] });
		expect(splitAdvice(advice, null)).toEqual({
			statement: 'The policy dates from 2019 (DOC-01).',
			recommendation: 'It should be reviewed every year.'
		});

		// AI proposes both; the finding keeps its statement, approval and grade until a person accepts.
		expect(() =>
			proposeFindingGap(app, ai, e.id, obs.refCode!, { statement: 'We recommend a review.' })
		).toThrow(/still gives advice \(“recommend”\)/);
		const p = proposeFindingGap(app, ai, e.id, obs.refCode!, {
			statement: 'The policy dates from 2019 (DOC-01).',
			recommendation: 'Review the policy every year.'
		});
		expect(p).toMatchObject({
			status: 'approved',
			statement: advice,
			proposedStatement: 'The policy dates from 2019 (DOC-01).',
			proposedRecommendation: 'Review the policy every year.'
		});
		expect(() => reviewFindingGap(app, ai, e.id, obs.id, 'advice', 'accept')).toThrow(ForbiddenError);
		expect(reviewFindingGap(app, human, e.id, obs.id, 'advice', 'reject')).toMatchObject({
			statement: advice,
			proposedStatement: null,
			proposedRecommendation: null
		});

		// By hand: refused while the statement still gives advice; the approval stays, the history says so.
		expect(() => separateAdvice(app, human, e.id, obs.id, { statement: advice, recommendation: '' })).toThrow(
			/still gives advice \(“should”\)/
		);
		expect(() => separateAdvice(app, ai, e.id, obs.id, { statement: 'x', recommendation: '' })).toThrow(
			ForbiddenError
		);
		const s = separateAdvice(app, human, e.id, obs.id, splitAdvice(advice, null));
		expect(s).toMatchObject({
			status: 'approved',
			statement: 'The policy dates from 2019 (DOC-01).',
			recommendation: 'It should be reviewed every year.'
		});
		expect(getItemHistory(app, 'finding', obs.id)[0]!.note).toBe(
			'Advice moved to the recommendation after approval'
		);
		expect(check()).toMatchObject({ ok: true, gaps: [] });
		// The rest stays locked.
		expect(() => saveDraft(app, human, e.id, s.unitId, { rationale: 'changed' })).toThrow(/locked/);

		// Accept all of AI's separations at once.
		app.sqlite.prepare('UPDATE finding SET statement = ? WHERE id = ?').run(advice, obs.id);
		proposeFindingGap(app, ai, e.id, obs.id, { statement: 'Dated 2019.', recommendation: 'Review it.' });
		expect(acceptAllFindingGaps(app, human, e.id, 'advice')).toBe(1);
		expect(row()).toMatchObject({ statement: 'Dated 2019.', recommendation: 'Review it.', kinds: [] });
	});

	it('a requirement is excluded from the scope on its own, with the reason the report prints (#201)', () => {
		const { obs, na } = legacy();
		const unit = unitCards(app, e.id).find((c) => c.finding?.id === na.id)!;
		const exclusionsMissing = 'The exclusions are not written (say “None” if nothing was left out).';
		expect(reportChecks(app, e.id).find((c) => c.key === 'scope')!.problems).toContain(exclusionsMissing);

		// AI proposes; only a person excludes.
		expect(() => excludeUnits(app, ai, e.id, [unit.unitId], { reason: 'x' })).toThrow(ForbiddenError);
		const p = proposeExclusion(app, ai, e.id, unit.unitId, 'Handled by the group HR function.');
		expect(p).toMatchObject({
			excludedReason: null,
			proposedExclusionReason: 'Handled by the group HR function.'
		});
		expect(() => reviewExclusion(app, ai, e.id, unit.unitId, 'accept')).toThrow(ForbiddenError);
		const u = reviewExclusion(app, human, e.id, unit.unitId, 'accept');
		expect(u).toMatchObject({
			excludedReason: 'Handled by the group HR function.',
			proposedExclusionReason: null
		});
		expect(getItemHistory(app, 'assessment_unit', unit.unitId)[0]!.note).toBe(
			'Excluded from the audit scope'
		);

		const md = buildFindingsReport(app, e.id).markdown;
		expect(md).toContain('Excluded from this audit, so outside the conformity opinion:');
		expect(md).toContain(`| ${unit.refCode} ${unit.title} | Handled by the group HR function. |`);
		// Outside the opinion: nothing more is asked of it, and it states the exclusions.
		const checks = reportChecks(app, e.id);
		expect(checks.flatMap((c) => c.gaps.map((g) => g.findingId))).toEqual([obs.id]);
		expect(checks.find((c) => c.key === 'scope')!.problems).not.toContain(exclusionsMissing);
		const row = requirementsToReport(app, e.id).find((r) => r.unitId === unit.unitId)!;
		expect(row).toMatchObject({ kinds: ['excluded'], needs: false, status: { label: 'Excluded' } });

		// Reversible: back in scope it needs its limitation again.
		includeUnit(app, human, e.id, unit.unitId);
		expect(requirementsToReport(app, e.id).find((r) => r.unitId === unit.unitId)!.kinds).toContain(
			'limitation'
		);
		expect(() => excludeUnits(app, human, e.id, [unit.unitId], { reason: ' ' })).toThrow(/Say why/);
	});

	it('the requirements list says what each needs; one limitation is named for several at once (#201)', () => {
		const { obs, na } = legacy();
		const rows = requirementsToReport(app, e.id);
		const of = (id: string) => rows.find((r) => r.findingId === id)!;
		expect(of(obs.id)).toMatchObject({ kinds: ['statement'], needs: true, missing: ['No statement'] });
		expect(of(na.id)).toMatchObject({
			kinds: ['limitation'],
			needs: true,
			status: { label: 'No reasonable assurance' }
		});
		expect(rows.filter((r) => !r.findingId).every((r) => r.kinds.includes('finding'))).toBe(true);

		expect(() => nameLimitation(app, ai, e.id, [na.id], { text: 'x' })).toThrow(ForbiddenError);
		expect(() => nameLimitation(app, human, e.id, [na.id], {})).toThrow(/Choose a limitation/);
		// Choosing a limitation AI proposed accepts it; the finding stays approved.
		const proposed = addLimitation(app, ai, e.id, { text: 'Leaver list not handed over' });
		const r = nameLimitation(app, human, e.id, [na.id], { limitationId: proposed.id });
		expect(r).toMatchObject({ named: 1, limitation: { id: proposed.id, proposed: false } });
		expect(getItemHistory(app, 'finding', na.id)[0]!.note).toBe('Limitation named after approval');
		expect(requirementsToReport(app, e.id).find((x) => x.findingId === na.id)!.kinds).toEqual([]);
		// A new one is written in place, on a finding that still names none.
		expect(() => nameLimitation(app, human, e.id, [na.id], { text: 'Again' })).toThrow(
			/names a limitation already/
		);
	});
});
