<script lang="ts">
	/**
	 * Pick one of many by typing (#189): a search box that narrows the list as you type, each match a
	 * button. The choice goes in a hidden input named `name`, so it posts with the form.
	 */
	let {
		id,
		name,
		label,
		options,
		placeholder = 'Type to search',
		max = 8,
		onchoose,
		listWhenEmpty = true
	}: {
		id: string;
		name: string;
		label: string;
		options: { id: string; label: string }[];
		placeholder?: string;
		max?: number;
		/** Told of each choice, and of null when it is changed. */
		onchoose?: (o: { id: string; label: string } | null) => void;
		/** Show the first options before anything is typed; off where space is short. */
		listWhenEmpty?: boolean;
	} = $props();
	let query = $state('');
	let chosen = $state<{ id: string; label: string } | null>(null);
	const words = $derived(query.toLowerCase().split(/\s+/).filter(Boolean));
	const matches = $derived(
		options.filter((o) => words.every((w) => o.label.toLowerCase().includes(w))).slice(0, max)
	);
	const more = $derived(
		options.filter((o) => words.every((w) => o.label.toLowerCase().includes(w))).length - matches.length
	);
</script>

<div class="au-pick">
	<input type="hidden" {name} value={chosen?.id ?? ''} />
	{#if chosen}
		<span class="au-stack au-stack--tight"
			><span class="au-muted">{label}</span>
			<span class="au-row au-wrap">
				<strong data-testid="{id}-chosen">{chosen.label}</strong>
				<button
					class="au-btn au-btn--small au-btn--ghost"
					type="button"
					onclick={() => {
						chosen = null;
						query = '';
						onchoose?.(null);
					}}>Change</button
				>
			</span></span
		>
	{:else}
		<span class="au-field">
			<label for={id}>{label}</label>
			<input
				{id}
				type="search"
				autocomplete="off"
				{placeholder}
				bind:value={query}
				aria-controls="{id}-list"
			/>
		</span>
		{#if listWhenEmpty || words.length}<ul class="au-picker" id="{id}-list" aria-label="Matches">
				{#each matches as o (o.id)}
					<li>
						<button
							class="au-picker__opt"
							type="button"
							onclick={() => {
								chosen = o;
								onchoose?.(o);
							}}>{o.label}</button
						>
					</li>
				{:else}
					<li class="au-muted">Nothing matches “{query}”.</li>
				{/each}
				{#if more > 0}<li class="au-muted">{more} more; type more of the name.</li>{/if}
			</ul>{/if}
	{/if}
</div>
