import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import './entities';
import { getArtifact, registerTextArtifact, updateArtifact } from './artifacts';
import { createEngagement, updateEngagement, type Engagement } from './engagements';
import { ForbiddenError, ValidationError } from './errors';
import { getItemHistory } from './items';
import { importBuiltInSource } from './library-import';
import { acceptProposalItem, listProposals, proposalSummary, rejectProposalItem } from './proposals';
import {
	confirmAllKinds,
	confirmKind,
	documentFindings,
	proposeRecognition,
	rejectKind,
	setupDocuments
} from './recognition';
import { addEvent } from './planning';
import { addScope, setScopeMode } from './selection';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let ai: Actor;
let dir: string;
let e: Engagement;

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Ada',
		email: 'ada@example.test',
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
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-'));
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
});

const doc = (title: string, extra: { kind?: string; eventId?: string } = {}) =>
	registerTextArtifact(app, human, dir, e.id, { title, text: `${title} text`, ...extra });

describe('recognising documents (#115)', () => {
	it('stores a recognised kind as proposed; a person confirms or rejects it', () => {
		const register = doc('Riska reģistrs 2026');
		const policy = doc('Access control policy');
		expect(
			proposeRecognition(app, ai, e.id, [
				{ artifact_id: register.id, kind: 'risk_register', reason: 'A table of risks with levels.' },
				{ artifact_id: policy.id, kind: 'policy' }
			])
		).toEqual({ proposed: 2, noted: 0 });
		const r = getArtifact(app, register.id);
		expect(r).toMatchObject({ kind: null, proposedKind: 'risk_register' });
		expect(r.recognition?.reason).toBe('A table of risks with levels.');
		expect(getItemHistory(app, 'artifact', register.id)[0]).toMatchObject({ authorAgent: 'Claude' });

		// AI cannot settle its own proposal.
		expect(() => confirmKind(app, ai, e.id, register.id)).toThrow(ForbiddenError);
		expect(confirmKind(app, human, e.id, register.id)).toMatchObject({
			kind: 'risk_register',
			proposedKind: null
		});
		rejectKind(app, human, e.id, policy.id);
		expect(getArtifact(app, policy.id)).toMatchObject({ kind: null, proposedKind: null });
		expect(() => rejectKind(app, human, e.id, policy.id)).toThrow('No recognised kind');
	});

	it('a person can confirm another kind than the recognised one, or set the kind by hand', () => {
		const a = doc('Incidents 2026');
		const b = doc('Screenshot of the MFA settings');
		proposeRecognition(app, ai, e.id, [
			{ artifact_id: a.id, kind: 'record' },
			{ artifact_id: b.id, kind: 'photo' }
		]);
		expect(confirmKind(app, human, e.id, a.id, 'incident_register').kind).toBe('incident_register');
		// Setting the kind by hand settles the recognised one.
		const before = getArtifact(app, b.id);
		updateArtifact(app, human, b.id, before.version, { kind: 'evidence' });
		expect(getArtifact(app, b.id)).toMatchObject({ kind: 'evidence', proposedKind: null });
	});

	it('refuses unknown kinds, does not propose the kind already set, and refuses where AI is off', () => {
		const a = doc('Policy', { kind: 'policy' });
		expect(() => proposeRecognition(app, ai, e.id, [{ artifact_id: a.id, kind: 'poem' }])).toThrow(
			ValidationError
		);
		expect(proposeRecognition(app, ai, e.id, [{ artifact_id: a.id, kind: 'policy' }])).toEqual({
			proposed: 0,
			noted: 0
		});
		updateEngagement(app, human, e.id, e.version, { ai_allowed: false });
		expect(() => proposeRecognition(app, ai, e.id, [{ artifact_id: a.id, kind: 'procedure' }])).toThrow();
	});

	it('lists recognised kinds as proposals, accepted and rejected like the others', () => {
		const a = doc('SoA v3');
		const b = doc('Org chart');
		proposeRecognition(app, ai, e.id, [
			{ artifact_id: a.id, kind: 'statement_of_applicability' },
			{ artifact_id: b.id, kind: 'record' }
		]);
		expect(proposalSummary(app, e.id).byType.kind.count).toBe(2);
		expect(listProposals(app, e.id, 'kind')[0]).toMatchObject({
			type: 'kind',
			title: 'SoA v3: Statement of applicability',
			path: '/setup/documents',
			source: 'Claude through MCP'
		});
		acceptProposalItem(app, human, e.id, 'kind', a.id);
		rejectProposalItem(app, human, e.id, 'kind', b.id);
		expect(getArtifact(app, a.id).kind).toBe('statement_of_applicability');
		expect(getArtifact(app, b.id)).toMatchObject({ kind: null, proposedKind: null });
		expect(proposalSummary(app, e.id).byType.kind.count).toBe(0);
	});

	it('confirms all recognised kinds at once', () => {
		const ids = ['A', 'B', 'C'].map((t) => doc(t).id);
		proposeRecognition(
			app,
			ai,
			e.id,
			ids.map((id) => ({ artifact_id: id, kind: 'procedure' }))
		);
		expect(confirmAllKinds(app, human, e.id)).toBe(3);
		expect(documentFindings(app, e.id)).toMatchObject({ total: 3, toConfirm: 0, withoutKind: 0 });
	});
});

