import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import {
	budgetLine,
	budgetRequestBlock,
	listBudgetRequests,
	operatorEmail,
	requestMoreBudget
} from './ai-budget';
import { saveSetting } from './app-settings';
import type { MailTransport } from './email';
import { seedTestData } from './seed';
import type { Actor } from './write';

let app: AppDatabase;
let dir: string;
let admin: Actor;
let auditor: Actor;
const previous = process.env.DATA_DIR;
const ENV = {
	SMTP_HOST: 'mail.example.test',
	SMTP_FROM: 'mcp-audit <audit@example.test>',
	OPERATOR_CONTACT: 'ops@example.test'
};
const instance = { name: 'Baltic Audit', origin: 'https://audit.example.test' };
const usage = { spend: 8.5, budget: 10, resetsAt: null, blocked: false };

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-budget-'));
	process.env.DATA_DIR = dir;
	app = createTestDatabase();
	const seeded = await seedTestData(app, { TEST_SEED_ENABLED: 'true', DATA_DIR: dir });
	admin = { userId: seeded.users.find((u) => u.role === 'admin')!.id, channel: 'ui' };
	auditor = { userId: seeded.users.find((u) => u.role === 'auditor')!.id, channel: 'ui' };
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
	process.env.DATA_DIR = previous;
});

function recorder() {
	const sent: Parameters<MailTransport['sendMail']>[0][] = [];
	const transport: MailTransport = {
		async sendMail(mail) {
			sent.push(mail);
		}
	};
	return { sent, transport };
}

describe('AI budget for admins (#158)', () => {
	it('says what is left, and warns under a fifth, when used up and when switched off', () => {
		expect(budgetLine(null)).toBeNull();
		expect(budgetLine({ spend: 3.2, budget: 10, resetsAt: null, blocked: false })).toEqual({
			text: 'AI budget: $6.80 left of $10.00',
			warn: false
		});
		expect(budgetLine(usage)).toEqual({ text: 'AI budget: $1.50 left of $10.00', warn: true });
		expect(budgetLine({ spend: 12, budget: 10, resetsAt: null, blocked: false })).toEqual({
			text: 'AI budget used up ($10.00)',
			warn: true
		});
		expect(budgetLine({ spend: 4, budget: null, resetsAt: null, blocked: false })!.text).toBe(
			'AI used: $4.00, no limit'
		);
		expect(budgetLine({ spend: 0, budget: 5, resetsAt: null, blocked: true })).toEqual({
			text: 'AI is switched off',
			warn: true
		});
	});

	it('sends the operator the request with the figures, lists it, and refuses another within a day', async () => {
		const { sent, transport } = recorder();
		const now = new Date('2026-12-07T10:00:00Z');
		await expect(
			requestMoreBudget(app, auditor, { amount: '20' }, { env: ENV, transport, now, instance, usage })
		).rejects.toThrow(/Only an admin/);
		await expect(
			requestMoreBudget(app, admin, { amount: 'lots' }, { env: ENV, transport, now, instance, usage })
		).rejects.toThrow(/in US dollars/);

		const r = await requestMoreBudget(
			app,
			admin,
			{ amount: '$20', note: 'Annex A next week' },
			{ env: ENV, transport, now, instance, usage }
		);
		expect(r).toMatchObject({
			amount: 20,
			note: 'Annex A next week',
			used: '$8.50 of $10.00',
			sentTo: 'ops@example.test'
		});
		expect(sent).toHaveLength(1);
		expect(sent[0]!.to).toBe('ops@example.test');
		expect(sent[0]!.text).toContain('Asked for: $20.00 more.');
		expect(sent[0]!.text).toContain('Used now: $8.50 of $10.00.');
		expect(listBudgetRequests(app)).toHaveLength(1);

		const later = new Date('2026-12-07T20:00:00Z');
		expect(budgetRequestBlock(app, ENV, later)).toMatch(/Ask again after a day/);
		await expect(
			requestMoreBudget(app, admin, {}, { env: ENV, transport, now: later, instance, usage })
		).rejects.toThrow(/Ask again after a day/);
		expect(budgetRequestBlock(app, ENV, new Date('2026-12-08T10:00:01Z'))).toBeNull();
	});

	it('goes to the tenant profile’s operator email first, and says why it cannot send without one', () => {
		expect(operatorEmail(app, {})).toBeNull();
		expect(budgetRequestBlock(app, { SMTP_HOST: 'x', SMTP_FROM: 'a@b.test' })).toMatch(/no operator email/);
		expect(budgetRequestBlock(app, { OPERATOR_CONTACT: 'ops@example.test' })).toMatch(/Email is not set up/);
		saveSetting(app, 'instance.profile', { operator: { name: 'Op', contact: 'Call +371 2000 0000' } });
		expect(operatorEmail(app, { OPERATOR_CONTACT: 'ops@example.test' })).toBe('ops@example.test');
		saveSetting(app, 'instance.profile', { operator: { name: 'Op', contact: 'op@host.test' } });
		expect(operatorEmail(app, { OPERATOR_CONTACT: 'ops@example.test' })).toBe('op@host.test');
	});
});
