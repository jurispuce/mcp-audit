import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { findingScaleOf, setReportBasis, updateEngagement, type Engagement } from './engagements';
import { approveFinding, listFindings, saveDraft, unitCards } from './findings';
import { getItemHistory } from './items';
import { listEvidence, updateEvidence } from './planning';
import { listProposals } from './proposals';
import { buildFindingsReport } from './reports';
import {
	acceptResponse,
	answerable,
	issueReportVersion,
	listReportVersions,
	listResponses,
	recordResponse,
	rejectResponse,
	responsesForReport,
	settleDispute
} from './responses';
import { seedTestData } from './seed';
import { createUser } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let dir: string;
let e: Engagement;
let human: Actor;
const previous = process.env.DATA_DIR;
const value = (code: string) => findingScaleOf(app, e.id).find((v) => v.code === code)!.id;

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-resp-'));
	process.env.DATA_DIR = dir;
	app = createTestDatabase();
	const seeded = await seedTestData(app, { TEST_SEED_ENABLED: 'true', DATA_DIR: dir });
	human = { userId: seeded.users.find((u) => u.role === 'admin')!.id, channel: 'ui' };
	e = updateEngagement(app, human, seeded.engagement.id, seeded.engagement.version, {
		report_language: 'en'
	});
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
	process.env.DATA_DIR = previous;
});

function nonconformity() {
	const c = unitCards(app, e.id).find((x) => x.refCode === 'Art. 21(2)(i)')!;
	const item = c.evidence[0]!;
	updateEvidence(app, human, e.id, item.id, listEvidence(app, e.id).find((x) => x.id === item.id)!.version, {
		status: 'received'
	});
	const f = saveDraft(app, human, e.id, c.unitId, {
		findingValueId: value('minor'),
		statement: 'Three leaver accounts were still active.',
		evidenceItemIds: [item.id]
	});
	return approveFinding(app, human, e.id, f.id);
}

describe('the auditee’s answers and report versions (#166)', () => {
	it('records an answer per approved non-conformity; AI’s answers wait to be accepted', () => {
		const f = nonconformity();
		expect(answerable(app, e.id).map((x) => x.id)).toEqual([f.id]);
		const ai = { userId: human.userId, agent: 'Claude', channel: 'mcp' as const };
		const proposed = recordResponse(app, ai, e.id, f.id, {
			decision: 'accepted',
			correction: 'Disabled the accounts.',
			owner: 'Head of IT',
			due_date: '2027-01-31'
		});
		expect(proposed.proposed).toBe(true);
		expect(listProposals(app, e.id, 'response')).toHaveLength(1);
		expect(responsesForReport(app, e.id, 'en').size).toBe(0);
		rejectResponse(app, human, e.id, proposed.id);
		expect(listResponses(app, e.id)).toEqual([]);

		const again = recordResponse(app, ai, e.id, f.id, {
			decision: 'accepted',
			root_cause: 'No contractor process.'
		});
		acceptResponse(app, human, e.id, again.id);
		expect(responsesForReport(app, e.id, 'en').get(f.id)).toMatchObject({
			decision: 'Accepted',
			rootCause: 'No contractor process.'
		});
		expect(() => recordResponse(app, human, e.id, f.id, { decision: 'disputed' })).toThrow(
			/Say why the auditee disputes it/
		);
		expect(() => recordResponse(app, human, e.id, f.id, { decision: 'accepted', due_date: 'soon' })).toThrow(
			/YYYY-MM-DD/
		);
	});

	it('a disputed grade is upheld or changed by the auditor, with a reason, in the finding’s history', () => {
		const f = nonconformity();
		recordResponse(app, human, e.id, f.id, {
			decision: 'disputed',
			dispute_reason: 'Two were contractors on leave.'
		});
		expect(() => settleDispute(app, human, e.id, f.id, { outcome: 'upheld', reason: '' })).toThrow(
			/Give the reason/
		);
		const ai = { userId: human.userId, agent: 'Claude', channel: 'mcp' as const };
		expect(() => settleDispute(app, ai, e.id, f.id, { outcome: 'upheld', reason: 'x' })).toThrow();
		const r = settleDispute(app, human, e.id, f.id, {
			outcome: 'changed',
			valueId: value('obs'),
			reason: 'Two accounts belong to contractors on leave; one slip remains.'
		});
		expect(r).toMatchObject({ disputeOutcome: 'changed', disputeNote: expect.stringContaining('one slip') });
		const after = listFindings(app, e.id).find((x) => x.id === f.id)!;
		expect(after).toMatchObject({ status: 'approved', value: { code: 'obs' } });
		expect(
			getItemHistory(app, 'finding', f.id)
				.map((h) => h.note)
				.slice(0, 3)
		).toEqual(['Approved', null, 'Reopened']);
		expect(responsesForReport(app, e.id, 'en').get(f.id)!.decision).toBe(
			'Disputed: Two were contractors on leave. (grade changed: Two accounts belong to contractors on leave; one slip remains.)'
		);
	});

	it('issues 1.0 and then 1.1 with the answers and a change log; a failing check needs a lead auditor’s reason', async () => {
		const f = nonconformity();
		const files = path.join(dir, 'files');
		await expect(issueReportVersion(app, human, files, e.id, { change: 'Draft' })).rejects.toThrow(
			/checks fail before sending/
		);
		const { user } = await createUser(app, human, { name: 'Bo', email: 'bo@example.test', role: 'auditor' });
		await expect(
			issueReportVersion(app, { userId: user.id, channel: 'ui' }, files, e.id, {
				change: 'Draft',
				overrideReason: 'Urgent'
			})
		).rejects.toThrow(/lead auditor can still issue it/);
		const v1 = await issueReportVersion(app, human, files, e.id, {
			change: 'Draft for the auditee’s response.',
			overrideReason: 'The board meets tomorrow; the open requirements follow in 1.1.'
		});
		expect(v1).toMatchObject({ label: '1.0', overrideReason: expect.stringContaining('board meets') });

		recordResponse(app, human, e.id, f.id, {
			decision: 'accepted',
			correction: 'Disabled the three accounts.',
			action: 'HR sends contractor leavers to IT.',
			owner: 'Head of IT',
			due_date: '2027-01-31'
		});
		setReportBasis(app, human, e.id, { verdict: 'The leaver process needs attention.' });
		const v2 = await issueReportVersion(app, human, files, e.id, {
			change: 'Management answers received.',
			overrideReason: 'Remaining requirements are out of this round.'
		});
		expect(v2.label).toBe('1.1');
		expect(listReportVersions(app, e.id).map((v) => v.label)).toEqual(['1.0', '1.1']);
		const md = buildFindingsReport(app, e.id, {
			version: '1.1',
			changes: listReportVersions(app, e.id).map((v) => ({
				version: v.label,
				date: v.issuedOn,
				change: v.change
			})),
			responses: responsesForReport(app, e.id, 'en')
		}).markdown;
		expect(md).toContain('**Report version:** 1.1');
		expect(md).toMatch(
			/\| 1\.0 \| .* \| Draft for the auditee’s response\. \|\n\| 1\.1 \| .* \| Management answers received\. \|/
		);
		expect(md).toContain('| Corrective action | HR sends contractor leavers to IT. |');
		expect(md).toContain('| Owner | Head of IT |');
	});
});
