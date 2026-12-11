import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import './entities';
import {
	addMember,
	addScaleValue,
	canManageTeam,
	createEngagement,
	removeMember,
	setMemberRole,
	defaultScale,
	findingScaleOf,
	moveScaleValue,
	saveDefaultScale,
	updateScaleValue,
	listEngagements,
	listMembers,
	listScopes,
	updateEngagement
} from './engagements';
import { registerTextArtifact, updateArtifact } from './artifacts';
import { ForbiddenError, StaleWriteError, ValidationError } from './errors';
import { getItem, getItemHistory } from './items';
import {
	findRequirement,
	getRequirement,
	getSourceByCode,
	headingCandidates,
	markHeadings,
	requirementDefinition,
	requirementIdsFor,
	setAuditable
} from './library';
import { importBuiltInSource, upsertRequirements } from './library-import';
import { engagementOverview } from './overview';
import { acceptAllPeople, acceptPerson, addPerson, listPeople, rejectPerson } from './people';
import { addRisk, criticalityOf, listRisks, removeRisk } from './risks';
import {
	addScope,
	deselectRequirements,
	listAssessmentUnits,
	listSelected,
	removeScope,
	selectRequirements,
	setCriticality,
	setScopeHandling,
	setScopeMode,
	upgradePin
} from './selection';
import { createFirstAdmin, createUser } from './users';
import { saveDraft, unitCards } from './findings';
import { buildFindingsReport } from './reports';
import { updateEntity, type Actor } from './write';

let app: AppDatabase;
let human: Actor;
let ai: Actor;
let dir: string;

const SEED = path.resolve(import.meta.dirname, '../../../seed/library');

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Ada',
		email: 'ada@example.test',
		password: 'correct horse battery'
	});
	human = { userId: a.id, channel: 'ui' };
	ai = { userId: a.id, agent: 'Claude', channel: 'mcp' };
	importBuiltInSource(app, human, 'nis2-art21.yaml', SEED);
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-'));
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
});

const nis2 = (point: string) =>
	findRequirement(app, getSourceByCode(app, 'nis2')!.id, `Art. 21(2)(${point})`)!;
const newEngagement = (over: Partial<Parameters<typeof createEngagement>[2]> = {}) =>
	createEngagement(app, human, {
		name: 'NIS 2 audit',
		auditeeName: 'Baltic Freight SIA',
		startDate: '2026-11-16',
		...over
	});

