import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { usageOf } from '#lib/ai/llm.ts';
import { money } from '#lib/format.ts';
import { createJob } from './jobs';
import { assignModels, checkModel, saveGateway } from './ai-settings';
import { engagementCost, engagementCostTotal, instanceCost, recordUsage } from './ai-usage';
import type { Engagement } from './engagements';
import { seedTestData } from './seed';
import type { Actor } from './write';
import { fakeLlmFetch } from '../../../e2e/fake-llm.mjs';
import type { FetchLike } from '#lib/ai/llm.ts';

let app: AppDatabase;
let dir: string;
let e: Engagement;
let human: Actor;
const previous = process.env.DATA_DIR;

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-usage-'));
	process.env.DATA_DIR = dir;
	app = createTestDatabase();
	const seeded = await seedTestData(app, { TEST_SEED_ENABLED: 'true', DATA_DIR: dir });
	e = seeded.engagement;
	human = { userId: seeded.users.find((u) => u.role === 'admin')!.id, channel: 'ui' };
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
	process.env.DATA_DIR = previous;
});

const call = (over: Partial<Parameters<typeof recordUsage>[1]> = {}) =>
	recordUsage(app, {
		jobId: null,
		engagementId: e.id,
		userId: human.userId,
		action: 'propose_findings',
		model: 'claude-sonnet',
		promptTokens: 1000,
		completionTokens: 200,
		cost: 0.05,
		requestId: null,
		source: 'live',
		at: new Date('2026-12-07T10:00:00Z'),
		...over
	});

describe('AI usage (#157)', () => {
	it('reads tokens from the answer and cost and call id from LiteLLM’s headers', () => {
		const headers = new Headers({ 'x-litellm-response-cost': '0.0125', 'x-litellm-call-id': 'abc' });
		expect(usageOf({ usage: { prompt_tokens: 20, completion_tokens: 5 } }, headers)).toEqual({
			promptTokens: 20,
			completionTokens: 5,
			cost: 0.0125,
			requestId: 'abc'
		});
		expect(usageOf({}, new Headers())).toEqual({
			promptTokens: null,
			completionTokens: null,
			cost: null,
			requestId: null
		});
		expect(usageOf({}, new Headers({ 'x-litellm-response-cost': 'n/a' })).cost).toBeNull();
	});

	it('sums by model and action, counts a call id once, and says which calls had no price', async () => {
		saveGateway(app, human, { baseUrl: 'http://fake' });
		await checkModel(app, human, 'fake-tools', { fetch: fakeLlmFetch() as FetchLike, env: {} });
		assignModels(app, human, { default: 'fake-tools' });
		const job = createJob(app, human, { action: 'derive_roles', context: { engagement_id: e.id } }, {});
		expect(call({ jobId: job.id, action: 'derive_roles', requestId: 'r1' })).toBe(true);
		expect(call({ jobId: job.id, action: 'derive_roles', requestId: 'r1' })).toBe(false);
		call({ model: 'claude-haiku', cost: 0.01, requestId: 'r2' });
		call({ model: 'claude-haiku', cost: null, requestId: 'r3' });
		call({ engagementId: null, action: null, cost: 0.002, requestId: 'r4' });

		const c = engagementCost(app, e.id);
		expect(c).toMatchObject({ calls: 3, tokens: 3600, unpriced: 1 });
		expect(c.total).toBeCloseTo(0.06);
		expect(c.byModel.map((l) => [l.label, l.calls, Number(l.cost.toFixed(2))])).toEqual([
			['claude-sonnet', 1, 0.05],
			['claude-haiku', 2, 0.01]
		]);
		expect(c.byAction.map((l) => l.label)).toEqual(['Derive roles from documents', 'Propose finding(s)']);
		expect(c.runs).toHaveLength(1);
		expect(c.runs[0]).toMatchObject({ label: 'Derive roles from documents', calls: 1, recorded: true });
		expect(engagementCostTotal(app, e.id)).toBeCloseTo(0.06);

		const all = instanceCost(app);
		expect(all.total).toBeCloseTo(0.062);
		expect(all.byEngagement.map((l) => l.label)).toEqual([
			e.name,
			'Not tied to an engagement (model checks and other calls)'
		]);
	});

	it('writes money for people', () => {
		expect(money(0)).toBe('$0.00');
		expect(money(0.004)).toBe('<$0.01');
		expect(money(12.345)).toBe('$12.35');
	});
});
