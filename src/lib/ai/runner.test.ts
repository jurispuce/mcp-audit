import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { assignModels, checkModel, saveGateway } from '#lib/domain/ai-settings.ts';
import type { Engagement } from '#lib/domain/engagements.ts';
import { findingScaleOf, updateEngagement, getEngagement } from '#lib/domain/engagements.ts';
import { listLinks } from '#lib/domain/execution.ts';
import {
	approveFinding,
	listFindings,
	relatedUnits,
	saveDraft,
	unitCard,
	unitCards
} from '#lib/domain/findings.ts';
import { selectRequirements } from '#lib/domain/selection.ts';
import { addLimitation } from '#lib/domain/limitations.ts';
import { addItemEvidence } from '#lib/domain/finding-evidence.ts';
import { artifactExtra, getArtifact, getArtifactText, uploadArtifacts } from '#lib/domain/artifacts.ts';
import { describeImage } from '#lib/domain/image-descriptions.ts';
import { getItemHistory } from '#lib/domain/items.ts';
import { listInternal } from '#lib/domain/internal.ts';
import { failInterruptedJobs, getJob, listJobs } from '#lib/domain/jobs.ts';
import { clauseOf, requirementPage } from '#lib/domain/report-readiness.ts';
import { findRequirement, getSourceByCode, linksOf } from '#lib/domain/library.ts';
import { uploadLibraryDocuments } from '#lib/domain/library-documents.ts';
import { listPeople } from '#lib/domain/people.ts';
import { listEvents, listEvidence } from '#lib/domain/planning.ts';
import { seedTestData } from '#lib/domain/seed.ts';
import type { Actor } from '#lib/domain/write.ts';
import { fakeLlmFetch } from '../../../e2e/fake-llm.mjs';
import { makePdf } from '../../../tests/fixtures/make-docs';
import type { FetchLike } from './llm';
import {
	ACTION_TOOLS,
	auditorInstructions,
	cancelJob,
	findingBatchesFor,
	skillInstructions,
	startJob,
	taskText
} from './runner';

let app: AppDatabase;
let dir: string;
let e: Engagement;
let human: Actor;
let other: Actor;
const previous = process.env.DATA_DIR;
const fetch = fakeLlmFetch() as FetchLike;
const env = {};
const deps = { fetch, env };

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-jobs-'));
	process.env.DATA_DIR = dir;
	app = createTestDatabase();
	const seeded = await seedTestData(app, { TEST_SEED_ENABLED: 'true', DATA_DIR: dir });
	e = seeded.engagement;
	human = { userId: seeded.users.find((u) => u.role === 'admin')!.id, channel: 'ui' };
	other = { userId: seeded.users.find((u) => u.role === 'auditor')!.id, channel: 'ui' };
	saveGateway(app, human, { baseUrl: 'http://fake-gateway' });
	for (const m of ['fake-tools', 'fake-slow', 'fake-broken']) await checkModel(app, human, m, { fetch, env });
	assignModels(app, human, { default: 'fake-tools' });
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
	process.env.DATA_DIR = previous;
});

async function run(action: string, context: Record<string, unknown> = {}, actor = human) {
	const { job, done } = startJob(app, actor, { action, context: { engagement_id: e.id, ...context } }, deps);
	await done;
	return getJob(app, job.id);
}

function lastRevision(type: string, id: string) {
	return getItemHistory(app, type, id).at(-1)!;
}