describe('engagement (#35)', () => {
	it('creates one default scope, the eight-value finding scale and the creator as lead auditor', () => {
		const e = newEngagement({ workingLanguage: 'en', reportLanguage: 'lv' });
		expect(e).toMatchObject({
			auditeeName: 'Baltic Freight SIA',
			workingLanguage: 'en',
			reportLanguage: 'lv',
			scopeMode: 'single',
			planStatus: 'draft',
			carryOverInternal: false,
			aiAllowed: true,
			llmProfile: null
		});
		expect(listScopes(app, e.id).map((s) => s.name)).toEqual(['Baltic Freight SIA']);
		expect(findingScaleOf(app, e.id).map((v) => v.label)).toEqual([
			'No reasonable assurance',
			'Conformity',
			'Conformity with positive note',
			'Conformity with auditor note',
			'Opportunity for improvement',
			'Observation',
			'Minor non-conformity',
			'Major non-conformity'
		]);
		expect(
			findingScaleOf(app, e.id)
				.filter((v) => v.isNonconformity)
				.map((v) => v.code)
		).toEqual(['minor', 'major']);
		expect(listMembers(app, e.id)).toMatchObject([{ name: 'Ada', role: 'lead_auditor' }]);
	});

	it('the migration gives an existing scale an observation and an opportunity for improvement, with revisions (#145)', () => {
		const e = newEngagement();
		// The scale as engagements created before #145 have it (revisions are append-only, so the
		// removed values' revisions stay; the migration adds values under new ids).
		app.sqlite.exec(
			`DELETE FROM finding_value WHERE code IN ('ofi', 'obs');
			 UPDATE finding_value SET position = position - 2 WHERE code IN ('minor', 'major');`
		);
		const minor = findingScaleOf(app, e.id).find((v) => v.code === 'minor')!;
		const sql = readFileSync(
			path.resolve(import.meta.dirname, '../../../drizzle/0035_finding_obs_ofi.sql'),
			'utf8'
		);
		app.sqlite.exec(sql.replaceAll('--> statement-breakpoint', ''));
		const scale = findingScaleOf(app, e.id);
		expect(scale.map((v) => v.code)).toEqual(['na', 'c', 'cp', 'cn', 'ofi', 'obs', 'minor', 'major']);
		expect(scale.filter((v) => v.isNonconformity).map((v) => v.code)).toEqual(['minor', 'major']);
		const obs = scale.find((v) => v.code === 'obs')!;
		expect(getItemHistory(app, 'finding_value', obs.id)).toMatchObject([
			{
				version: 1,
				authorName: 'Ada',
				note: 'Observation and opportunity for improvement added to the scale'
			}
		]);
		expect(getItemHistory(app, 'finding_value', minor.id).map((h) => h.version)).toEqual([2, 1]);
		// Running it again changes nothing.
		app.sqlite.exec(sql.replaceAll('--> statement-breakpoint', ''));
		expect(findingScaleOf(app, e.id)).toHaveLength(8);
	});

	it('reuses an auditee with the same name and validates dates', () => {
		const a = newEngagement();
		const b = newEngagement({ name: 'Follow-up', auditeeName: 'baltic freight sia' });
		expect(b.auditeeId).toBe(a.auditeeId);
		expect(() => newEngagement({ startDate: '16.11.2026' })).toThrow(ValidationError);
		expect(() => newEngagement({ endDate: '2026-01-01' })).toThrow(/end/i);
		expect(listEngagements(app)).toHaveLength(2);
	});

	it('is versioned, and AI may not change plan status, the AI switch, model profile or carry-over', () => {
		const e = newEngagement();
		const changed = updateEngagement(app, human, e.id, e.version, { description: 'Annual audit' });
		expect(changed.version).toBe(2);
		expect(() => updateEngagement(app, human, e.id, e.version, { description: 'x' })).toThrow(
			StaleWriteError
		);
		const attempts = {
			plan_status: 'agreed',
			ai_allowed: false,
			llm_profile: 'fast',
			carry_over_internal: true
		};
		for (const [col, value] of Object.entries(attempts))
			expect(() => updateEngagement(app, ai, e.id, 2, { [col]: value }), col).toThrow(ForbiddenError);
		expect(getItemHistory(app, 'engagement', e.id).map((h) => h.version)).toEqual([2, 1]);
	});

	it('refuses every AI write once AI is switched off for the engagement', () => {
		const e = newEngagement();
		updateEngagement(app, human, e.id, e.version, { ai_allowed: false });
		expect(() => addScope(app, ai, e.id, { name: 'Warehouse' })).toThrow(/switched off/);
		expect(() => addRisk(app, ai, e.id, { title: 'x' })).toThrow(/switched off/);
		expect(() => addScope(app, human, e.id, { name: 'Warehouse' })).not.toThrow();
	});

	it('every new entity type opens in the item sheet', () => {
		const e = newEngagement();
		expect(getItem(app, 'engagement', e.id).label).toBe('NIS 2 audit');
		expect(getItem(app, 'scope', listScopes(app, e.id)[0]!.id).label).toBe('Baltic Freight SIA');
		expect(getItem(app, 'auditee', e.auditeeId).label).toBe('Baltic Freight SIA');
	});
});