describe('what the documents hold for later steps (#115)', () => {
	it('names the registers and SoA, the rules referred to, and sites that are not a scope yet', () => {
		const register = doc('Riska reģistrs', { kind: 'risk_register' });
		const soa = doc('SoA');
		const policy = doc('Information security policy');
		doc('Interview photo', { kind: 'photo' });
		proposeRecognition(app, ai, e.id, [
			{ artifact_id: soa.id, kind: 'statement_of_applicability' },
			{
				artifact_id: policy.id,
				kind: 'policy',
				references: [{ title: 'NIS 2 Directive' }, { title: 'MK noteikumi Nr. 397' }],
				sites: ['Warehouse', 'Head office', 'warehouse']
			}
		]);
		const f = documentFindings(app, e.id);
		expect(f).toMatchObject({ total: 4, withoutKind: 0, toConfirm: 2 });
		expect(f.reused.map((d) => [d.kind, d.name, d.proposed])).toEqual([
			['risk_register', register.displayName, false],
			['statement_of_applicability', 'SoA', true]
		]);
		expect(f.references.map((r) => [r.title, r.inLibrary])).toEqual([
			['NIS 2 Directive', 'nis2'],
			['MK noteikumi Nr. 397', null]
		]);
		expect(f.sites.map((s) => s.name)).toEqual(['Warehouse', 'Head office']);

		// A site that is a scope now is no longer suggested.
		const multi = setScopeMode(app, human, e.id, e.version, 'multiple');
		addScope(app, human, multi.id, { name: 'Warehouse' });
		expect(documentFindings(app, e.id).sites.map((s) => s.name)).toEqual(['Head office']);
	});

	it('leaves documents captured at an event out of the set-up documents', () => {
		doc('Policy', { kind: 'policy' });
		const ev = addEvent(app, human, e.id, { title: 'Access interview' });
		doc('Whiteboard photo', { eventId: ev.id });
		expect(setupDocuments(app, e.id).map((a) => a.displayName)).toEqual(['Policy']);
		expect(documentFindings(app, e.id).withoutKind).toBe(0);
	});

	it('but a rule document captured at an event is a set-up document too, keeping its event (#139)', () => {
		const ev = addEvent(app, human, e.id, { title: 'Access interview' });
		doc('Leaver procedure', { kind: 'procedure', eventId: ev.id });
		doc('Whiteboard photo', { eventId: ev.id });
		const docs = setupDocuments(app, e.id);
		expect(docs.map((a) => a.displayName)).toEqual(['Leaver procedure']);
		expect(docs[0]!.eventId).toBe(ev.id);
	});
});