describe('AI job runner (#64)', () => {
	it('every action has a skill whose instructions load, and only tools the MCP server has', () => {
		for (const action of Object.keys(ACTION_TOOLS) as (keyof typeof ACTION_TOOLS)[]) {
			expect(skillInstructions(app, action).length).toBeGreaterThan(500);
		}
	});

	it('Derive roles runs the skill as an agent loop and writes proposed roles as AI on behalf of the user', async () => {
		const job = await run('derive_roles');
		expect(job).toMatchObject({
			status: 'succeeded',
			model: 'fake-tools',
			label: 'Derive roles from documents'
		});
		expect(job.summary).toContain('Done');
		expect(job.steps.filter((s) => s.kind === 'tool').map((s) => s.text)).toEqual([
			'List documents',
			'Propose roles'
		]);

		const role = listPeople(app, e.auditeeId).find((p) => p.role === 'Backup administrator')!;
		expect(role.status).toBe('proposed');
		const rev = lastRevision('person', role.id);
		expect(rev).toMatchObject({
			channel: 'ai',
			authorAgent: 'fake-tools',
			note: 'Derive roles from documents'
		});
		expect(rev.authorUserId).toBe(human.userId);
	});

	it('Extract requirements, Draft plan, Process event materials and Propose finding(s) only make proposals', async () => {
		expect((await run('extract_internal')).status).toBe('succeeded');
		expect(listInternal(app, e.id).find((r) => r.title.startsWith('Backups are restored'))?.status).toBe(
			'proposed'
		);

		expect((await run('draft_plan')).status).toBe('succeeded');
		expect(listEvents(app, e.id).find((x) => x.title === 'Backup restore walkthrough')?.proposed).toBe(true);

		const ev = listEvents(app, e.id)[0]!;
		const before = listLinks(app, e.id).length;
		expect((await run('process_event', { event_id: ev.id })).status).toBe('succeeded');
		const links = listLinks(app, e.id);
		expect(links.length).toBe(before + 1);
		expect(links.filter((l) => l.status === 'proposed').length).toBeGreaterThan(0);

		expect((await run('propose_findings')).status).toBe('succeeded');
		const proposed = listFindings(app, e.id).filter((f) => f.status === 'proposed');
		expect(proposed).toHaveLength(1);
	});

	it('library actions extract a proposed source from a document and propose mappings', async () => {
		const [up] = await uploadLibraryDocuments(app, human, dir, [
			{ name: 'law.pdf', type: 'application/pdf', bytes: makePdf(['1. Risk management', '2. Backups']) }
		]);
		const { job, done } = startJob(
			app,
			human,
			{
				action: 'library_extract',
				context: { document_id: up!.document!.id, source_code: 'testlaw', source_title: 'Test law' }
			},
			deps
		);
		expect(job.engagementId).toBeNull();
		await done;
		expect(getJob(app, job.id).status).toBe('succeeded');
		const src = getSourceByCode(app, 'testlaw')!;
		expect(src).toMatchObject({ status: 'proposed', requirementCount: 2 });

		const map = startJob(
			app,
			human,
			{ action: 'library_mapping', context: { from_source: 'testlaw', to_source: 'nis2' } },
			deps
		);
		await map.done;
		expect(getJob(app, map.job.id).status).toBe('succeeded');
		const from = listJobs(app, { engagementId: null });
		expect(from.map((j) => j.action)).toEqual(['library_mapping', 'library_extract']);
		const links = linksOf(app, findRequirement(app, src.id, '1')!.id);
		expect(links.some((l) => l.status === 'proposed')).toBe(true);
	});

	it('finds the roles of a library document, then extracts only the chosen ones with their source text (#108)', async () => {
		const [up] = await uploadLibraryDocuments(app, human, dir, [
			{ name: 'law.pdf', type: 'application/pdf', bytes: makePdf(['1. Risk management', '2. Backups']) }
		]);
		const doc = up!.document!.id;
		const tryExtract = (roles: string) =>
			startJob(
				app,
				human,
				{ action: 'library_extract', context: { document_id: doc, source_code: 'rolelaw', roles } },
				deps
			);
		expect(() => tryExtract('essential')).toThrow('Find the roles first');

		const roles = startJob(
			app,
			human,
			{ action: 'library_roles', context: { document_id: doc, source_code: 'rolelaw' } },
			deps
		);
		await roles.done;
		expect(getJob(app, roles.job.id).status).toBe('succeeded');
		const found = getSourceByCode(app, 'rolelaw')!;
		expect(found).toMatchObject({ status: 'proposed', requirementCount: 0 });
		expect(found.roles.map((r) => r.label)).toEqual(['Essential entity', 'Important entity']);

		// Run again, asked to look for suppliers (#112): the roles there stay, Supplier is added.
		const again = startJob(
			app,
			human,
			{ action: 'library_roles', context: { document_id: doc, source_code: 'rolelaw', hint: 'suppliers' } },
			deps
		);
		expect(again.job.context.hint).toBe('suppliers');
		await again.done;
		expect(getSourceByCode(app, 'rolelaw')!.roles.map((r) => r.key)).toEqual([
			'essential',
			'important',
			'supplier'
		]);
		expect(() => tryExtract('essential,provider')).toThrow('Unknown role provider');
		const { job, done } = tryExtract('essential');
		expect(job.context.roles).toBe('essential');
		await done;
		expect(getJob(app, job.id).status).toBe('succeeded');
		const src = getSourceByCode(app, 'rolelaw')!;
		expect(src.requirementCount).toBe(1);
		expect(findRequirement(app, src.id, '1')).toMatchObject({
			roles: ['essential'],
			sourceText: 'The entity manages the risks referred to in point 3.'
		});
	});

	it('tells the model which roles to import, and how to make requirements auditable and self-contained (#108)', () => {
		const roles = taskText('library_roles', { document_id: 'd1', source_code: 'nkdl' });
		expect(roles).toContain('Do not add requirements');
		expect(roles).toContain('keep them as they are');
		expect(roles).not.toContain('look in particular');
		expect(taskText('library_roles', { document_id: 'd1', hint: 'management, suppliers' })).toContain(
			'The auditor asks you to look in particular for: management, suppliers.'
		);
		expect(roles).toContain('upsert_sources');
		const some = taskText('library_extract', { document_id: 'd1', roles: 'essential,important' });
		expect(some).toContain(
			'Import only the requirements for these roles of the source: essential, important'
		);
		expect(some).toContain('one requirement per role');
		const all = taskText('library_extract', { document_id: 'd1' });
		expect(all).toContain('If the source lists roles');
		expect(all).toContain('If the source already has requirements');
		for (const t of [some, all]) {
			expect(t).toContain('self-contained text');
			expect(t).toContain('source_text');
			expect(t).toContain('Skip provisions that are not auditable');
		}
		expect(ACTION_TOOLS.library_roles).not.toContain('upsert_requirements');
		expect(skillInstructions(app, 'library_roles')).toContain('## Find roles');
		expect(skillInstructions(app, 'library_extract')).toContain('Auditable only');
	});

	it('refuses when AI is off, no model is set, the person is not a person, or it is already running', async () => {
		const off = updateEngagement(app, human, e.id, getEngagement(app, e.id).version, { ai_allowed: false });
		expect(() =>
			startJob(app, human, { action: 'draft_plan', context: { engagement_id: off.id } }, deps)
		).toThrow(/switched off/);
		updateEngagement(app, human, e.id, off.version, { ai_allowed: true });

		expect(() =>
			startJob(
				app,
				{ ...human, channel: 'mcp', agent: 'Claude' },
				{ action: 'draft_plan', context: { engagement_id: e.id } },
				deps
			)
		).toThrow(/Only a person/);
		expect(() => startJob(app, human, { action: 'nope', context: {} }, deps)).toThrow(/Unknown AI action/);
		expect(() =>
			startJob(app, human, { action: 'process_event', context: { engagement_id: e.id } }, deps)
		).toThrow(/Choose the event/);

		assignModels(app, human, { default: 'fake-slow' });
		const first = startJob(app, human, { action: 'draft_plan', context: { engagement_id: e.id } }, deps);
		expect(() =>
			startJob(app, human, { action: 'draft_plan', context: { engagement_id: e.id } }, deps)
		).toThrow(/already running/);
		cancelJob(app, human, first.job.id);
		await first.done;

		assignModels(app, human, { default: null });
		expect(() =>
			startJob(app, human, { action: 'draft_plan', context: { engagement_id: e.id } }, deps)
		).toThrow(/No model is set/);
	});

	it("uses the engagement's llm_profile model", async () => {
		updateEngagement(app, human, e.id, getEngagement(app, e.id).version, { llm_profile: 'fake-broken' });
		const job = await run('draft_plan');
		expect(job.model).toBe('fake-broken');
	});

	it('a job can be cancelled; what it proposed so far stays', async () => {
		assignModels(app, human, { default: 'fake-slow' });
		const { job, done } = startJob(
			app,
			human,
			{ action: 'draft_plan', context: { engagement_id: e.id } },
			deps
		);
		cancelJob(app, human, job.id);
		await done;
		expect(getJob(app, job.id).status).toBe('cancelled');
	});

	it('only the starter or an admin can cancel', async () => {
		assignModels(app, human, { default: 'fake-slow' });
		const { job, done } = startJob(
			app,
			other,
			{ action: 'draft_plan', context: { engagement_id: e.id } },
			deps
		);
		cancelJob(app, human, job.id); // admin
		await done;
		expect(getJob(app, job.id).status).toBe('cancelled');

		const second = startJob(app, human, { action: 'draft_plan', context: { engagement_id: e.id } }, deps);
		expect(() => cancelJob(app, other, second.job.id)).toThrow(/Only the person who started/);
		cancelJob(app, human, second.job.id);
		await second.done;
	});

	it('reports gateway failures clearly', async () => {
		assignModels(app, human, { default: 'fake-broken' });
		const job = await run('draft_plan');
		expect(job.status).toBe('failed');
		expect(job.error).toBe('The AI gateway answered 500: Upstream model exploded');
	});

	it('keeps the model on its engagement and its own tools', async () => {
		const otherEngagement = '00000000-0000-0000-0000-000000000000';
		let turn = 0;
		const sneaky: FetchLike = async () => {
			turn += 1;
			const calls =
				turn === 1
					? [
							{
								id: 'a',
								type: 'function',
								function: {
									name: 'list_artifacts',
									arguments: JSON.stringify({ engagement_id: otherEngagement })
								}
							},
							{ id: 'b', type: 'function', function: { name: 'revert', arguments: '{}' } },
							{ id: 'c', type: 'function', function: { name: 'list_artifacts', arguments: 'not json' } }
						]
					: [];
			return new Response(
				JSON.stringify({ choices: [{ message: { content: calls.length ? null : 'ok', tool_calls: calls } }] })
			);
		};
		const { job, done } = startJob(
			app,
			human,
			{ action: 'derive_roles', context: { engagement_id: e.id } },
			{ fetch: sneaky, env }
		);
		await done;
		const steps = getJob(app, job.id).steps.filter((s) => s.kind === 'tool');
		expect(steps.map((s) => s.ok)).toEqual([false, false, false]);
		expect(steps[0]!.text).toContain('works only on engagement');
		expect(steps[1]!.text).toContain('not available to this action');
	});

	it('a restart closes jobs that were running', async () => {
		assignModels(app, human, { default: 'fake-slow' });
		const { job, done } = startJob(
			app,
			human,
			{ action: 'draft_plan', context: { engagement_id: e.id } },
			deps
		);
		expect(failInterruptedJobs(app)).toBe(1);
		expect(getJob(app, job.id)).toMatchObject({
			status: 'failed',
			error: expect.stringContaining('restarted')
		});
		cancelJob(app, human, job.id);
		await done;
	});

	it('sends the assistant message back as the gateway returned it, thinking blocks included', async () => {
		const bodies: { messages: Record<string, unknown>[] }[] = [];
		const thinking = [{ type: 'thinking', thinking: '', signature: 'sig-abc' }];
		const claudeLike: FetchLike = async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			bodies.push(body);
			const first = bodies.length === 1;
			return new Response(
				JSON.stringify({
					choices: [
						{
							finish_reason: first ? 'tool_calls' : 'stop',
							message: first
								? {
										role: 'assistant',
										content: null,
										thinking_blocks: thinking,
										tool_calls: [
											{ id: 't1', type: 'function', function: { name: 'list_artifacts', arguments: '{}' } }
										]
									}
								: { role: 'assistant', content: 'Nothing to propose.' }
						}
					]
				})
			);
		};
		const { job, done } = startJob(
			app,
			human,
			{ action: 'derive_roles', context: { engagement_id: e.id } },
			{ fetch: claudeLike, env }
		);
		await done;
		expect(getJob(app, job.id).status).toBe('succeeded');
		const assistant = bodies[1]!.messages.find((m) => m.role === 'assistant')!;
		expect(assistant.thinking_blocks).toEqual(thinking);
		expect(bodies[0]).toMatchObject({ max_tokens: 16000, tool_choice: 'auto' });
	});

	it("a model's refusal ends the job with a clear message", async () => {
		const refusing: FetchLike = async () =>
			new Response(
				JSON.stringify({
					choices: [{ finish_reason: 'content_filter', message: { role: 'assistant', content: '' } }]
				})
			);
		const { job, done } = startJob(
			app,
			human,
			{ action: 'derive_roles', context: { engagement_id: e.id } },
			{ fetch: refusing, env }
		);
		await done;
		expect(getJob(app, job.id)).toMatchObject({
			status: 'failed',
			error: expect.stringContaining('declined to continue')
		});
	});
});

