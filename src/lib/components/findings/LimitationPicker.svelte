<script lang="ts">
	import { untrack } from 'svelte';
	/**
	 * Choose the limitation a Not verified requirement names (#201): one of the engagement's, found by
	 * typing, or a new one written here. Posts `limitation` (an id, or "new") with `text` and `reason`.
	 */
	interface Limitation {
		id: string;
		refCode: string;
		text: string;
		reason: string | null;
		proposed: boolean;
		used: number;
	}
	interface Props {
		id: string;
		limitations: Limitation[];
		/** AI's pick, marked and chosen first. */
		suggested?: string[];
	}
	let { id, limitations, suggested = [] }: Props = $props();
	let query = $state('');
	// The first choice only: AI's pick, else nothing, else a new one when there is none to pick.
	let chosen = $state(untrack(() => suggested[0] ?? (limitations.length ? '' : 'new')));
	const shown = $derived.by(() => {
		const q = query.trim().toLowerCase();
		const hits = q
			? limitations.filter((l) => `${l.refCode} ${l.text} ${l.reason ?? ''}`.toLowerCase().includes(q))
			: limitations;
		// The chosen one stays in view while typing.
		const pick = limitations.find((l) => l.id === chosen);
		return pick && !hits.includes(pick) ? [pick, ...hits] : hits;
	});
</script>

<div class="au-limpick">
	{#if limitations.length}
		<div class="au-field">
			<label for="{id}-search">Find a limitation</label>
			<input
				id="{id}-search"
				type="search"
				bind:value={query}
				placeholder="Words, or L-number"
				autocomplete="off"
			/>
		</div>
	{/if}
	<fieldset class="au-limpick__list">
		<legend class="au-visually-hidden">Limitation</legend>
		{#each shown as l (l.id)}
			<label class="au-limpick__option" class:au-limpick__option--on={chosen === l.id}>
				<input type="radio" name="limitation" value={l.id} bind:group={chosen} />
				<span
					><span class="au-ref">{l.refCode}</span>
					{l.text}
					<span class="au-muted"
						>{l.used ? `· used by ${l.used}` : '· not used yet'}{l.proposed ? ' · proposed by AI' : ''}</span
					>
					{#if suggested.includes(l.id)}<span class="au-badge au-badge--ai">AI's pick</span>{/if}</span
				>
			</label>
		{:else}
			{#if limitations.length}<p class="au-muted">No limitation matches “{query}”.</p>{/if}
		{/each}
		<label class="au-limpick__option au-limpick__new" class:au-limpick__option--on={chosen === 'new'}>
			<input type="radio" name="limitation" value="new" bind:group={chosen} />
			<span>A new limitation{query.trim() ? ` “${query.trim()}…”` : ''}</span>
		</label>
	</fieldset>
	{#if chosen === 'new'}
		<div class="au-field">
			<label for="{id}-text">What could not be verified</label>
			<textarea id="{id}-text" name="text" rows="2" required defaultValue={query.trim()}></textarea>
		</div>
		<div class="au-field">
			<label for="{id}-reason">Why</label>
			<input id="{id}-reason" name="reason" />
		</div>
	{/if}
</div>
