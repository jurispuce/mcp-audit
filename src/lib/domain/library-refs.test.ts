import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { NotFoundError } from './errors';
import { upsertRequirements } from './library-import';
import {
	closestRefs,
	getRequirement,
	normalizeRef,
	refParts,
	resolveRequirementRef,
	upsertSources
} from './library';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let actor: Actor;
beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Ada',
		email: 'ada@example.test',
		password: 'correct horse battery'
	});
	actor = { userId: a.id, channel: 'ui' };
	upsertSources(app, actor, [{ code: 'lv-mk397', title: 'MK 397', language: 'lv' }]);
	upsertRequirements(app, actor, 'lv-mk397', [
		{ ref: '1. nodaļa', title: 'Vispārīgie jautājumi', auditable: false },
		{ ref: '3, 4, 5', title: 'Piemērojamība', parent: '1. nodaļa', text: 'Tvērums un izņēmumi' },
		{ ref: '18–20', title: 'Pārvaldība', parent: '1. nodaļa', text: 'x' },
		{ ref: '42.1', title: 'Punkts', parent: '1. nodaļa', text: 'x' },
		{ ref: '40 [essential]', title: 'Būtiskie', parent: '1. nodaļa', text: 'x' },
		{ ref: '40 [important]', title: 'Svarīgie', parent: '1. nodaļa', text: 'x' }
	]);
});
afterEach(() => app.close());

const refOf = (ref: string) => getRequirement(app, resolveRequirementRef(app, ref)).refCode;

describe('one reading of references (#264)', () => {
	it('normalizes case, spacing and trailing dots, and splits lists, ranges and roles', () => {
		expect(normalizeRef(' Art. 22 (1). ')).toBe('art. 22(1)');
		expect(refParts('3, 4, 5')).toEqual({ parts: ['3', '4', '5'], role: null });
		expect(refParts('18–20').parts).toEqual(['18', '19', '20']);
		expect(refParts('40 [Essential]')).toEqual({ parts: ['40'], role: 'essential' });
		expect(refParts('Art. 22(1), (2)').parts).toEqual(['art. 22(1)', 'art. 22(2)']);
	});

	it('finds a provision inside a requirement that covers several, and a reference written differently', () => {
		expect(refOf('lv-mk397:4')).toBe('3, 4, 5');
		expect(refOf('lv-mk397:19')).toBe('18–20');
		expect(refOf('lv-mk397:42.1.')).toBe('42.1');
		expect(refOf('lv-mk397:3,4,5')).toBe('3, 4, 5');
		expect(refOf('lv-mk397:40 [essential]')).toBe('40 [essential]');
		expect(() => resolveRequirementRef(app, 'lv-mk397:40')).toThrow(
			/matches several requirements.*40 \[essential\]/
		);
	});

	it('names the closest references and the listing tool when one does not exist', () => {
		expect(() => resolveRequirementRef(app, 'lv-mk397:124')).toThrow(NotFoundError);
		expect(() => resolveRequirementRef(app, 'lv-mk397:42.7')).toThrow(
			/Closest: "lv-mk397:42.1".*list_source_requirements/
		);
	});

	it('reuses a stored reference written differently on import, and warns when a new one is already covered', () => {
		const r = upsertRequirements(app, actor, 'lv-mk397', [
			{ ref: '42.1.', text: 'changed' },
			{ ref: '4', title: 'Duplicate', parent: '1. nodaļa.' }
		]);
		expect(r.requirements.created).toBe(1);
		expect(r.requirements.updated).toBe(1);
		expect(r.warnings.join(' ')).toMatch(/4 is already covered by 3, 4, 5/);
		expect(getRequirement(app, resolveRequirementRef(app, 'lv-mk397:4')).refCode).toBe('4');
	});
});

describe('dots and dashes between reference parts (#271)', () => {
	beforeEach(() => {
		upsertSources(app, actor, [{ code: 'etsi', title: 'ETSI EN 319 401' }]);
		upsertRequirements(app, actor, 'etsi', [
			{ ref: 'REQ-7.1.1-01', title: 'a', text: 'x' },
			{ ref: 'REQ-7.1.1-02', title: 'b', text: 'x' },
			{ ref: 'REQ-7.11.1-01', title: 'c', text: 'x' },
			{ ref: 'REQ-7.11-1-02', title: 'd', text: 'x' },
			{ ref: 'REQ-7.11.1-03', title: 'e', text: 'x' }
		]);
	});

	it('finds a reference stored with a dash where a dot was asked for, and the other way round', () => {
		expect(refOf('etsi:REQ-7.11.1-02')).toBe('REQ-7.11-1-02');
		expect(refOf('etsi:req-7.11.1–02')).toBe('REQ-7.11-1-02');
		expect(refOf('etsi:REQ-7-11-1-01')).toBe('REQ-7.11.1-01');
		// Parts still count: 7.1.11 is not 7.11.1.
		expect(() => resolveRequirementRef(app, 'etsi:REQ-7.1.11-02')).toThrow(NotFoundError);
	});

	it('ranks closest references by similarity, near-misses first', () => {
		const refs = ['REQ-7.1.1-01', 'REQ-7.1.1-02', 'REQ-7.11.1-01', 'REQ-7.11-1-02', 'REQ-7.11.1-03'];
		expect(closestRefs(refs, 'REQ-7.11.1-04').slice(0, 3).sort()).toEqual([
			'REQ-7.11-1-02',
			'REQ-7.11.1-01',
			'REQ-7.11.1-03'
		]);
		expect(closestRefs(refs, 'REQ-7.11.2-02')[0]).toBe('REQ-7.11-1-02');
		expect(() => resolveRequirementRef(app, 'etsi:REQ-7.11.4-02')).toThrow(/Closest: "etsi:REQ-7.11-1-02"/);
	});
});