describe('the audit team (#245)', () => {
	it('the lead auditor or an admin changes it; there is always one lead; the reports follow', async () => {
		const { user: bo } = await createUser(app, human, {
			name: 'Bo',
			email: 'bo@example.test',
			role: 'auditor'
		});
		const { user: cy } = await createUser(app, human, {
			name: 'Cy',
			email: 'cy@example.test',
			role: 'auditor'
		});
		const asBo: Actor = { userId: bo.id, channel: 'ui' };
		const e = newEngagement();
		const team = () => listMembers(app, e.id).map((m) => `${m.name}:${m.role}`);
		expect(team()).toEqual(['Ada:lead_auditor']);

		// Not on the team, not an admin: cannot change it. AI never can.
		expect(canManageTeam(app, asBo, e.id)).toBe(false);
		expect(() => addMember(app, asBo, e.id, bo.id, 'lead_auditor')).toThrow(ForbiddenError);
		expect(() => addMember(app, ai, e.id, bo.id, 'auditor')).toThrow(ForbiddenError);

		const b = addMember(app, human, e.id, bo.id, 'auditor');
		expect(() => addMember(app, human, e.id, bo.id, 'reviewer')).toThrow(/Already on the team/);
		// Handing over the lead: Ada becomes an auditor; Bo now manages the team.
		setMemberRole(app, human, e.id, b.id, 'lead_auditor');
		expect(team()).toEqual(['Ada:auditor', 'Bo:lead_auditor']);
		expect(canManageTeam(app, asBo, e.id)).toBe(true);
		expect(() => removeMember(app, asBo, e.id, b.id)).toThrow(/lead auditor stays/);
		expect(() => setMemberRole(app, asBo, e.id, b.id, 'auditor')).toThrow(/someone else lead auditor first/);

		// A reviewer signs off; one removed comes back as the same member.
		const c = addMember(app, asBo, e.id, cy.id, 'reviewer');
		removeMember(app, asBo, e.id, c.id);
		expect(team()).toEqual(['Ada:auditor', 'Bo:lead_auditor']);
		expect(addMember(app, asBo, e.id, cy.id, 'reviewer').id).toBe(c.id);
		expect(getItemHistory(app, 'engagement_member', c.id).map((h) => h.note)).toContain(
			'Removed from the team'
		);

		const md = buildFindingsReport(app, e.id).markdown;
		expect(md).toContain('**Authors:** Ada, Bo, Cy');
		expect(md).toMatch(/\| Lead auditor \| Bo \|/);
		expect(md).toMatch(/\| Reviewer \| Cy \|/);
		expect(md).not.toMatch(/\| Lead auditor \| Ada \|/);
	});
});

describe('headings only, not audited (#243)', () => {
	it('proposes pure headings, marks them in one step, never selects them, and flags one already selected', () => {
		const src = getSourceByCode(app, 'nis2')!;
		const art21 = findRequirement(app, src.id, 'Art. 21')!;
		// Art. 21 heads the article and has no text; Art. 21(2) heads the points but states the obligation.
		expect(headingCandidates(app, src.id).map((r) => r.refCode)).toEqual(['Art. 21']);
		const e = newEngagement();
		selectRequirements(app, human, e.id, [art21.id, nis2('b').id]);
		expect(() => markHeadings(app, ai, src.id, [art21.id])).toThrow(ForbiddenError);
		expect(markHeadings(app, human, src.id, [art21.id])).toBe(1);
		const marked = getRequirement(app, art21.id);
		expect(marked.auditable).toBe(false);
		expect(getItemHistory(app, 'requirement', art21.id)[0]!.note).toBe(
			'Marked as a heading only, not audited'
		);
		expect(headingCandidates(app, src.id)).toEqual([]);

		// Never selected again: not by Select all, and not by hand.
		expect(requirementIdsFor(app, src.id)).not.toContain(art21.id);
		const other = newEngagement({ name: 'Second' });
		expect(() => selectRequirements(app, human, other.id, [art21.id])).toThrow(/is a heading only/);
		// Where it was already selected, it stays until deselected.
		expect(listSelected(app, e.id).map((x) => x.refCode)).toContain('Art. 21');

		// A re-import or upsert that does not name it keeps the mark; one that does changes it.
		upsertRequirements(app, human, 'nis2', [
			{ ref: 'Art. 21', title: 'Cybersecurity risk-management measures' }
		]);
		expect(getRequirement(app, art21.id).auditable).toBe(false);
		const back = setAuditable(app, human, art21.id, getRequirement(app, art21.id).version, true);
		expect(Number(back.row.auditable)).toBe(1);
		upsertRequirements(app, human, 'nis2', [{ ref: 'Art. 21', auditable: false }]);
		expect(getRequirement(app, art21.id).auditable).toBe(false);
	});
});

