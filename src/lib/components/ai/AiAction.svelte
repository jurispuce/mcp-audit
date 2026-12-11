<script lang="ts">
	import AiSummary from './AiSummary.svelte';
	import { onDestroy } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import Icon from '../Icon.svelte';

	/**
	 * An in-app AI button. Starts the action as a background job on the server, shows its progress, and
	 * can cancel it. What the action writes arrives as proposals, so the screen refreshes when it ends.
	 * Disabled with a reason when AI is switched off for the engagement or no checked model is set up.
	 */
	interface Props {
		action: string;
		label: string;
		/** Ids the action works on; the engagement is added from the page. */
		context?: Record<string, string | undefined>;
		/** One line under the button: what it will do. */
		hint?: string;
		/** Check the inputs before starting; return a message to stop. */
		validate?: () => string | null;
		/** When the same action has several buttons on a screen (Reword with AI on each finding, #151). */
		testid?: string;
		/** What the instructions box suggests (#237); every AI button offers one. */
		placeholder?: string;
	}
	let { action, label, context = {}, hint, validate, testid, placeholder }: Props = $props();
	// Ids for the help lines, unique even with several buttons for the same action on a screen.
	const uid = $props.id();

	type Step = { at: string; kind: string; text: string; ok?: boolean };
	type Job = {
		id: string;
		status: 'running' | 'succeeded' | 'failed' | 'cancelled';
		steps: Step[];
		summary: string | null;
		error: string | null;
		model: string;
	};
	type Ai = {
		allowed: boolean;
		available: boolean;
		running: { id: string; action: string; context: Record<string, string> }[];
	};

	const ai = $derived(page.data.ai as Ai | undefined);
	const engagementId = $derived((page.data.engagement as { id: string } | undefined)?.id);
	// The auditor's own instructions for one run (#237): optional, behind the chevron beside the button.
	let instructing = $state(false);
	let instructions = $state('');
	const said = $derived(instructing ? instructions.trim() : '');
	const fullContext = $derived({
		...(engagementId ? { engagement_id: engagementId } : {}),
		...Object.fromEntries(Object.entries(context).filter(([, v]) => v)),
		...(said ? { instructions: said } : {})
	});
	const blocked = $derived(
		!ai || !ai.allowed
			? 'AI is switched off for this engagement. Switch it on in the engagement details on Home.'
			: !ai.available
				? 'In-app AI is not set up yet. An admin sets the gateway and models in Settings, AI.'
				: null
	);

	let job = $state<Job | null>(null);
	let message = $state<string | null>(null);
	let starting = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	const running = $derived(job?.status === 'running');

	function sameContext(a: Record<string, string>) {
		return Object.entries(context).every(([k, v]) => !v || a[k] === v);
	}

	async function poll(id: string) {
		if (stopped) return;
		try {
			const res = await fetch(`/api/ai/jobs/${id}`);
			if (res.ok) {
				const body = (await res.json()) as { job: Job };
				const was = job?.status;
				job = body.job;
				if (job.status !== 'running') {
					if (was === 'running' || was === undefined) await invalidateAll();
					return;
				}
			}
		} catch {
			// a missed poll is retried
		}
		timer = setTimeout(() => poll(id), 1000);
	}

	// Follow a job of this action that is already running here, including one a form just started
	// (Save and redraft with AI, #206), so the button shows its progress instead of offering a second run.
	$effect(() => {
		const existing = ai?.running.find((r) => r.action === action && sameContext(r.context));
		if (existing && job?.id !== existing.id && job?.status !== 'running') {
			job = { id: existing.id, status: 'running', steps: [], summary: null, error: null, model: '' };
			clearTimeout(timer);
			poll(existing.id);
		}
	});
	onDestroy(() => {
		stopped = true;
		clearTimeout(timer);
	});

	async function start() {
		message = validate?.() ?? null;
		if (message) return;
		starting = true;
		try {
			const res = await fetch('/api/ai/jobs', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action, context: fullContext })
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) {
				message = body.message ?? `Could not start (${res.status}).`;
				return;
			}
			job = body.job as Job;
			poll(job.id);
			// Asked once: the next run starts without them unless written again.
			instructions = '';
			instructing = false;
		} finally {
			starting = false;
		}
	}

	async function cancel() {
		if (!job) return;
		const res = await fetch(`/api/ai/jobs/${job.id}/cancel`, { method: 'POST' });
		if (!res.ok)
			message = ((await res.json().catch(() => ({}))) as { message?: string }).message ?? 'Could not cancel.';
	}

	const recent = $derived(job ? job.steps.slice(-5) : []);
	const STATUS: Record<Job['status'], string> = {
		running: 'Running',
		succeeded: 'Done',
		failed: 'Failed',
		cancelled: 'Cancelled'
	};
