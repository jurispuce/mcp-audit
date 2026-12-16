import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import {
	buildGraph,
	coverage,
	isGap,
	mappingRows,
	mappingTargets,
	ROW,
	search,
	trace,
	traceLayout
} from '#lib/relationships.ts';
import './entities';
import { createEngagement } from './engagements';
import { addInternal } from './internal';
import { addLink, resolveRequirementRef, upsertSources } from './library';
import { libraryGraph } from './library-graph';
import { upsertRequirements } from './library-import';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let actor: Actor;
const id = (ref: string) => resolveRequirementRef(app, ref);
const link = (from: string, to: string, type = 'implements') =>
	addLink(app, actor, {
		fromId: id(from),
		toId: id(to),
		type,
		coverage: type === 'implements' ? 'partial' : null
	});

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Ada',
		email: 'ada@example.test',
		password: 'correct horse battery'
	});
	actor = { userId: a.id, channel: 'ui' };
	upsertSources(app, actor, [
		{ code: 'iso', title: 'ISO 27001', language: 'en', type: 'standard' },
		{ code: 'law', title: 'Cyber law', language: 'en', type: 'law' }
	]);
	upsertRequirements(app, actor, 'iso', [
		{ ref: 'A.5', title: 'Organizational controls', auditable: false },
		{ ref: 'A.5.15', title: 'Access control', parent: 'A.5', text: 'x' },
		{ ref: 'A.5.18', title: 'Access rights', parent: 'A.5', text: 'x' },
		{ ref: 'A.5.30', title: 'ICT readiness', parent: 'A.5', text: 'x' }
	]);
	upsertRequirements(app, actor, 'law', [
		{ ref: '10', title: 'Manage access', text: 'x' },
		{ ref: '11', title: 'Plan continuity', text: 'x' }
	]);
	link('law:10', 'iso:A.5.15', 'details');
	link('law:10', 'iso:A.5.18', 'details');
});
afterEach(() => app.close());

describe('the library graph (#266)', () => {
	it('reads library sources, requirements and links, and no internal requirements without an engagement', () => {
		const g = libraryGraph(app);
		expect(g.sources.map((s) => s.code).sort()).toEqual(['iso', 'law']);
		expect(g.requirements).toHaveLength(6);
		expect(g.links).toHaveLength(2);
		expect(g.requirements.find((r) => r.ref === 'A.5')!.auditable).toBe(false);
		expect(g.engagement).toBeNull();
	});

	it("adds one engagement's internal requirements and never another auditee's", () => {
		const mine = createEngagement(app, actor, {
			name: 'Audit A',
			auditeeName: 'Alpha SIA',
			startDate: '2026-12-01'
		});
		const theirs = createEngagement(app, actor, {
			name: 'Audit B',
			auditeeName: 'Beta SIA',
			startDate: '2026-12-01'
		});
		addInternal(app, actor, mine.id, {
			title: 'Access is reviewed quarterly',
			implements: [{ requirementId: id('iso:A.5.18'), coverage: 'partial' }]
		});
		addInternal(app, actor, theirs.id, {
			title: 'Beta access rule',
			implements: [{ requirementId: id('iso:A.5.18'), coverage: 'full' }]
		});
		const g = libraryGraph(app, { engagementId: mine.id });
		expect(g.engagement?.name).toBe('Audit A');
		const internal = g.requirements.filter(
			(r) => g.sources.find((s) => s.id === r.sourceId)?.type === 'internal'
		);
		expect(internal.map((r) => r.title)).toEqual(['Access is reviewed quarterly']);
		expect(g.links).toHaveLength(3);
		expect(JSON.stringify(g)).not.toContain('Beta');
	});
});