describe('requirement selection and assessment units (#37)', () => {
	it('pins the current library version and keeps showing it after the library changes', () => {
		const e = newEngagement();
		const b = nis2('b');
		expect(selectRequirements(app, human, e.id, [b.id, nis2('c').id])).toEqual({ selected: 2, already: 0 });
		expect(selectRequirements(app, human, e.id, [b.id])).toEqual({ selected: 0, already: 1 });
		updateEntity(app, human, requirementDefinition, b.id, b.version, {
			text: 'incident handling, including reporting;'
		});
		const [sel] = listSelected(app, e.id).filter((s) => s.requirementId === b.id);
		expect(sel!.pinned).toMatchObject({ version: 1, text: 'incident handling;' });
		expect(sel!.newerVersion).toBe(2);
		upgradePin(app, human, e.id, b.id);
		const [after] = listSelected(app, e.id).filter((s) => s.requirementId === b.id);
		expect(after!.pinned).toMatchObject({ version: 2, text: 'incident handling, including reporting;' });
		expect(after!.newerVersion).toBeNull();
	});

	it('generates one unit per requirement, or one per scope when per-scope, and keeps them in step', () => {
		const e = newEngagement();
		const [b, c] = [nis2('b').id, nis2('c').id];
		selectRequirements(app, human, e.id, [b, c]);
		expect(listAssessmentUnits(app, e.id)).toHaveLength(2);

		const after = setScopeMode(app, human, e.id, e.version, 'multiple');
		addScope(app, human, e.id, { name: 'Warehouse' });
		setScopeHandling(app, human, e.id, [{ requirementId: b, scopeHandling: 'per_scope' }]);
		const units = listAssessmentUnits(app, e.id);
		expect(units).toHaveLength(3);
		expect(units.filter((u) => u.requirementId === b).map((u) => u.scopeName)).toEqual([
			'Baltic Freight SIA',
			'Warehouse'
		]);

		// Removing a scope removes its units; switching back to single collapses to one unit each.
		const warehouse = listScopes(app, e.id).find((s) => s.name === 'Warehouse')!;
		removeScope(app, human, warehouse.id, warehouse.version);
		expect(listAssessmentUnits(app, e.id)).toHaveLength(2);
		setScopeMode(app, human, e.id, after.version, 'single');
		expect(listAssessmentUnits(app, e.id)).toHaveLength(2);

		deselectRequirements(app, human, e.id, [c]);
		expect(listAssessmentUnits(app, e.id).map((u) => u.requirementId)).toEqual([b]);
		// Selecting again restores the same selection row as a new version.
		selectRequirements(app, human, e.id, [c]);
		expect(listSelected(app, e.id)).toHaveLength(2);
	});

	it('always keeps at least one scope', () => {
		const e = newEngagement();
		const [only] = listScopes(app, e.id);
		expect(() => removeScope(app, human, only!.id, only!.version)).toThrow(/at least one scope/);
	});

	it('keeps the selection versioned', () => {
		const e = newEngagement();
		selectRequirements(app, human, e.id, [nis2('b').id]);
		const [sel] = listSelected(app, e.id);
		expect(getItemHistory(app, 'engagement_requirement', sel!.id)).toHaveLength(1);
	});
});