describe('Describe images (#119)', () => {
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
	async function screenshot(name = 'SCR-20261201-ozcy.png') {
		const [r] = await uploadArtifacts(app, human, path.join(dir, 'files'), e.id, [
			{ name, type: 'image/png', bytes: png }
		]);
		return r!.artifact!;
	}

	it('a model that can see writes what each image shows, as its text, marked as written by AI', async () => {
		const shot = await screenshot();
		expect(getArtifact(app, shot.id).textStatus).not.toBe('extracted');
		expect(() => getArtifactText(app, shot.id)).toThrow('look at it with get_artifact_image');

		const job = await run('describe_images');
		expect(job).toMatchObject({ status: 'succeeded', label: 'Describe images' });
		expect(job.summary).toContain('1 of 1 image described');
		const a = getArtifact(app, shot.id);
		expect(a.textStatus).toBe('extracted');
		expect(a.description).toContain('Image described by fake-tools on behalf of');
		expect(a.description).toContain('Written by AI: check it against the image.');
		expect(getArtifactText(app, shot.id).text).toContain('Findings: 2 high, 5 medium, 11 low.');
		expect(getItemHistory(app, 'artifact', shot.id)[0]).toMatchObject({
			channel: 'ai',
			authorAgent: 'fake-tools'
		});
		// Nothing left to describe: a second run says so.
		expect((await run('describe_images')).summary).toBe('No image without a description.');

		// A person corrects it: a new version, in their name.
		describeImage(app, human, e.id, shot.id, 'A Nessus report of 2026-11-28: 2 high findings.');
		expect(getArtifact(app, shot.id).description).toMatch(
			/^\[Image described by [^\]]+\]\n\nA Nessus report/
		);
		expect(getItemHistory(app, 'artifact', shot.id)[0]).toMatchObject({
			channel: 'ui',
			note: 'Description changed'
		});
	});

	it('a model that cannot take images is said in words', async () => {
		const shot = await screenshot();
		const refusing: FetchLike = async (url, init) =>
			String(init?.body ?? '').includes('image_url')
				? new Response(JSON.stringify({ error: { message: 'This model does not support image input.' } }), {
						status: 400
					})
				: fetch(url, init);
		const { job, done } = startJob(
			app,
			human,
			{ action: 'describe_images', context: { engagement_id: e.id } },
			{ fetch: refusing, env }
		);
		await done;
		const j = getJob(app, job.id);
		expect(j.status).toBe('failed');
		expect(j.error).toContain('The model fake-tools cannot read images.');
		expect(getArtifact(app, shot.id).description).toBeNull();
	});

	it('Process uploaded files: an internal requirement from the file, follow-up evidence that tests it, and a link (#139)', async () => {
		const [ev, later] = listEvents(app, e.id).filter((x) => x.evidence.total > 0);
		const [r] = await uploadArtifacts(
			app,
			human,
			path.join(dir, 'files'),
			e.id,
			[
				{
					name: 'leaver-procedure.txt',
					type: 'text/plain',
					bytes: new TextEncoder().encode('2 Leavers are disabled on their last day.')
				}
			],
			{ eventId: ev!.id }
		);
		const job = await run('process_files', { event_id: ev!.id, followup_event_id: later!.id });
		expect(job.status).toBe('succeeded');
		const int = listInternal(app, e.id).find((x) => x.title === 'Leavers are disabled on their last day')!;
		expect(int).toMatchObject({ status: 'proposed', artifactId: r!.artifact!.id });
		const followUp = listEvidence(app, e.id).find(
			(x) => x.text === 'Leaver list showing last day and disable date'
		)!;
		expect(followUp).toMatchObject({ eventId: later!.id, internalIds: [int.id], proposed: true });
		expect(listLinks(app, e.id, { artifactId: r!.artifact!.id })).toMatchObject([{ status: 'proposed' }]);
		expect(taskText('process_files', { engagement_id: e.id, event_id: ev!.id })).toContain('Follow-up after');
	});

	it('run for an event, it goes on to propose links from the images to its planned evidence (#124)', async () => {
		const ev = listEvents(app, e.id).find((x) => x.evidence.total > 0)!;
		const [r] = await uploadArtifacts(
			app,
			human,
			path.join(dir, 'files'),
			e.id,
			[{ name: 'Screenshot 2026-12-03 10.42.png', type: 'image/png', bytes: png }],
			{ eventId: ev.id }
		);
		const job = await run('describe_images', { event_id: ev.id });
		expect(job.status).toBe('succeeded');
		expect(getArtifact(app, r!.artifact!.id).textStatus).toBe('extracted');
		expect(listLinks(app, e.id, { artifactId: r!.artifact!.id })).toMatchObject([
			{ status: 'proposed', locator: 'whole screenshot' }
		]);
		// Run for the engagement, it only describes.
		expect(taskText('describe_images', { engagement_id: e.id })).toBe(
			'Describe the images of the engagement that have no description yet.'
		);
	});

	it('recognising documents names exactly those the Documents step counts as without a kind (#189)', () => {
		const some = taskText('recognise_documents', {}, { unkinded: ['SYS-21 shot.png (id a1)'] });
		expect(some).toContain(
			'exactly these documents, the ones the Documents step counts as having no kind: SYS-21 shot.png (id a1)'
		);
		expect(taskText('recognise_documents', {}, { unkinded: [] })).toMatch(/record nothing and say so/);
	});
});

