<script lang="ts">
	import { enhance } from '$app/forms';

	/**
	 * What the findings report states about the audit itself (#162): objective, exclusions, independence,
	 * method and sampling, distribution and classification. Shown on Home, edited in place, versioned with
	 * the engagement.
	 */
	interface Props {
		/** The engagement's ReportBasis. */
		basis: object;
		version: number;
		defaultIndependence: string;
	}
	let { basis: given, version, defaultIndependence }: Props = $props();
	const basis = $derived(given as Record<string, string | null>);
	const FIELDS: { key: string; label: string; hint: string; rows: number }[] = [
		{
			key: 'objective',
			label: 'Objective',
			hint: 'Why the audit is done, and which decision it supports.',
			rows: 2
		},
		{
			key: 'exclusions',
			label: 'Exclusions',
			hint: 'Sites, services, processes or suppliers left out, and why.',
			rows: 2
		},
		{
			key: 'independence',
			label: 'Independence',
			hint: 'That nobody audited their own work, and the team’s competence.',
			rows: 2
		},
		{
			key: 'method',
			label: 'Method and sampling',
			hint: 'Document review, interviews, observation, tests; what was sampled and how.',
			rows: 3
		},
		{ key: 'distribution', label: 'Distribution', hint: 'Who may receive the report.', rows: 1 },
		{ key: 'classification', label: 'Classification', hint: 'For example Confidential.', rows: 1 },
		{
			key: 'verdict',
			label: 'Verdict',
			hint: 'Page one: the overall verdict in one sentence, for management.',
			rows: 2
		},
		{
			key: 'conclusion',
			label: 'Conclusion and next steps',
			hint: 'The conformity opinion, and what happens next (the auditee’s action plan, follow-up).',
			rows: 3
		}
	];
	// What AI drafted for the lead auditor to accept (#167).
	const DRAFTED = [
		{ which: 'verdict', key: 'proposedVerdict', label: 'Verdict' },
		{ which: 'conclusion', key: 'proposedConclusion', label: 'Conclusion and next steps' }
	];
	let editing = $state(false);
	let msg = $state<{ ok: boolean; text: string } | null>(null);
	const filled = $derived(FIELDS.filter((x) => basis[x.key]).length);
</script>

<section class="au-section" aria-labelledby="report-basis-title" data-testid="report-basis">
	<div class="au-row au-between au-wrap">
		<h2 class="au-section__title" id="report-basis-title">For the report</h2>
		{#if !editing}<button class="au-btn au-btn--small" type="button" onclick={() => (editing = true)}
				>Edit report basis</button
			>{/if}
	</div>
	<p class="au-muted">
		What the findings report states about the audit itself, so a reader can rely on its conclusions.
		{filled} of {FIELDS.length} written.
	</p>
	{#if msg}<p class={msg.ok ? 'au-muted' : 'au-field__error'} role={msg.ok ? 'status' : 'alert'}>
			{msg.text}
		</p>{/if}
	{#each DRAFTED as { which, key, label } (which)}
		{#if basis[key]}
			<div class="au-item au-item--proposed" data-testid="report-proposal-{which}">
				<span class="au-badge au-badge--ai">Drafted by AI</span>
				<p><strong>{label}:</strong> {basis[key]}</p>
				<form
					method="POST"
					action="?/reportProposal"
					class="au-row au-wrap"
					use:enhance={() =>
						async ({ update }) =>
							update({ reset: false })}
				>
					<input type="hidden" name="which" value={which} />
					<button class="au-btn au-btn--small au-btn--primary" type="submit" name="verdict" value="accept"
						>Accept the {which}</button
					>
					<button class="au-btn au-btn--small au-btn--ghost" type="submit" name="verdict" value="reject"
						>Reject</button
					>
				</form>
			</div>
		{/if}
	{/each}
	{#if editing}
		<form
			method="POST"
			action="?/reportBasis"
			class="au-form au-form--stack au-item"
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
						defaultValue={basis[x.key] ?? (x.key === 'independence' ? defaultIndependence : '')}></textarea>
					<span class="au-muted">{x.hint}</span>
				</div>
			{/each}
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