describe('auditee roles (#39)', () => {
	it('needs a role; name, unit and email are optional; AI only proposes', () => {
		const e = newEngagement();
		expect(() => addPerson(app, human, e.auditeeId, { role: '' })).toThrow(ValidationError);
		expect(() => addPerson(app, human, e.auditeeId, { role: 'CISO', email: 'not an email' })).toThrow(
			ValidationError
		);
		const p = addPerson(app, human, e.auditeeId, { role: 'Head of IT' });
		expect(p).toMatchObject({ role: 'Head of IT', name: null, status: 'confirmed' });
		const proposed = addPerson(app, ai, e.auditeeId, {
			role: 'Warehouse manager',
			responsibilities: ['Backups at the warehouse'],
			source_document: 'Backup procedure',
			source_section: '1'
		});
		expect(proposed.status).toBe('proposed');
		expect(() => addPerson(app, ai, e.auditeeId, { role: 'DPO', status: 'confirmed' } as never)).toThrow(
			ForbiddenError
		);
		expect(() => acceptPerson(app, ai, proposed.id)).toThrow(ForbiddenError);
		expect(acceptPerson(app, human, proposed.id).status).toBe('confirmed');
	});

	it('rejects one or accepts all proposals', () => {
		const e = newEngagement();
		const a = addPerson(app, ai, e.auditeeId, { role: 'A' });
		addPerson(app, ai, e.auditeeId, { role: 'B' });
		addPerson(app, ai, e.auditeeId, { role: 'C' });
		rejectPerson(app, human, a.id);
		expect(acceptAllPeople(app, human, e.auditeeId)).toBe(2);
		expect(listPeople(app, e.auditeeId).map((p) => `${p.role}:${p.status}`)).toEqual([
			'B:confirmed',
			'C:confirmed'
		]);
	});
});

describe('risks and criticality (#40)', () => {
	it('links a risk to several selected requirements and drives their default criticality', () => {
		const e = newEngagement();
		const [i, j, c] = [nis2('i').id, nis2('j').id, nis2('c').id];
		selectRequirements(app, human, e.id, [i, j, c]);
		expect(() => addRisk(app, human, e.id, { title: 'x', requirement_ids: [nis2('a').id] })).toThrow(
			/selected/
		);
		const high = addRisk(app, human, e.id, {
			title: 'Leaver accounts stay active',
			level: 'high',
			requirement_ids: [i, j]
		});
		addRisk(app, human, e.id, { title: 'Weak MFA', level: 'low', requirement_ids: [j] });
		expect(listRisks(app, e.id).map((r) => r.title)).toEqual(['Leaver accounts stay active', 'Weak MFA']);

		let crit = criticalityOf(app, e.id);
		expect(crit.get(i)).toMatchObject({ level: 'high', from: 'risk' });
		expect(crit.get(j)).toMatchObject({ level: 'high', from: 'risk' });
		expect(crit.get(c)).toMatchObject({ level: 'medium', from: 'default' });

		setCriticality(app, human, e.id, c, 'low');
		removeRisk(app, human, high.id);
		crit = criticalityOf(app, e.id);
		expect(crit.get(c)).toMatchObject({ level: 'low', from: 'override' });
		expect(crit.get(j)).toMatchObject({ level: 'low', from: 'risk' });
		expect(crit.get(i)).toMatchObject({ level: 'medium', from: 'default' });
	});
});

