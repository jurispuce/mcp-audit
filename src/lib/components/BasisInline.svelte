<script lang="ts">
	import { enhance } from '$app/forms';
	import AiAction from './ai/AiAction.svelte';

	/**
	 * Report basis fields written right in the checks on Conclusions (#194, #230): what AI drafted for
	 * them to accept, then each field with a template filled from the engagement and Draft with AI.
	 */
	interface Props {
		fields: { key: string; label: string; hint?: string }[];
		/** The engagement's ReportBasis, with what AI proposed. */
		basis: object;
		/** Templates filled from the engagement (#230), by field. */
		templates: object;
		testid: string;
	}
	let { fields, basis: givenBasis, templates: givenTemplates, testid }: Props = $props();
	const basis = $derived(givenBasis as Record<string, string | null | undefined>);
	const templates = $derived(givenTemplates as Record<string, string>);
	const proposedKey = (k: string) => `proposed${k[0]!.toUpperCase()}${k.slice(1)}`;
	let values = $state<Record<string, string>>({});
	const keep =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
</script>

<div class="au-stack" data-testid={testid}>
	{#each fields as x (x.key)}
		{#if basis[proposedKey(x.key)]}
			<div class="au-item au-item--proposed" data-testid="{testid}-proposal-{x.key}">
				<span class="au-badge au-badge--ai">Drafted by AI</span>
				<p><strong>{x.label}:</strong> {basis[proposedKey(x.key)]}</p>
				<form method="POST" action="?/reportProposal" class="au-row au-wrap" use:enhance={keep}>
					<input type="hidden" name="which" value={x.key} />
					<button class="au-btn au-btn--small au-btn--primary" type="submit" name="verdict" value="accept"
						>Accept the {x.label.toLowerCase()}</button
					>
					<button class="au-btn au-btn--small au-btn--ghost" type="submit" name="verdict" value="reject"
						>Reject</button
					>
				</form>
			</div>
		{/if}
	{/each}
	<form method="POST" action="?/setBasis" class="au-rb__form" use:enhance={keep}>
		{#each fields as x (x.key)}
			<div class="au-field">
				<label for="{testid}-{x.key}">{x.label}</label>
				<textarea id="{testid}-{x.key}" name={x.key} rows="3" bind:value={values[x.key]}></textarea>
				{#if x.hint}<span class="au-muted">{x.hint}</span>{/if}
				<div class="au-row au-wrap au-rb__tools">
					{#if templates[x.key]}<button
							class="au-btn au-btn--small au-btn--ghost"
							type="button"
							onclick={() => (values[x.key] = templates[x.key]!)}
							>{values[x.key]?.trim() ? 'Replace with the template' : 'Use a template'}</button
						>{/if}
					<AiAction
						action="write_report_basis"
						label="Draft with AI"
						testid="{testid}-ai-{x.key}"
						context={{ fields: x.key }}
					/>
				</div>
			</div>
		{/each}
		<div><button class="au-btn au-btn--small" type="submit">Save</button></div>
	</form>
</div>
