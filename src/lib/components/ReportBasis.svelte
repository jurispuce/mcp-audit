<script lang="ts">
	import { enhance } from '$app/forms';
	import AiAction from './ai/AiAction.svelte';

	/**
	 * What the findings report states about the audit itself (#162): objective, exclusions, independence,
	 * method and sampling, distribution and classification, verdict and conclusion. Shown on Home, edited in
	 * place, versioned with the engagement. AI drafts any of them as a proposal to accept, and each of the
	 * first six has a template filled from the engagement (#230).
	 */
	interface Props {
		/** The engagement's ReportBasis. */
		basis: object;
		version: number;
		defaultIndependence: string;
		/** Templates filled from the engagement (#230), by field. */
		templates: object;
	}
	let { basis: given, version, defaultIndependence, templates: givenTemplates }: Props = $props();
	const templates = $derived(givenTemplates as Record<string, string>);
	const basis = $derived(given as Record<string, string | null>);
	const FIELDS: { key: string; label: string; hint: string; rows: number }[] = [
		{
			key: 'objective',
			label: 'Objective',
			hint: 'Why the audit is done, and which decision it supports.',
			rows: 3
		},
		{
			key: 'exclusions',
			label: 'Exclusions',
			hint: 'Sites, services, processes or suppliers left out, and why.',
			rows: 3
		},
		{
			key: 'independence',
			label: 'Independence',
			hint: 'That nobody audited their own work, and the team’s competence.',
			rows: 3
		},
		{
			key: 'method',
			label: 'Method and sampling',
			hint: 'Document review, interviews, observation, tests; what was sampled and how.',
			rows: 4
		},
		{ key: 'distribution', label: 'Distribution', hint: 'Who may receive the report.', rows: 3 },
		{ key: 'classification', label: 'Classification', hint: 'For example Confidential.', rows: 2 },
		{
			key: 'verdict',
			label: 'Verdict',
			hint: 'Page one: the overall verdict in one sentence, for management.',
			rows: 3
		},
		{
			key: 'conclusion',
			label: 'Conclusion and next steps',
			hint: 'The conformity opinion, and what happens next (the auditee’s action plan, follow-up).',
			rows: 5
		}
	];
	/** Drafted by Draft the report basis; the verdict and conclusion by their own run on Conclusions. */
	const BASIS_DRAFTS = [
		'objective',
		'exclusions',
		'independence',
		'method',
		'distribution',
		'classification'
	];
	const proposedKey = (k: string) => `proposed${k[0]!.toUpperCase()}${k.slice(1)}`;
	const drafted = $derived(FIELDS.filter((x) => basis[proposedKey(x.key)]));
	const unwritten = $derived(BASIS_DRAFTS.filter((k) => !basis[k]));
	let editing = $state(false);
	let values = $state<Record<string, string>>({});
	function startEditing() {
		values = Object.fromEntries(
			FIELDS.map((x) => [x.key, basis[x.key] ?? (x.key === 'independence' ? defaultIndependence : '')])
		);
		editing = true;
	}
	let msg = $state<{ ok: boolean; text: string } | null>(null);
	const filled = $derived(FIELDS.filter((x) => basis[x.key]).length);
</script>

<section class="au-section au-rb" aria-labelledby="report-basis-title" data-testid="report-basis">
	<div class="au-row au-between au-wrap">
		<h2 class="au-section__title" id="report-basis-title">For the report</h2>
		{#if !editing}<button class="au-btn au-btn--small" type="button" onclick={startEditing}
				>Edit report basis</button
			>{/if}
	</div>
	<p class="au-muted">
		What the findings report states about the audit itself, so a reader can rely on its conclusions.
		{filled} of {FIELDS.length} written.
	</p>
	{#if !editing}
		<AiAction
			action="write_report_basis"
			label={unwritten.length ? 'Draft the report basis with AI' : 'Draft the report basis again with AI'}
			testid="ai-report-basis"
			context={unwritten.length ? { fields: unwritten.join(',') } : {}}
			hint={unwritten.length
				? `Drafts ${unwritten.length === BASIS_DRAFTS.length ? 'every field' : unwritten.map((k) => FIELDS.find((x) => x.key === k)!.label.toLowerCase()).join(', ')} from the engagement, its events and the auditee's documents, for you to accept below.`
				: 'Drafts all six again, beside what is written, for you to accept or reject.'}
		/>
	{/if}
	{#if msg}<p class={msg.ok ? 'au-muted' : 'au-field__error'} role={msg.ok ? 'status' : 'alert'}>
			{msg.text}
		</p>{/if}
	{#each drafted as x (x.key)}
		<div class="au-item au-item--proposed" data-testid="report-proposal-{x.key}">
			<span class="au-badge au-badge--ai">Drafted by AI</span>
			<p><strong>{x.label}:</strong> {basis[proposedKey(x.key)]}</p>
			{#if basis[x.key]}<p class="au-muted"><strong>Now:</strong> {basis[x.key]}</p>{/if}
			<form
				method="POST"
				action="?/reportProposal"
				class="au-row au-wrap"
				use:enhance={() =>
					async ({ update }) =>
						update({ reset: false })}
			>
				<input type="hidden" name="which" value={x.key} />
				<button class="au-btn au-btn--small au-btn--primary" type="submit" name="verdict" value="accept"
					>Accept the {x.label.toLowerCase()}</button
				>
				<button class="au-btn au-btn--small au-btn--ghost" type="submit" name="verdict" value="reject"
					>Reject</button
				>
			</form>
		</div>
	{/each}
	{#if editing}
		<form
			method="POST"
			action="?/reportBasis"
			class="au-rb__form au-item"
			use:enhance={() =>
				async ({ result, update }) => {
					await update({ reset: false });
					if (result.type === 'success') {
						editing = false;
						msg = { ok: true, text: 'Report basis saved.' };
					} else if (result.type === 'failure')
						msg = { ok: false, text: String((result.data as { message?: string })?.message ?? 'Not saved.') };
				}}
		>
			<input type="hidden" name="base_version" value={version} />
			{#each FIELDS as x (x.key)}
				<div class="au-field">
					<label for="rb-{x.key}">{x.label}</label>
					<textarea
						id="rb-{x.key}"
						name={x.key}
						rows={x.rows}
						bind:value={values[x.key]}
						aria-describedby="rb-{x.key}-hint"></textarea>
					<span class="au-muted" id="rb-{x.key}-hint">{x.hint}</span>
					{#if templates[x.key]}
						<div class="au-row au-wrap au-rb__tools">
							<button
								class="au-btn au-btn--small au-btn--ghost"
								type="button"
								onclick={() => (values[x.key] = templates[x.key]!)}
								>{values[x.key]?.trim() ? 'Replace with the template' : 'Use a template'}</button
							>
							<AiAction
								action="write_report_basis"
								label="Draft with AI"
								testid="ai-rb-{x.key}"
								context={{ fields: x.key }}
							/>
						</div>
					{/if}
				</div>
			{/each}
			<p class="au-muted">
				A template is filled from the engagement; complete what is in [brackets]. What AI drafts waits above
				this form for you to accept.
			</p>
			<div class="au-row">
				<button class="au-btn au-btn--primary" type="submit">Save report basis</button>
				<button class="au-btn au-btn--ghost" type="button" onclick={() => (editing = false)}>Cancel</button>
			</div>
		</form>
	{:else}
		<dl class="au-dl">
			{#each FIELDS as x (x.key)}
				<dt>{x.label}</dt>
				<dd>{basis[x.key] || '—'}</dd>
			{/each}
		</dl>
	{/if}
</section>