describe('Reword with AI (#151)', () => {
	it('rewords the finding for the value the auditor chose, as a proposal, and needs a unit and a value', async () => {
		const unit = unitCards(app, e.id)[0]!.unitId;
		const scale = findingScaleOf(app, e.id);
		const obs = scale.find((v) => v.code === 'obs')!;
		saveDraft(app, human, e.id, unit, {
			findingValueId: scale.find((v) => v.code === 'ofi')!.id,
			rationale: 'Could be better.'
		});
		expect(
			taskText('propose_findings', { unit_id: 'u1', value_code: 'obs', value_label: 'Observation' })
		).toMatch(/the auditor decided its value is "obs" \(Observation\).*Do not change the value/);
		await expect(run('propose_findings', { value_id: obs.id })).rejects.toThrow(
			/Choose the finding to reword/
		);
		await expect(run('propose_findings', { unit_id: unit, value_id: 'nope' })).rejects.toThrow(
			/Choose a finding value first/
		);

		const job = await run('propose_findings', { unit_id: unit, value_id: obs.id });
		expect(job.status).toBe('succeeded');
		expect(job.context).toMatchObject({ unit_id: unit, value_code: 'obs', value_label: 'Observation' });
		const f = listFindings(app, e.id).find((x) => x.unitId === unit)!;
		expect(f).toMatchObject({ status: 'proposed', value: { code: 'obs' } });
		expect(f.rationale).toContain('Reworded for Observation');
		// The auditor's choice is saved as their draft first (#183), then AI writes the rationale.
		expect(getItemHistory(app, 'finding', f.id).map((h) => h.channel)).toEqual(['ai', 'ui', 'ui']);
	});
});