describe('Home audit path (#36, #115)', () => {
	it('computes one fact per substep, documents first and risks last in Set up, and the first open substep', () => {
		const e = newEngagement();
		let o = engagementOverview(app, e.id);
		const sub = (k: string) => o.path.steps.flatMap((s) => s.subs).find((x) => x.key === k)!;
		expect(o.path.steps.map((s) => s.key)).toEqual(['setup', 'rules', 'plan', 'run', 'conclude']);
		expect(o.path.steps[0]!.subs.map((x) => `${x.number} ${x.key}`)).toEqual([
			'1.1 details',
			'1.2 documents',
			'1.3 requirements',
			'1.4 scopes',
			'1.5 roles',
			'1.6 risks'
		]);
		expect(sub('details')).toMatchObject({ done: true, state: 'done' });
		expect(o.current).toMatchObject({ number: '1.2', key: 'documents', screen: '/setup/documents' });
		expect(o.path.steps[0]!.state).toBe('current');
		expect(o.path.steps[1]!.state).toBe('todo');
		expect(sub('documents').fact).toBe('None yet');
		expect(sub('requirements')).toMatchObject({ state: 'todo', fact: 'None selected' });

		// A document without a kind keeps 1.2 open; setting the kind settles it.
		const doc = registerTextArtifact(app, human, dir, e.id, { title: 'Access control policy', text: 'x' });
		o = engagementOverview(app, e.id);
		expect(sub('documents')).toMatchObject({ done: false, fact: '1 document · 1 without a kind' });
		updateArtifact(app, human, doc.id, doc.version, { kind: 'policy' });
		o = engagementOverview(app, e.id);
		expect(sub('documents').done).toBe(true);
		expect(o.current?.key).toBe('requirements');

		selectRequirements(app, human, e.id, [nis2('b').id]);
		addPerson(app, human, e.auditeeId, { role: 'Head of IT' });
		o = engagementOverview(app, e.id);
		expect(sub('requirements')).toMatchObject({ done: true, fact: '1 requirement selected' });
		// Single scope counts as done once requirements are selected.
		expect(sub('scopes')).toMatchObject({ done: true, fact: 'Single scope · 1 assessment unit' });
		expect(sub('roles')).toMatchObject({ done: true, fact: '1 role' });
		expect(o.current).toMatchObject({ number: '1.6', key: 'risks', screen: '/setup/risks' });
		addRisk(app, human, e.id, { title: 'x', requirement_ids: [nis2('b').id] });
		o = engagementOverview(app, e.id);
		expect(o.path.steps[0]!.state).toBe('done');
		expect(o.current).toMatchObject({ number: '2.1', key: 'extract' });
		expect(o.path.doneCount).toBe(6);
		expect(o.path.total).toBe(18);
	});

	it('names a risk register found among the documents on 1.6 before any risk is recorded', () => {
		const e = newEngagement();
		registerTextArtifact(app, human, dir, e.id, {
			title: 'Riska reģistrs 2026',
			text: 'Risk;Level',
			kind: 'risk_register'
		});
		const o = engagementOverview(app, e.id);
		const risks = o.path.steps[0]!.subs.find((x) => x.key === 'risks')!;
		expect(risks.fact).toBe('None yet · risk register found: Riska reģistrs 2026');
		expect(o.path.steps[0]!.subs.find((x) => x.key === 'documents')!.fact).toBe(
			'1 document · risk register found'
		);
	});
});

