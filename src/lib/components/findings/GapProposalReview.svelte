<script lang="ts">
	import { enhance } from '$app/forms';
	import type { ProposalGap } from './requirement-fixes';

	/**
	 * What AI proposed to complete a finding (#248): the statement without its advice and the
	 * recommendation (#236), a missing statement, or the limitations of a Not verified finding (#194),
	 * beside what the report says now. Accept, edit before saving, or reject. On Conclusions and on the
	 * requirement page.
	 */
	interface Props {
		gap: ProposalGap;
		findingId: string;
		findingCode: string | null;
		/** How the requirement is named: 5.3, or 5.3 @ scope. */
		name: string;
		statement: string | null;
		recommendation: string | null;
		proposedStatement: string | null;
		proposedRecommendation: string | null;
		limitationIds: string[];
		proposedLimitationIds: string[];
		limitations: { id: string; refCode: string; text: string; proposed?: boolean }[];
		/** Open the fields to change it before saving. */
		onedit: () => void;
		ondone?: () => void;
		testid?: string;
	}
	let {
		gap,
		findingId,
		findingCode,
		name,
		statement,
		recommendation,
		proposedStatement,
		proposedRecommendation,
		limitationIds,
		proposedLimitationIds,
		limitations,
		onedit,
		ondone,
		testid
	}: Props = $props();

	const named = (ids: string[]) =>
		ids
			.map((id) => limitations.find((l) => l.id === id))
			.filter((l) => !!l)
			.map((l) => `${l.refCode} ${l.text}${l.proposed ? ' (new, proposed by AI)' : ''}`)
			.join('\n') || '—';
	const lines = $derived<[string, string, string][]>(
		gap === 'advice'
			? [
					['Statement', statement ?? '—', proposedStatement ?? '—'],
					['Recommendation', recommendation ?? '—', proposedRecommendation ?? '—']
				]
			: gap === 'statement'
				? [['Statement', statement ?? '—', proposedStatement ?? '—']]
				: [['Limitations', named(limitationIds), named(proposedLimitationIds)]]
	);
	const WHAT: Record<ProposalGap, string> = {
		advice: 'moved the advice out of the statement',
		statement: 'drafted the statement',
		limitations: 'named the limitation'
	};
	const done =
		() =>
		async ({
			result,
			update
		}: {
			result: { type: string };
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			if (result.type === 'success') ondone?.();
		};
</script>

<div class="au-redraft" data-testid={testid ?? 'gap-review'}>
	<strong>AI {WHAT[gap]} of {findingCode ?? name}</strong>
	<div class="au-redraft__table" role="table" aria-label="In the report now and proposed by AI">
		<span class="au-redraft__head" role="columnheader"></span>
		<span class="au-redraft__head" role="columnheader">In the report now</span>
		<span class="au-redraft__head" role="columnheader">Proposed by AI</span>
		{#each lines as [what, before, after] (what)}
			<span class="au-redraft__what" role="rowheader">{what}</span>
			<span class="au-redraft__now" role="cell">{before}</span>
			<span class="au-redraft__new" role="cell">{after}</span>
		{/each}
	</div>
	<p class="au-muted">
		The grade and the approval stay as they are{gap === 'advice' || gap === 'statement'
			? '; the history records the change'
			: ''}.
	</p>
	<div class="au-row au-wrap">
		<form method="POST" action="?/reviewGap" use:enhance={done}>
			<input type="hidden" name="id" value={findingId} />
			<input type="hidden" name="gap" value={gap} />
			<button class="au-btn au-btn--small au-btn--primary" type="submit" name="verdict" value="accept"
				>Accept the proposal</button
			>
		</form>
		<button class="au-btn au-btn--small" type="button" onclick={onedit}>Edit, then save</button>
		<form method="POST" action="?/reviewGap" use:enhance={done}>
			<input type="hidden" name="id" value={findingId} />
			<input type="hidden" name="gap" value={gap} />
			<button class="au-btn au-btn--small au-btn--ghost" type="submit" name="verdict" value="reject"
				>Reject</button
			>
		</form>
	</div>
</div>