describe('coverage, trace and layouts (#266)', () => {
	const all = () => true;

	it('counts coverage without headings and marks gaps only on sets that something maps to', () => {
		const g = buildGraph(libraryGraph(app));
		expect(g.pairs).toEqual([{ key: 'law>iso', from: 'law', to: 'iso', count: 2 }]);
		expect(coverage(g, 'iso', all)).toEqual({ total: 3, covered: 2, proposedOnly: 0, gaps: 1 });
		// One mapping counts only its own links.
		expect(coverage(g, 'iso', all, 'internal')).toEqual({ total: 3, covered: 0, proposedOnly: 0, gaps: 3 });
		expect(isGap(g, g.nodes.get(id('iso:A.5.30'))!, all)).toBe(true);
		expect(isGap(g, g.nodes.get(id('law:11'))!, all)).toBe(false);
	});

	it('traces a requirement both ways, step by step, and rolls sub-requirements up to a heading', () => {
		const mine = createEngagement(app, actor, {
			name: 'Audit A',
			auditeeName: 'Alpha SIA',
			startDate: '2026-12-01'
		});
		addInternal(app, actor, mine.id, {
			title: 'Access is reviewed quarterly',
			implements: [{ requirementId: id('iso:A.5.18'), coverage: 'partial' }]
		});
		const g = buildGraph(libraryGraph(app, { engagementId: mine.id }));
		const sets = new Set(g.groups.map((x) => x.key));
		const at = (t: ReturnType<typeof trace>) =>
			Object.fromEntries([...t.nodes.values()].map((n) => [n.node.ref, n.layer]));

		// From the law: it maps to two ISO controls; one step further back, the internal rule behind A.5.18 is not
		// reached, because steps follow one direction.
		expect(at(trace(g, id('law:10'), { depth: 2, subs: false, sets, show: all }))).toEqual({
			'10': 0,
			'A.5.15': 1,
			'A.5.18': 1
		});
		// From A.5.18: the law and the internal rule map to it.
		const t = trace(g, id('iso:A.5.18'), { depth: 1, subs: false, sets, show: all });
		expect(at(t)).toEqual({ 'A.5.18': 0, '10': -1, 'INT-1': -1 });
		// Sets filter what is shown.
		expect(
			at(trace(g, id('iso:A.5.18'), { depth: 1, subs: false, sets: new Set(['iso', 'law']), show: all }))
		).toEqual({
			'A.5.18': 0,
			'10': -1
		});
		// A heading rolls up its sub-requirements' links, and says which one each comes through.
		const head = trace(g, id('iso:A.5'), { depth: 1, subs: true, sets, show: all });
		expect(at(head)).toEqual({ 'A.5': 0, '10': -1, 'INT-1': -1 });
		expect([...head.nodes.values()].find((n) => n.node.ref === 'INT-1')!.via?.ref).toBe('A.5.18');
		// Link filters apply.
		expect(
			at(trace(g, id('iso:A.5.18'), { depth: 1, subs: false, sets, show: (l) => l.type === 'details' }))
		).toEqual({
			'A.5.18': 0,
			'10': -1
		});

		const lay = traceLayout(g, t, 800);
		expect(lay.columns.map((c) => c.layer)).toEqual([-1, 0]);
		expect(lay.pos[id('iso:A.5.18')]!.x).toBeGreaterThan(lay.pos[id('law:10')]!.x);
		expect(lay.heads.map((h) => h.label)).toContain('Cyber law');
	});

	it('finds requirements by reference or words, best match first', () => {
		const g = buildGraph(libraryGraph(app));
		expect(search(g, 'a.5.1').map((n) => n.ref)).toEqual(['A.5.15', 'A.5.18']);
		expect(search(g, 'continuity').map((n) => n.ref)).toEqual(['11']);
		expect(search(g, '  ')).toEqual([]);
	});

	it('folds a mapping down to a requirement, its links and the headings above them, around where it was', () => {
		const g = buildGraph(libraryGraph(app));
		const cols = mappingRows(g, g.pairs[0]!, all, false);
		expect(cols.from.map((r) => r.node?.ref)).toEqual(['10', '11']);
		expect(cols.to.map((r) => r.node?.ref)).toEqual(['A.5', 'A.5.15', 'A.5.18', 'A.5.30']);
		const full = mappingTargets(g, cols, null, {});
		expect(full.shown.size).toBe(6);

		const law10 = id('law:10');
		const focused = mappingTargets(g, cols, law10, full.y);
		expect(
			[...focused.shown]
				.filter((k) => g.nodes.has(k))
				.map((k) => g.nodes.get(k)!.ref)
				.sort()
		).toEqual(['10', 'A.5', 'A.5.15', 'A.5.18']);
		expect(focused.linked).toBe(2);
		expect(focused.y[law10]).toBe(full.y[law10]);
		// Hidden rows fold into the row above them.
		expect(focused.y[id('iso:A.5.30')]).toBe(focused.y[id('iso:A.5.18')]);
		expect(focused.y[id('iso:A.5.18')]! - focused.y[id('iso:A.5.15')]!).toBe(ROW.h);

		const linkedOnly = mappingRows(g, g.pairs[0]!, all, true);
		expect(linkedOnly.to.map((r) => r.node?.ref)).toEqual(['A.5', 'A.5.15', 'A.5.18']);
		expect(linkedOnly.from.map((r) => r.node?.ref)).toEqual(['10']);
	});
});
