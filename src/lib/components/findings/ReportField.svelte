<script lang="ts">
	import { enhance } from '$app/forms';
	import AiAction from '../ai/AiAction.svelte';
	import { FIELD_INFO, type WrittenField } from '#lib/reports/parts.ts';

	/**
	 * One field the auditor writes in the report (#249), where it prints: the text as it stands, Edit, a
	 * template where there is one, Draft or Rework with AI with instructions, and AI's proposal beside the
	 * current text with Accept, Edit, then save, Reject. AI never replaces the auditor's words.
	 */
	interface Props {
		field: WrittenField;
		value: string | null;
		proposed: string | null;
		template: string | null;
		/** The engagement's version, so a stale save is refused. */
		version: number;
	}
	let { field, value, proposed, template, version }: Props = $props();
	const info = $derived(FIELD_INFO[field]);
	let editing = $state(false);
	let text = $state('');
	/** Editing AI's proposal: saving it settles the proposal too. */
	let fromProposal = $state(false);
	const fid = $derived(`rt-${field}`);
	function edit(start: string | null, proposal = false) {
		text = start ?? value ?? '';
		fromProposal = proposal;
		editing = true;
		setTimeout(() => document.getElementById(`${fid}-text`)?.focus());
	}
	const after =
		() =>
		async ({
			result,
			update
		}: {
			result: { type: string };
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			if (result.type === 'success') editing = false;
		};
	// The verdict and the conclusion are drafted from the findings; the rest from the engagement (#230).
	const action = $derived(
		field === 'verdict' || field === 'conclusion' ? 'write_report' : 'write_report_basis'
	);
</script>

<div class="au-rt-field" data-testid="rt-field-{field}">
	<div class="au-row au-between au-wrap">
		<span class="au-rt-field__name">{info.label}</span>
		{#if proposed}<span class="au-badge au-badge--ai">Proposal to review</span>{/if}
	</div>
	{#if editing}
		<form method="POST" action="?/setField" class="au-stack" use:enhance={after}>
			<input type="hidden" name="field" value={field} />
			<input type="hidden" name="base_version" value={version} />
			{#if fromProposal}<input type="hidden" name="from_proposal" value="1" />{/if}
			<div class="au-field">
				<label for="{fid}-text">{info.label}</label>
				<textarea
					id="{fid}-text"
					name="value"
					rows={info.rows}
					bind:value={text}
					aria-describedby="{fid}-hint"></textarea>
				<span class="au-muted" id="{fid}-hint">{info.hint}</span>
			</div>
			<div class="au-row au-wrap">
				<button class="au-btn au-btn--small au-btn--primary" type="submit"
					>Save {info.label.toLowerCase()}</button
				>
				<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (editing = false)}
					>Cancel</button
				>
				{#if template}<button
						class="au-btn au-btn--small au-btn--ghost"
						type="button"
						onclick={() => (text = template)}
						>{text.trim() ? 'Replace with the template' : 'Use the template'}</button
					>{/if}
			</div>
		</form>
	{:else}
		<p class="au-rt-field__value" class:au-muted={!value}>{value || 'Not written yet.'}</p>
		<div class="au-row au-wrap">
			<button class="au-btn au-btn--small" type="button" onclick={() => edit(null)}
				>{value ? `Edit ${info.label.toLowerCase()}` : `Write ${info.label.toLowerCase()}`}</button
			>
			{#if template && !value}<button
					class="au-btn au-btn--small au-btn--ghost"
					type="button"
					onclick={() => edit(template)}>Use a template</button
				>{/if}
		</div>
		<AiAction
			{action}
			label={value ? 'Rework with AI' : 'Draft with AI'}
			testid="ai-rt-{field}"
			context={{ fields: field }}
			hint={value
				? `AI improves the ${info.label.toLowerCase()} from the engagement; you review its proposal here.`
				: `AI drafts the ${info.label.toLowerCase()} from the engagement; you review its proposal here.`}
		/>
	{/if}
	{#if proposed && !editing}
		<div class="au-redraft" data-testid="rt-proposal-{field}">
			<div class="au-redraft__table" role="table" aria-label="In the report now and proposed by AI">
				<span class="au-redraft__head" role="columnheader"></span>
				<span class="au-redraft__head" role="columnheader">In the report now</span>
				<span class="au-redraft__head" role="columnheader">Proposed by AI</span>
				<span class="au-redraft__what" role="rowheader">{info.label}</span>
				<span class="au-redraft__now" role="cell">{value || '—'}</span>
				<span class="au-redraft__new" role="cell">{proposed}</span>
			</div>
			<div class="au-row au-wrap">
				<form method="POST" action="?/reportProposal" use:enhance={after}>
					<input type="hidden" name="which" value={field} />
					<button class="au-btn au-btn--small au-btn--primary" type="submit" name="verdict" value="accept"
						>Accept the proposal</button
					>
				</form>
				<button class="au-btn au-btn--small" type="button" onclick={() => edit(proposed, true)}
					>Edit, then save</button
				>
				<form method="POST" action="?/reportProposal" use:enhance={after}>
					<input type="hidden" name="which" value={field} />
					<button class="au-btn au-btn--small au-btn--ghost" type="submit" name="verdict" value="reject"
						>Reject</button
					>
				</form>
			</div>
		</div>
	{/if}
</div>
