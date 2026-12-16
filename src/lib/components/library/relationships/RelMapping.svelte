<script lang="ts">
	import { untrack } from 'svelte';
	import {
		animate,
		GROUP_COLOUR,
		LINK_COLOUR,
		mappingRows,
		mappingTargets,
		prefersReducedMotion,
		ROW,
		type Graph,
		type Pair,
		type Show
	} from '#lib/relationships.ts';

	let {
		graph,
		show,
		pair,
		gaps,
		linkedOnly,
		selected = $bindable()
	}: {
		graph: Graph;
		show: Show;
		pair: Pair;
		gaps: boolean;
		linkedOnly: boolean;
		selected: string | null;
	} = $props();

	const reduced = prefersReducedMotion();
	let width = $state(0);
	const W = $derived(Math.max(360, width || 960));
	const colW = $derived(W < 640 ? W * 0.42 : Math.min(380, W * 0.36));
	const lx = 0;
	const rx = $derived(W - colW);
	const x1 = $derived(lx + colW - 8);
	const x2 = $derived(rx + 8);
	const chars = $derived(Math.max(8, Math.floor((colW - 80) / 7.2)));

	const cols = $derived(mappingRows(graph, pair, show, linkedOnly));
	const sel = $derived(
		selected && [...cols.from, ...cols.to].some((r) => r.key === selected) ? selected : null
	);
	const target = $derived(
		mappingTargets(
			graph,
			cols,
			sel,
			untrack(() => cur)
		)
	);
	let cur = $state.raw<Record<string, number>>({});
	let height = $state(400);
	let previous: string | null = null;

	$effect(() => {
		const t = target;
		const before = untrack(() => cur);
		const from: Record<string, number> = {};
		for (const k in t.y) from[k] = before[k] ?? t.y[k]!;
		const h0 = untrack(() => height);
		if (t.height > h0) height = t.height;
		const was = previous;
		previous = sel;
		const same = Object.keys(before).length > 0;
		return animate(from, t.y, same && !reduced ? 480 : 0, (p, done) => {
			cur = p;
			if (!done) return;
			height = t.height;
			// After folding or unfolding, keep the requirement in view.
			const id = sel ?? was;
			const el = id ? document.querySelector(`[data-row="${CSS.escape(id)}"]`) : null;
			if (el) {
				const b = el.getBoundingClientRect();
				if (b.top < 80 || b.bottom > innerHeight - 20)
					el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
			}
		});
	});

	const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
	const curve = (a: number, b: number) => {
		const m = (x1 + x2) / 2;
		const ya = a + ROW.h / 2;
		const yb = b + ROW.h / 2;
		return `M${x1},${ya} C${m},${ya} ${m},${yb} ${x2},${yb}`;
	};
	const toggle = (id: string) => (selected = selected === id ? null : id);
	// In a mapping, a gap is a requirement with no link to or from the other set.
	const mapped = $derived(
		Object.fromEntries(cols.links.flatMap((l) => [l.from.id, l.to.id]).map((id) => [id, true]))
	);
	const gapsIn = (rows: typeof cols.from) =>
		rows.filter((r) => r.node && !r.node.heading && !mapped[r.node.id]).length;
	const gapsFrom = $derived(gapsIn(cols.from));
	const gapsTo = $derived(gapsIn(cols.to));
	const from = $derived(graph.group.get(pair.from)!);
	const to = $derived(graph.group.get(pair.to)!);
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && selected && (selected = null)} />

<div class="au-rel-mapping" bind:clientWidth={width}>
	<div class="au-rel-mapping__heads">
		<div>
			<strong>{from.key === 'internal' ? from.name : from.short}</strong>
			<span class="au-muted">{gapsFrom} map to nothing</span>
		</div>
		<div>
			<strong>{to.short}</strong>
			<span class="au-muted" data-testid="mapping-gaps">{gapsTo} have nothing mapped</span>
		</div>
	</div>
	{#if sel}
		{@const n = graph.nodes.get(sel)}
		<div class="au-rel-focus" role="status" data-testid="mapping-focus">
			<span>{n?.ref}: {target.linked} linked {target.linked === 1 ? 'requirement' : 'requirements'}</span>
			<button class="au-btn au-btn--primary au-btn--small" type="button" onclick={() => (selected = null)}
				>Show all</button
			>
		</div>
	{/if}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<svg
		width={W}
		{height}
		data-testid="mapping-graph"
		onclick={(e) => e.target === e.currentTarget && (selected = null)}
		aria-label="Mapping of {from.short} to {to.short}"
	>
		<g>
			{#each cols.links as l (l.id)}
				{@const on = !sel || l.from.id === sel || l.to.id === sel}
				{#if cur[l.from.id] !== undefined && cur[l.to.id] !== undefined}
					<path
						class="au-rel-link"
						class:au-rel-link--hi={!!sel && on}
						style:opacity={on ? undefined : 0}
						d={curve(cur[l.from.id]!, cur[l.to.id]!)}
						stroke={LINK_COLOUR[l.type]}
						stroke-dasharray={l.status === 'proposed' ? '4 3' : undefined}
					/>
				{/if}
			{/each}
		</g>
		{#each [...cols.from, ...cols.to] as r (r.side + r.key)}
			{@const shown = target.shown.has(r.key)}
			{@const x = r.side === 'from' ? lx : rx}
			<g
				transform="translate(0,{cur[r.key] ?? target.y[r.key]})"
				class="au-rel-row"
				data-testid={r.node ? `row-${r.node.ref}` : undefined}
				class:au-rel-row--sel={r.key === sel}
				style:opacity={shown ? undefined : 0}
				style:pointer-events={shown ? undefined : 'none'}
			>
				{#if r.doc}
					<text class="au-rel-doc" x={x + 4} y="18">{cut(r.doc.title, chars + 8)}</text>
				{:else if r.node}
					{@const n = r.node}
					{@const gap = gaps && !n.heading && !mapped[n.id]}
					{@const indent = Math.min(r.depth, 3) * 12}
					{@const tx = r.side === 'from' ? x + indent + 6 : x + 22 + indent}
					<g
						role="button"
						tabindex={shown ? 0 : -1}
						data-row={n.id}
						aria-label="{n.ref} {n.title}"
						aria-pressed={r.key === sel}
						onclick={() => toggle(n.id)}
						onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle(n.id))}
					>
						<rect class="au-rel-hit" {x} y="1" width={colW} height={ROW.h - 2} rx="6" />
						{#if !n.heading || n.ins.length || n.outs.length}
							<circle
								cx={r.side === 'from' ? x1 : x2}
								cy={ROW.h / 2}
								r={gap ? 5 : 4.5}
								class:au-rel-gap={gap}
								fill={gap ? undefined : GROUP_COLOUR[n.source.type]}
							/>
						{/if}
						<text class="au-rel-ref" x={tx} y="18">{cut(n.ref, 12)}</text>
						<text
							class="au-rel-title"
							class:au-rel-title--head={n.heading}
							x={tx + Math.min(84, Math.max(44, n.ref.length * 7.6 + 10))}
							y="18">{cut(n.title, Math.max(4, chars - Math.min(11, n.ref.length)))}</text
						>
					</g>
				{/if}
			</g>
		{/each}
	</svg>
</div>