describe('Process with AI on Run, Inbox (#160)', () => {
	it('processes one file without an event: proposes links to planned evidence anywhere in the engagement', async () => {
		const files = path.join(dir, 'files');
		const [up] = await uploadArtifacts(app, human, files, e.id, [
			{ name: 'leavers.txt', type: 'text/plain', bytes: new TextEncoder().encode('Leaver list 2026.') }
		]);
		const file = up!.artifact!;
		expect(taskText('process_files', { artifact_id: file.id })).toMatch(
			/Process file .* from Run, Inbox: .*belongs to no event.*get_event_status for each event/s
		);
		await expect(run('process_files', {})).rejects.toThrow(/Choose the event/);

		const job = await run('process_files', { artifact_id: file.id });
		expect(job.status).toBe('succeeded');
		expect(job.context).toEqual({ engagement_id: e.id, artifact_id: file.id });
		const links = listLinks(app, e.id).filter((l) => l.artifactId === file.id);
		expect(links).toHaveLength(1);
		expect(links[0]).toMatchObject({ status: 'proposed', locator: 'whole image' });
	});

	it('shows an image and what it shows; other files have neither', async () => {
		const files = path.join(dir, 'files');
		const [png, txt] = await uploadArtifacts(app, human, files, e.id, [
			{ name: 'shot.png', type: 'image/png', bytes: new TextEncoder().encode('png') },
			{ name: 'notes.txt', type: 'text/plain', bytes: new TextEncoder().encode('Notes.') }
		]);
		expect(artifactExtra(png!.artifact!, e.id)).toEqual({
			kind: 'artifact',
			imageUrl: `/e/${e.id}/documents/${png!.artifact!.id}/file`,
			description: null
		});
		expect(artifactExtra({ ...txt!.artifact!, description: null }, e.id).imageUrl).toBeNull();
		expect(
			artifactExtra({ ...png!.artifact!, description: '[Image described by m for A]\n\nA login page.' }, e.id)
				.description
		).toBe('A login page.');
	});
});

describe('Propose findings on a long engagement (#168)', () => {
	it('works through the units without a finding in batches, and a run again continues with the rest', async () => {
		const job = { action: 'propose_findings' as const, context: { engagement_id: e.id } };
		expect(findingBatchesFor(app, job, 3)!.map((b) => b.length)).toEqual([3, 3, 2]);
		expect(findingBatchesFor(app, { ...job, context: { ...job.context, unit_id: 'u1' } })).toBeNull();
		expect(taskText('propose_findings', { unit_ids: 'a,b' })).toMatch(/each of these assessment units.*a, b/);

		// The fake model proposes for the first unit of each batch: eight units are one batch.
		const first = await run('propose_findings');
		expect(first.status).toBe('succeeded');
		expect(first.summary).toMatch(
			/^Findings proposed for 1 of the 8 units that had none\. 7 still have none/
		);
		expect(first.steps.some((s) => s.text === 'Units 1 to 8 of 8 without a finding.')).toBe(true);
		expect(listFindings(app, e.id)).toHaveLength(1);

		const again = await run('propose_findings');
		expect(again.summary).toMatch(/^Findings proposed for 1 of the 7 units that had none/);
		expect(listFindings(app, e.id)).toHaveLength(2);
		expect(new Set(listFindings(app, e.id).map((f) => f.unitId)).size).toBe(2);
	});
});

describe('Redraft with AI from evidence after fieldwork (#206)', () => {
	it('takes the selected units whatever their finding, and needs a selection', async () => {
		const units = unitCards(app, e.id)
			.slice(0, 2)
			.map((c) => c.unitId);
		const job = {
			action: 'propose_findings' as const,
			context: { engagement_id: e.id, units: units.join(','), redraft: '1' }
		};
		expect(findingBatchesFor(app, job)).toEqual([units]);
		expect(taskText('propose_findings', { unit_ids: units.join(','), redraft: '1' })).toMatch(
			/^Redraft the findings of these assessment units/
		);
		await expect(run('propose_findings', { redraft: '1' })).rejects.toThrow(/Choose the findings to redraft/);
	});
});

describe('A finding stays on its own requirement (#208)', () => {
	it('names the heading, the sub-requirements and the units on the same evidence, and proposes headings last', () => {
		const nis2 = getSourceByCode(app, 'nis2')!;
		const heading = findRequirement(app, nis2.id, 'Art. 21(2)') ?? findRequirement(app, nis2.id, 'Art. 21');
		expect(heading).toBeTruthy();
		selectRequirements(app, human, e.id, [heading!.id]);
		const cards = unitCards(app, e.id);
		const sub = cards.find(
			(c) =>
				c.refCode.startsWith(`${heading!.refCode}(`) &&
				cards.some((h) => h.requirementId === heading!.id && h.scopeId === c.scopeId)
		)!;
		const head = cards.find((c) => c.requirementId === heading!.id && c.scopeId === sub.scopeId)!;

		const ofHead = relatedUnits(app, e.id, head.unitId);
		expect(ofHead.parent).toBeNull();
		expect(ofHead.children.map((u) => u.refCode)).toContain(sub.refCode);
		expect(ofHead.children.every((u) => u.refCode.startsWith(head.refCode))).toBe(true);
		const ofSub = relatedUnits(app, e.id, sub.unitId);
		expect(ofSub.parent?.unitId).toBe(head.unitId);
		expect(ofSub.children).toEqual([]);

		// A sibling whose finding relies on the same evidence is named, with that finding in short.
		const sibling = cards.find(
			(c) => c.scopeId === sub.scopeId && c.unitId !== sub.unitId && c.unitId !== head.unitId
		)!;
		const shared = listEvidence(app, e.id)[0]!.id;
		saveDraft(app, human, e.id, sibling.unitId, {
			findingValueId: findingScaleOf(app, e.id).find((v) => v.code === 'na')!.id,
			rationale: 'No competence records.',
			statement: 'No training records were provided (DOC-01).',
			evidenceItemIds: [shared]
		});
		const again = relatedUnits(app, e.id, sub.unitId, [shared]);
		expect(again.sameEvidence.map((u) => [u.unitId, u.finding?.statement])).toEqual([
			[sibling.unitId, 'No training records were provided (DOC-01).']
		]);

		// The whole engagement is proposed with headings after their sub-requirements.
		const order = findingBatchesFor(app, {
			action: 'propose_findings',
			context: { engagement_id: e.id }
		})!.flat();
		expect(order.indexOf(head.unitId)).toBeGreaterThan(order.indexOf(sub.unitId));
		expect(taskText('propose_findings', { unit_ids: 'a,b' })).toMatch(/Stay on the requirement/);
		expect(taskText('complete_findings', { unit_ids: 'a' })).toMatch(/refer to that finding by its F code/);
		expect(taskText('complete_findings', { gap: 'advice', unit_id: 'a' })).toMatch(
			/Separate the advice from the statement.*recommendation/s
		);
	});
});

