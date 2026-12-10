<script lang="ts">
	import { enhance } from '$app/forms';
	import AiAction from '../ai/AiAction.svelte';

	/**
	 * AI's redraft of an approved finding beside the approved one (#206), with the auditor's own value,
	 * rationale and statement (#208). Used on Conclusions and on the requirement page (#212).
	 */
	interface Side {
		value: { label: string; tone: string; code: string } | null;
		rationale: string | null;
		statement: string | null;
		evidence: string[];
		limitations: string[];
	}
	interface Props {
		findingId: string;
		/** The assessment unit, for Reword with AI on the auditor's own value (#218). */
		unitId: string;
		findingCode: string | null;
		/** How the requirement is named in the heading: 5.3, or 5.3 @ scope. */
		name: string;
		revision: { now: Side; proposed: Side };
		scale: { id: string; code: string; label: string }[];
		/** Ids unique on the screen. */
		idBase: string;
		ondone?: () => void;
	}
	let { findingId, unitId, findingCode, name, revision, scale, idBase, ondone }: Props = $props();

	const NO_STATEMENT = ['c', 'cp', 'cn', 'na'];
	const proposedCode = $derived(revision.proposed.value?.code ?? '');
	let chosen = $state<string | null>(null);
	const chosenCode = $derived(chosen ?? proposedCode);
	const chosenValue = $derived(scale.find((v) => v.code === chosenCode));
	const lines = $derived([
		['Finding', revision.now.value?.label ?? '—', revision.proposed.value?.label ?? '—'],
		['Rationale', revision.now.rationale ?? '—', revision.proposed.rationale ?? '—'],
		['Statement', revision.now.statement ?? '—', revision.proposed.statement ?? '—'],
		['Evidence', revision.now.evidence.join('\n') || '—', revision.proposed.evidence.join('\n') || '—'],
		[
			'Limitations',
			revision.now.limitations.join(', ') || '—',
			revision.proposed.limitations.join(', ') || '—'
		]
	]);
</script>

<form
	method="POST"
	action="?/acceptRedraft"
	class="au-redraft"
	use:enhance={() =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'success') ondone?.();
		}}
>
	<input type="hidden" name="id" value={findingId} />
	<strong>AI redrafted {findingCode ?? name} from the new evidence</strong>
	<div class="au-redraft__table" role="table" aria-label="Approved and proposed">
		<span class="au-redraft__head" role="columnheader"></span>
		<span class="au-redraft__head" role="columnheader">Approved now</span>
		<span class="au-redraft__head" role="columnheader">Proposed by AI</span>
		{#each lines as [what, before, after] (what)}
			<span class="au-redraft__what" role="rowheader">{what}</span>
			<span class="au-redraft__now" role="cell">{before}</span>
			<span class="au-redraft__new" role="cell">{after}</span>
		{/each}
	</div>
	<p class="au-muted">
		AI's redraft is where you start. Your conclusion decides: change the value, the rationale or the statement
		to what the evidence shows as you read it.
	</p>
	<div class="au-field">
		<label for="{idBase}-rd-v">Your conclusion</label>
		<select
			id="{idBase}-rd-v"
			name="finding_value_id"
			value={scale.find((v) => v.code === chosenCode)?.id ?? ''}
			onchange={(ev) => {
				const v = scale.find((x) => x.id === (ev.currentTarget as HTMLSelectElement).value);
				if (v) chosen = v.code;
			}}
		>
			{#each scale as v (v.id)}<option value={v.id}>{v.label}{v.code === proposedCode ? ' (AI)' : ''}</option
				>{/each}
		</select>
	</div>
	{#if chosenCode !== proposedCode && chosenValue}
		<div class="au-redraft__reword">
			<p class="au-muted">
				You chose {chosenValue.label}; AI's redraft argues for {revision.proposed.value?.label ??
					'another value'}. Rewrite it yourself below, or let AI reword the rationale and statement for {chosenValue.label}.
			</p>
			<AiAction
				action="propose_findings"
				label="Reword with AI for {chosenValue.label}"
				testid="rd-reword"
				context={{ unit_id: unitId, value_id: chosenValue.id }}
				hint="AI keeps {chosenValue.label} and rewrites the redraft for it. The approved finding stays until you approve."
			/>
		</div>
	{/if}
	{#key `${revision.proposed.value?.code}|${revision.proposed.rationale}|${revision.proposed.statement}`}
		<div class="au-field">
			<label for="{idBase}-rd-ra">Rationale</label>
			<textarea id="{idBase}-rd-ra" name="rationale" rows="6" defaultValue={revision.proposed.rationale ?? ''}
			></textarea>
		</div>
		{#if !NO_STATEMENT.includes(chosenCode)}
			<div class="au-field">
				<label for="{idBase}-rd-st">Statement for the report</label>
				<textarea
					id="{idBase}-rd-st"
					name="statement"
					rows="4"
					defaultValue={revision.proposed.statement ?? revision.now.statement ?? ''}></textarea>
			</div>
		{/if}
	{/key}
	<p class="au-muted">Approving replaces the approved finding; the history keeps the approved version.</p>
	<div class="au-row au-wrap">
		<button class="au-btn au-btn--primary" type="submit" data-testid="accept-redraft"
			>{chosenCode === proposedCode ? 'Accept and approve' : 'Approve my conclusion'}
			{findingCode ?? ''}</button
		>
		<button class="au-btn" type="submit" formaction="?/rejectRedraft" formnovalidate
			>Reject the redraft</button
		>
	</div>
</form>