describe('finding scale per engagement (#164)', () => {
	it('gives each value a report mark and meaning; Not verified prints as NV', () => {
		const e = newEngagement();
		expect(findingScaleOf(app, e.id).map((v) => v.mark)).toEqual([
			'NV',
			'C',
			'C',
			'C',
			'OFI',
			'O',
			'MiN',
			'MaN'
		]);
		expect(findingScaleOf(app, e.id)[0]!.meaning).toMatch(/stated under limitations/);
	});

	it('a lead auditor or admin renames, re-marks, reorders, adds and switches off values; Not verified stays', async () => {
		const e = newEngagement();
		const scale = () => findingScaleOf(app, e.id, { all: true });
		const by = (code: string) => scale().find((v) => v.code === code)!;
		const cp = updateScaleValue(app, human, e.id, by('cp').id, by('cp').version, {
			label: 'Good practice',
			mark: 'GP',
			meaning: 'Met, and worth sharing.'
		});
		expect(cp).toMatchObject({ code: 'cp', label: 'Good practice', mark: 'GP' });
		const off = updateScaleValue(app, human, e.id, by('cn').id, by('cn').version, { active: false });
		expect(off.active).toBe(false);
		expect(findingScaleOf(app, e.id).map((v) => v.code)).not.toContain('cn');
		expect(() =>
			updateScaleValue(app, human, e.id, by('na').id, by('na').version, { active: false })
		).toThrow(/always stays/);
		const added = addScaleValue(app, human, e.id, {
			label: 'Strength',
			mark: 'S',
			meaning: 'Done notably well.'
		});
		expect(added).toMatchObject({ code: 'strength', active: true, isNonconformity: false });
		expect(scale().at(-1)!.code).toBe('strength');
		moveScaleValue(app, human, e.id, added.id, 'up');
		expect(
			scale()
				.map((v) => v.code)
				.slice(-2)
		).toEqual(['strength', 'major']);
		expect(() => addScaleValue(app, ai, e.id, { label: 'x' })).toThrow(ForbiddenError);

		const { user } = await createUser(app, human, { name: 'Bo', email: 'bo@example.test', role: 'auditor' });
		expect(() =>
			updateScaleValue(app, { userId: user.id, channel: 'ui' }, e.id, by('c').id, by('c').version, {
				label: 'Fine'
			})
		).toThrow(/lead auditor of this engagement or an admin/);
	});

	it('a value a finding uses stays on, and keeps whether it is a non-conformity', () => {
		const e = newEngagement();
		selectRequirements(app, human, e.id, [nis2('a').id]);
		const unit = unitCards(app, e.id)[0]!.unitId;
		const obs = findingScaleOf(app, e.id).find((v) => v.code === 'obs')!;
		saveDraft(app, human, e.id, unit, { findingValueId: obs.id, rationale: 'x' });
		expect(() => updateScaleValue(app, human, e.id, obs.id, obs.version, { active: false })).toThrow(
			/finding of 1 unit/
		);
		expect(() => updateScaleValue(app, human, e.id, obs.id, obs.version, { is_nonconformity: true })).toThrow(
			/in use/
		);
	});

	it('an admin sets the default scale new engagements get; existing ones keep theirs', () => {
		const before = newEngagement({ name: 'Before' });
		const values = defaultScale(app).filter((v) => v.code !== 'cn');
		values.find((v) => v.code === 'c')!.label = 'Conforms';
		expect(() =>
			saveDefaultScale(
				app,
				human,
				values.filter((v) => v.code !== 'na')
			)
		).toThrow(/keeps No reasonable assurance/);
		saveDefaultScale(app, human, values);
		const after = newEngagement({ name: 'After' });
		expect(findingScaleOf(app, after.id).map((v) => v.label)).toContain('Conforms');
		expect(findingScaleOf(app, after.id).map((v) => v.code)).not.toContain('cn');
		expect(findingScaleOf(app, before.id).map((v) => v.code)).toContain('cn');
	});

	it('the migration gives existing scales the default marks and meanings (#164)', () => {
		const e = newEngagement();
		app.sqlite.exec('UPDATE finding_value SET mark = NULL, meaning = NULL');
		const sql = readFileSync(
			path.resolve(import.meta.dirname, '../../../drizzle/0039_finding_scale_marks.sql'),
			'utf8'
		);
		app.sqlite.exec(sql.slice(sql.indexOf('-- Existing scales')).replaceAll('--> statement-breakpoint', ''));
		expect(findingScaleOf(app, e.id).map((v) => v.mark)).toEqual([
			'NV',
			'C',
			'C',
			'C',
			'OFI',
			'O',
			'MiN',
			'MaN'
		]);
	});
});