describe('The requirement page (#212)', () => {
	it('names the clause, lists its requirements as a tree, and redrafts with the auditor’s instructions', async () => {
		expect(clauseOf('9.2.1')).toBe('9');
		expect(clauseOf('A.5.6')).toBe('A.5');
		expect(clauseOf('Art. 21(2)(b)')).toBe('Art. 21');

		const nis2 = getSourceByCode(app, 'nis2')!;
		const heading = findRequirement(app, nis2.id, 'Art. 21(2)') ?? findRequirement(app, nis2.id, 'Art. 21');
		selectRequirements(app, human, e.id, [heading!.id]);
		const cards = unitCards(app, e.id);
		const head = cards.find((c) => c.requirementId === heading!.id)!;
		const p = requirementPage(app, e.id, head.unitId);
		expect(p.clause).toBe('Art. 21');
		expect(p.row.unitId).toBe(head.unitId);
		const me = p.tree.find((n) => n.current)!;
		expect(me.unitId).toBe(head.unitId);
		const subs = p.tree.filter((n) => n.refCode.startsWith(`${head.refCode}(`));
		expect(subs.length).toBeGreaterThan(0);
		expect(subs.every((n) => n.depth > me.depth)).toBe(true);
		expect(p.tree.every((n) => clauseOf(n.refCode) === 'Art. 21')).toBe(true);
		expect(p.order.map((x) => x.unitId)).toContain(head.unitId);
		expect(() => requirementPage(app, e.id, 'nope')).toThrow(/not found/);

		// Redraft with instructions: kept on the job, and given to AI as the auditor's words.
		const run = startJob(
			app,
			human,
			{
				action: 'propose_findings',
				context: { engagement_id: e.id, units: head.unitId, redraft: '1', instructions: '  Weigh OBV-03.  ' }
			},
			{ ...deps }
		);
		expect(run.job.context.instructions).toBe('Weigh OBV-03.');
		await run.done;
		const t = taskText('propose_findings', { unit_ids: 'a', redraft: '1', instructions: 'Weigh OBV-03.' });
		expect(t).toMatch(/auditor's instructions for this redraft, in their words: «Weigh OBV-03\.»/);
		expect(taskText('propose_findings', { unit_ids: 'a', redraft: '1' })).not.toMatch(
			/instructions for this redraft/
		);
	});

	it('any AI run takes the auditor’s instructions: in its steps and after its task, never overriding the rules (#237)', async () => {
		const unit = unitCards(app, e.id)[0]!;
		const run = startJob(
			app,
			human,
			{
				action: 'complete_findings',
				context: {
					engagement_id: e.id,
					gap: 'statement',
					unit_id: unit.unitId,
					instructions: ' One sentence. '
				}
			},
			{ ...deps }
		);
		expect(run.job.context.instructions).toBe('One sentence.');
		expect(run.job.steps.map((x) => x.text)).toContain('Your instructions: One sentence.');
		await run.done;
		const words = auditorInstructions('complete_findings', { instructions: 'One sentence.' });
		expect(words).toMatch(/auditor's instructions for this run, in their words: «One sentence\.»/);
		expect(words).toMatch(/waits for the auditor's review/);
		expect(auditorInstructions('complete_findings', {})).toBe('');
		// A redraft words them itself.
		expect(auditorInstructions('propose_findings', { redraft: '1', instructions: 'x' })).toBe('');
		expect(() =>
			startJob(
				app,
				human,
				{
					action: 'complete_findings',
					context: { engagement_id: e.id, gap: 'statement', instructions: 'x'.repeat(2001) }
				},
				{ ...deps }
			)
		).toThrow(/under 2,000 characters/);
	});
});

describe('Proportionate evidence (#210)', () => {
	it('judges a redraft afresh, weighs the auditor’s observation, and does not hold a heading at Not verified', () => {
		const redraft = taskText('propose_findings', { unit_ids: 'a', redraft: '1' });
		expect(redraft).toMatch(/Judge it afresh from all the evidence/);
		expect(redraft).not.toMatch(/Keep the current value/);
		for (const t of [
			redraft,
			taskText('propose_findings', { unit_ids: 'a,b' }),
			taskText('propose_findings', { unit_id: 'a' }),
			taskText('propose_findings', {})
		]) {
			expect(t).toMatch(/Reasonable assurance, not certainty/);
			expect(t).toMatch(
				/What the auditor saw, examined or took part in is objective evidence, not testimony/
			);
			expect(t).toMatch(/missing evidence never makes a non-conformity/);
		}
		expect(taskText('propose_findings', { unit_ids: 'a,b' })).toMatch(
			/does not hold its heading at Not verified.*Name limitations by their L code/
		);
		const app_ = skillInstructions(app, 'propose_findings');
		expect(app_).toMatch(/Reasonable assurance, not certainty/);
		expect(app_).not.toMatch(/Keep the value when the new evidence does not change it/);
	});
});

describe('Check the evidence with AI (#198)', () => {
	it('describes the added images and proposes the links of what the auditor added on the row', async () => {
		const item = listEvidence(app, e.id)[0]!;
		const r = await addItemEvidence(app, human, path.join(dir, 'files'), e.id, item.id, {
			note: 'The CTO showed the export.',
			files: [{ name: 'export.png', type: 'image/png', bytes: new TextEncoder().encode('png') }],
			sufficiency: 'ai'
		});
		const ids = r.artifacts.map((a) => a.id);
		await expect(run('assess_evidence', { evidence_item_id: item.id })).rejects.toThrow(/Add the evidence/);
		const job = await run('assess_evidence', { evidence_item_id: item.id, artifact_ids: ids.join(',') });
		expect(job.status).toBe('succeeded');
		expect(job.steps.some((s) => /Describ/.test(s.text))).toBe(true);
		const links = listLinks(app, e.id).filter(
			(l) => l.evidenceItemId === item.id && ids.includes(l.artifactId)
		);
		expect(links.map((l) => [l.status, l.sufficiency])).toEqual([
			['proposed', 'partial'],
			['proposed', 'partial']
		]);
	});
});

describe('Reword a redraft for the auditor’s value (#218)', () => {
	it('keeps the approved finding locked and rewords the redraft beside it for the value chosen', async () => {
		const value = (code: string) => findingScaleOf(app, e.id).find((v) => v.code === code)!.id;
		const unit = unitCards(app, e.id)[0]!.unitId;
		const f = approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, unit, { findingValueId: value('na'), rationale: 'Nothing received.' }).id
		);
		const job = await run('propose_findings', { unit_id: unit, value_id: value('obs') });
		expect(job.status).toBe('succeeded');
		const after = listFindings(app, e.id).find((x) => x.id === f.id)!;
		expect(after.status).toBe('approved');
		expect(after.value?.code).toBe('na');
		expect(after.proposedRevision?.findingValueId).toBe(value('obs'));
		expect(after.proposedRevision?.rationale).toContain('Reworded for Observation');
	});
});

describe('Complete findings (#194)', () => {
	it('proposes the missing statements and limitations of approved findings, without changing them', async () => {
		const value = (code: string) => findingScaleOf(app, e.id).find((v) => v.code === code)!.id;
		const [a, b, c] = unitCards(app, e.id).map((x) => x.unitId) as [string, string, string];
		const obs = approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, a, { findingValueId: value('obs'), rationale: 'Outdated.' }).id
		);
		approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, b, {
				findingValueId: value('obs'),
				rationale: 'Late.',
				statement: 'Has one.'
			}).id
		);
		const na = approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, c, { findingValueId: value('na'), rationale: 'Not received.' }).id
		);
		app.sqlite.prepare("UPDATE finding SET limitation_ids = '[]' WHERE id = ?").run(na.id);
		addLimitation(app, human, e.id, { text: 'Records not handed over' });

		const job = { action: 'complete_findings' as const, context: { engagement_id: e.id, gap: 'statement' } };
		expect(findingBatchesFor(app, job)).toEqual([[a]]);
		await expect(run('complete_findings', { gap: 'other' })).rejects.toThrow(
			/statements, the limitations or the advice/
		);
		const r = await run('complete_findings', { gap: 'statement' });
		expect(r.status).toBe('succeeded');
		expect(r.summary).toMatch(/^Proposed for 1 of the 1 findings without a statement\./);
		const after = listFindings(app, e.id).find((f) => f.id === obs.id)!;
		expect(after).toMatchObject({ status: 'approved', statement: null });
		expect(after.proposedStatement).toMatch(/the fact found \(DOC-01\)/);
		expect(getItemHistory(app, 'finding', obs.id)[0]).toMatchObject({
			authorAgent: 'fake-tools',
			channel: 'ai'
		});
		// Proposed already: a run again has nothing left to do.
		expect(findingBatchesFor(app, job)).toEqual([]);

		await run('complete_findings', { gap: 'limitations' });
		expect(listFindings(app, e.id).find((f) => f.id === na.id)!.proposedLimitationIds).toHaveLength(1);
	});
});

