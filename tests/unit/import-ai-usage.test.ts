import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { importCalls, runOf, summary } from '../../scripts/import-ai-usage.mjs';
import { createTestDatabase } from '#lib/db/test-db.ts';

/** #159: the gateway's logged calls given to the in-app AI run each belongs to. */
const T = (s: string) => Date.parse(`2026-12-01T${s}Z`);
const run = (id: string, from: string, to: string | null, model = 'claude-sonnet') => ({
	id,
	engagement_id: `e-${id}`,
	user_id: 'u1',
	action: 'propose_findings',
	model,
	created_at: T(from),
	finished_at: to ? T(to) : null,
	updated_at: T(to ?? from)
});
const call = (id: string, at: string, model = 'claude-sonnet', spend: number | null = 0.1) => ({
	request_id: id,
	model,
	spend,
	prompt_tokens: 100,
	completion_tokens: 20,
	start_time: `2026-12-01T${at}Z`
});

describe('import AI usage from the gateway’s spend logs (#159)', () => {
	it('gives a call to the run going at its time, the same model first, else to none', () => {
		const runs = [run('a', '10:00:00', '10:05:00'), run('b', '10:03:00', '10:10:00', 'claude-haiku')];
		expect(runOf(call('1', '10:01:00'), runs)?.id).toBe('a');
		expect(runOf(call('2', '10:04:00', 'claude-haiku'), runs)?.id).toBe('b');
		expect(runOf(call('3', '10:04:00'), runs)?.id).toBe('a');
		// A minute of slack after a run is marked finished; a few seconds before it is written.
		expect(runOf(call('4', '10:10:30', 'claude-haiku'), runs)?.id).toBe('b');
		expect(runOf(call('5', '09:59:57'), runs)?.id).toBe('a');
		expect(runOf(call('6', '11:00:00'), runs)).toBeNull();
	});

	it('records each call once, with its run, engagement and cost', () => {
		const app = createTestDatabase();
		const db = app.sqlite as unknown as Database.Database;
		db.prepare(
			`INSERT INTO ai_job (id, action, engagement_id, user_id, model, status, context, steps, cancel_requested, created_at, updated_at, finished_at)
			 VALUES ('j1', 'derive_roles', NULL, 'u1', 'claude-sonnet', 'succeeded', '{}', '[]', 0, ?, ?, ?)`
		).run(T('10:00:00'), T('10:05:00'), T('10:05:00'));
		const calls = [
			call('r1', '10:01:00'),
			call('r2', '10:02:00', 'claude-sonnet', null),
			call('r3', '12:00:00')
		];
		const first = importCalls(db, calls);
		expect(first).toEqual({ added: 3, already: 0, unplaced: 1 });
		expect(summary(first)).toBe('3 calls added (1 not tied to an AI run), 0 already recorded.');
		expect(importCalls(db, calls)).toEqual({ added: 0, already: 3, unplaced: 0 });
		const rows = db
			.prepare('SELECT request_id, job_id, action, cost, source FROM ai_usage ORDER BY at')
			.all();
		expect(rows).toEqual([
			{ request_id: 'r1', job_id: 'j1', action: 'derive_roles', cost: 0.1, source: 'gateway_log' },
			{ request_id: 'r2', job_id: 'j1', action: 'derive_roles', cost: null, source: 'gateway_log' },
			{ request_id: 'r3', job_id: null, action: null, cost: 0.1, source: 'gateway_log' }
		]);
		app.close();
	});
});
