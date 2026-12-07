#!/usr/bin/env node
// Fill in what earlier in-app AI runs cost (#159), from the AI gateway's spend logs.
//
//   node scripts/gateway-keys.mjs spend-logs [--since 2026-11-01]  (on the tenant host, with the master key)
//     | docker exec -i <instance> node scripts/import-ai-usage.mjs
//
// Reads the calls (JSON, as gateway-keys.mjs prints them) on standard input. Each instance has a key
// of its own, so every call is this instance's; each is given to the AI run that was going at its time,
// or recorded as not tied to an engagement (model checks). Calls already recorded, by the gateway's call
// id, are skipped. Usage data, like the runs: written once, never changed.
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** A call may start a moment before the run is written, and the run may be marked finished a little late. */
const BEFORE_MS = 5_000;
const AFTER_MS = 60_000;

/**
 * @typedef {{ request_id: string, model: string, spend: number | null, prompt_tokens: number | null, completion_tokens: number | null, start_time: string }} Call
 * @typedef {{ id: string, engagement_id: string | null, user_id: string, action: string, model: string, created_at: number, finished_at: number | null, updated_at: number }} Run
 */

/**
 * The run each call belongs to: the one going at its time, the same model first, the latest started
 * when runs overlap; null when none was.
 * @param {Call} call @param {Run[]} runs @returns {Run | null}
 */
export function runOf(call, runs) {
	const t = Date.parse(call.start_time);
	const going = runs.filter(
		(r) => t >= r.created_at - BEFORE_MS && t <= (r.finished_at ?? r.updated_at) + AFTER_MS
	);
	if (!going.length) return null;
	const same = going.filter((r) => r.model === call.model);
	const pick = same.length ? same : going;
	return pick.reduce((a, b) => (b.created_at > a.created_at ? b : a));
}

/**
 * @param {import('better-sqlite3').Database} db @param {Call[]} calls
 * @returns {{ added: number, already: number, unplaced: number }}
 */
export function importCalls(db, calls) {
	const runs = /** @type {Run[]} */ (
		db
			.prepare(
				'SELECT id, engagement_id, user_id, action, model, created_at, finished_at, updated_at FROM ai_job'
			)
			.all()
	);
	const insert = db.prepare(
		`INSERT INTO ai_usage (id, job_id, engagement_id, user_id, action, model, prompt_tokens, completion_tokens, cost, request_id, source, at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'gateway_log', ?)
		 ON CONFLICT (request_id) DO NOTHING`
	);
	let added = 0;
	let already = 0;
	let unplaced = 0;
	db.transaction(() => {
		for (const c of calls) {
			if (!c.request_id || Number.isNaN(Date.parse(c.start_time))) continue;
			const run = runOf(c, runs);
			const r = insert.run(
				randomUUID(),
				run?.id ?? null,
				run?.engagement_id ?? null,
				run?.user_id ?? null,
				run?.action ?? null,
				c.model || run?.model || 'unknown',
				c.prompt_tokens,
				c.completion_tokens,
				c.spend,
				c.request_id,
				Date.parse(c.start_time)
			);
			if (r.changes === 0) already++;
			else {
				added++;
				if (!run) unplaced++;
			}
		}
	})();
	return { added, already, unplaced };
}

/** @param {{ added: number, already: number, unplaced: number }} r */
export function summary(r) {
	return `${r.added} ${r.added === 1 ? 'call' : 'calls'} added (${r.unplaced} not tied to an AI run), ${r.already} already recorded.`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	try {
		const dbPath = path.join(path.resolve(process.env.DATA_DIR ?? 'data'), 'app.db');
		if (!existsSync(dbPath)) throw new Error(`No database at ${dbPath}. Is DATA_DIR right?`);
		const input = readFileSync(0, 'utf8').trim();
		const calls = input ? JSON.parse(input) : [];
		if (!Array.isArray(calls))
			throw new Error('Give the calls as a JSON list, as gateway-keys.mjs spend-logs prints them.');
		const db = new Database(dbPath);
		db.pragma('busy_timeout = 5000');
		try {
			console.log(summary(importCalls(db, calls)));
		} finally {
			db.close();
		}
	} catch (e) {
		console.error(e instanceof Error ? e.message : e);
		process.exit(1);
	}
}