describe('AI cost of a run (#157)', () => {
	it('records each model call with its tokens, cost and call id', async () => {
		const job = await run('derive_roles');
		const rows = app.sqlite.prepare('SELECT * FROM ai_usage WHERE job_id = ? ORDER BY at').all(job.id) as {
			model: string;
			cost: number;
			prompt_tokens: number;
			request_id: string;
			source: string;
			engagement_id: string;
			action: string;
		}[];
		expect(rows.length).toBeGreaterThan(1);
		expect(rows[0]).toMatchObject({
			model: 'fake-tools',
			cost: 0.0125,
			prompt_tokens: 20,
			source: 'live',
			engagement_id: e.id,
			action: 'derive_roles'
		});
		expect(new Set(rows.map((r) => r.request_id)).size).toBe(rows.length);
	});
});

describe('Read the answers with AI (#166)', () => {
	it('reads a filled-in action plan into proposed answers', async () => {
		const c = unitCards(app, e.id).find((x) => x.refCode === 'Art. 21(2)(i)')!;
		const item = c.evidence[0]!;
		const { updateEvidence } = await import('#lib/domain/planning.ts');
		updateEvidence(
			app,
			human,
			e.id,
			item.id,
			listEvidence(app, e.id).find((x) => x.id === item.id)!.version,
			{
				status: 'received'
			}
		);
		const minor = findingScaleOf(app, e.id).find((v) => v.code === 'minor')!;
		const { approveFinding } = await import('#lib/domain/findings.ts');
		const f = saveDraft(app, human, e.id, c.unitId, { findingValueId: minor.id, evidenceItemIds: [item.id] });
		approveFinding(app, human, e.id, f.id);
		const [up] = await uploadArtifacts(app, human, path.join(dir, 'files'), e.id, [
			{ name: 'plan.txt', type: 'text/plain', bytes: new TextEncoder().encode('F-01 accepted; disabled.') }
		]);
		await expect(run('read_responses', {})).rejects.toThrow(/Choose the filled-in action plan/);
		const job = await run('read_responses', { artifact_id: up!.artifact!.id });
		expect(job.status).toBe('succeeded');
		const { listResponses } = await import('#lib/domain/responses.ts');
		expect(listResponses(app, e.id)).toEqual([
			expect.objectContaining({ proposed: true, owner: 'Head of IT', sourceArtifactId: up!.artifact!.id })
		]);
	});
});