</script>

<div class="au-aiaction" data-testid={testid ?? `ai-${action}`} data-status={job?.status ?? 'idle'}>
	<div class="au-row">
		<span class="au-aiaction__split">
			<button
				class="au-btn au-btn--ai"
				type="button"
				disabled={!!blocked || running || starting}
				aria-describedby={blocked ? `${uid}-why` : hint ? `${uid}-hint` : undefined}
				onclick={start}
			>
				<Icon name="spark" />{running ? `${label}…` : said ? `${label}, with instructions` : label}
			</button>
			<button
				class="au-btn au-btn--ai au-aiaction__more"
				type="button"
				disabled={!!blocked || running || starting}
				aria-expanded={instructing}
				aria-controls="{uid}-instr"
				aria-label={instructing ? 'Hide instructions' : 'Add instructions'}
				title={instructing ? 'Hide instructions' : 'Add instructions'}
				onclick={() => {
					instructing = !instructing;
					if (instructing) setTimeout(() => document.getElementById(`${uid}-instr-text`)?.focus());
				}}
				><span class="au-aiaction__chevron" class:au-aiaction__chevron--open={instructing}
					><Icon name="chevron" /></span
				></button
			>
		</span>
		{#if running}
			<button class="au-btn au-btn--ghost au-btn--small" type="button" onclick={cancel}>Cancel</button>
		{/if}
	</div>
	{#if instructing && !blocked}
		<div class="au-field au-aiaction__instr" id="{uid}-instr">
			<label for="{uid}-instr-text">Instructions for this run (optional)</label>
			<textarea
				id="{uid}-instr-text"
				rows="3"
				maxlength="2000"
				bind:value={instructions}
				placeholder={placeholder ??
					'For example: keep it to one sentence; mention SYS-12; write it in Latvian.'}
				aria-describedby="{uid}-instr-hint"></textarea>
			<span class="au-muted" id="{uid}-instr-hint"
				>Only for this run. AI follows them within the audit rules: what it writes still waits for your
				review.</span
			>
		</div>
	{/if}
	{#if blocked}
		<p class="au-muted" id="{uid}-why">
			{blocked}{#if ai?.allowed && !ai.available}<a class="au-aiaction__setup" href="/settings/ai"
					>Open Settings, AI</a
				>{/if}
		</p>
	{:else if hint && !job}
		<p class="au-muted" id="{uid}-hint">{hint}</p>
	{/if}
	{#if message}<div class="au-alert au-alert--danger" role="alert">{message}</div>{/if}
	{#if job}
		<div class="au-aiaction__progress" aria-live="polite">
			<p>
				<strong>{STATUS[job.status]}</strong>{job.model ? ` · ${job.model}` : ''}
				{#if job.status === 'succeeded'}
					· What it proposed waits for your review.{/if}
			</p>
			{#if job.status === 'running' && recent.length}
				<ol class="au-aiaction__steps">
					{#each recent as s, i (i)}
						<li class:au-aiaction__fail={s.ok === false}>{s.text}</li>
					{/each}
				</ol>
			{/if}
			{#if job.error}<p class="au-field__error" role="alert">{job.error}</p>{/if}
			{#if job.summary && job.status !== 'running'}<div class="au-aiaction__summary">
					<AiSummary text={job.summary} />
				</div>{/if}
		</div>
	{/if}
</div>