describe('report skills in the app (#167)', () => {
	it('drafts the verdict and conclusion as proposals; a person accepts or rejects them', async () => {
		const job = await run('write_report');
		expect(job.status).toBe('succeeded');
		const b = getEngagement(app, e.id).reportBasis;
		expect(b.verdict).toBeNull();
		expect(b.proposedVerdict).toContain('leavers keep accounts too long');
		expect(b.proposedConclusion).toContain('partly conforms');
		const { reviewReportProposal } = await import('#lib/domain/engagements.ts');
		const ai = { userId: human.userId, agent: 'x', channel: 'ai' as const };
		expect(() => reviewReportProposal(app, ai, e.id, 'verdict', 'accept')).toThrow();
		const after = reviewReportProposal(app, human, e.id, 'verdict', 'accept');
		expect(after.reportBasis.verdict).toContain('leavers');
		expect(after.reportBasis.proposedVerdict).toBeFalsy();
		const rejected = reviewReportProposal(app, human, e.id, 'conclusion', 'reject').reportBasis;
		expect(rejected.conclusion).toBeNull();
		expect(rejected.proposedConclusion).toBeFalsy();
	});

	it('drafts the report basis as proposals beside what the auditor wrote, the fields asked for only (#230)', async () => {
		const { setReportBasis, reviewReportProposal } = await import('#lib/domain/engagements.ts');
		setReportBasis(app, human, e.id, { distribution: 'Board only.' });
		const one = await run('write_report_basis', { fields: 'classification,bogus' });
		expect(one.status).toBe('succeeded');
		let b = getEngagement(app, e.id).reportBasis;
		expect(b.classification).toBeNull();
		expect(b.proposedClassification).toContain('CONFIDENTIAL');
		expect(b.proposedObjective).toBeFalsy();

		const all = await run('write_report_basis');
		expect(all.status).toBe('succeeded');
		b = getEngagement(app, e.id).reportBasis;
		// What the auditor wrote stays; AI's text waits beside it.
		expect(b.distribution).toBe('Board only.');
		expect(b.proposedDistribution).toContain('CEO and CISO');
		expect(b.proposedMethod).toContain('meeting with the CISO');
		const after = reviewReportProposal(app, human, e.id, 'objective', 'accept').reportBasis;
		expect(after.objective).toContain('NIS2');
		expect(after.proposedObjective).toBeFalsy();
		// The task names the fields and gives the templates filled from the engagement.
		const { taskText } = await import('./runner');
		expect(taskText('write_report_basis', {}, { basisBrief: 'Fields to draft: objective.' })).toContain(
			'Fields to draft: objective.'
		);
	});

	it('reviews the answers with a comment on each, changing nothing', async () => {
		const c = unitCards(app, e.id).find((x) => x.refCode === 'Art. 21(2)(i)')!;
		const item = c.evidence[0]!;
		const { updateEvidence } = await import('#lib/domain/planning.ts');
		updateEvidence(
			app,
			human,
			e.id,
			item.id,
			listEvidence(app, e.id).find((x) => x.id === item.id)!.version,
			{
				status: 'received'
			}
		);
		const minor = findingScaleOf(app, e.id).find((v) => v.code === 'minor')!;
		const { approveFinding } = await import('#lib/domain/findings.ts');
		const f = saveDraft(app, human, e.id, c.unitId, { findingValueId: minor.id, evidenceItemIds: [item.id] });
		approveFinding(app, human, e.id, f.id);
		const { recordResponse, listResponses } = await import('#lib/domain/responses.ts');
		const r = recordResponse(app, human, e.id, f.id, {
			decision: 'accepted',
			root_cause: 'Accounts were not disabled.'
		});
		const job = await run('review_responses');
		expect(job.status).toBe('succeeded');
		const { listComments } = await import('#lib/domain/comments.ts');
		expect(listComments(app, 'cap_response', r.id).map((x) => x.body)).toEqual([
			'The root cause only restates the finding; ask why contractors were left out.'
		]);
		expect(listResponses(app, e.id)[0]).toMatchObject({
			rootCause: 'Accounts were not disabled.',
			version: 1
		});
	});
});

describe('Reword with AI reads the evidence the auditor added (#179)', () => {
	it('describes a screenshot linked to the unit first, and the task points at the added documents', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		const { addFindingEvidence } = await import('#lib/domain/finding-evidence.ts');
		const r = await addFindingEvidence(app, human, path.join(dir, 'files'), e.id, c.unitId, {
			files: [{ name: 'console.png', type: 'image/png', bytes: new TextEncoder().encode('png console') }],
			itemIds: [c.evidence[0]!.id]
		});
		expect(getArtifact(app, r.artifacts[0]!.id).description).toBeNull();
		const obs = findingScaleOf(app, e.id).find((v) => v.code === 'obs')!;
		expect(
			taskText('propose_findings', { unit_id: c.unitId, value_code: 'obs', value_label: 'Observation' })
		).toContain('Read every document linked to its evidence with get_artifact_text');
		const job = await run('propose_findings', { unit_id: c.unitId, value_id: obs.id });
		expect(job.status).toBe('succeeded');
		expect(getArtifact(app, r.artifacts[0]!.id).description).toBeTruthy();
	});
});

describe('Reword with AI to a value the auditor chose (#183)', () => {
	it('writes a conformity the auditor chose although a suspected issue is open; AI choosing alone still may not', async () => {
		const c = unitCards(app, e.id).find((x) => x.refCode === 'Art. 21(2)(i)')!;
		const { addNote } = await import('#lib/domain/execution.ts');
		addNote(app, human, e.id, listEvents(app, e.id)[0]!.id, {
			type: 'issue',
			text: 'Merge without approval on 30 Nov',
			mentions: [{ type: 'requirement', id: c.requirementId, label: c.refCode }]
		});
		expect(unitCard(app, e.id, c.unitId).suspectedIssues).toHaveLength(1);
		const conform = findingScaleOf(app, e.id).find((v) => v.code === 'c')!;
		const { proposeFinding } = await import('#lib/domain/findings.ts');
		const ai = { userId: human.userId, agent: 'x', channel: 'mcp' as const };
		expect(() =>
			proposeFinding(app, ai, e.id, c.unitId, { findingValueId: conform.id, rationale: 'x' })
		).toThrow(/suspected issue/);
		const job = await run('propose_findings', { unit_id: c.unitId, value_id: conform.id });
		expect(job.status).toBe('succeeded');
		expect(unitCard(app, e.id, c.unitId).finding).toMatchObject({ status: 'proposed', value: { code: 'c' } });
		expect(
			taskText('propose_findings', { unit_id: 'u', value_code: 'c', value_label: 'Conformity' })
		).toContain('An open suspected issue does not stop you here');
	});
});
