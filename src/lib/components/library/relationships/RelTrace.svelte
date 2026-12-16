<script lang="ts">
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { fade } from 'svelte/transition';
	import {
		animate,
		CARD,
		GROUP_COLOUR,
		isGap,
		LINK_COLOUR,
		nodeLabel,
		prefersReducedMotion,
		search,
		trace,
		traceLayout,
		type Graph,
		type Point,
		type Show
	} from '#lib/relationships.ts';

	let {
		graph,
		show,
		gaps,
		centre = $bindable(),
		history = $bindable()
	}: { graph: Graph; show: Show; gaps: boolean; centre: string; history: string[] } = $props();

	let depth = $state(2);
	let subs = $state(true);
	const sets = new SvelteSet(untrack(() => graph.groups.map((g) => g.key)));
	// Sets that appear later (internal requirements after choosing an engagement) start switched on.
	const known: Record<string, true> = {};
	$effect(() => {
		for (const g of graph.groups)
			if (!known[g.key]) {
				known[g.key] = true;
				untrack(() => sets.add(g.key));
			}
	});
	let query = $state('');
	let open = $state(false);
	let viewHeight = $state(800);
	let scroller = $state<HTMLDivElement>();
	const reduced = prefersReducedMotion();

	const node = $derived(graph.nodes.get(centre));
	const t = $derived(trace(graph, centre, { depth, subs, sets, show }));
	const layout = $derived(traceLayout(graph, t, viewHeight));
	const hits = $derived(open ? search(graph, query) : []);
	const counts = $derived.by(() => {
		const c: Record<string, number> = {};
		for (const n of t.nodes.values()) if (n.node.id !== centre) c[n.node.group] = (c[n.node.group] ?? 0) + 1;
		return c;
	});

	let cur = $state.raw<Record<string, Point>>({});
	$effect(() => {
		const target = layout.pos;
		const c = centre;
		const before = untrack(() => cur);
		// New cards come out of the card that was clicked; the rest move from where they are.
		const anchor = before[c];
		const from: Record<string, Point> = {};
		for (const id in target) from[id] = before[id] ?? anchor ?? target[id]!;
		return animate(from, target, reduced ? 0 : 520, (p, done) => {
			cur = p;
			if (done && scroller && target[c])
				scroller.scrollTo({
					left: Math.max(0, target[c].x + CARD.w / 2 - scroller.clientWidth / 2),
					behavior: reduced ? 'auto' : 'smooth'
				});
		});
	});

	const edgePath = (a: Point, b: Point) => {
		const x1 = a.x + CARD.w;
		const y1 = a.y + CARD.h / 2;
		const x2 = b.x;
		const y2 = b.y + CARD.h / 2;
		const m = (x1 + x2) / 2;
		return `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`;
	};

	function go(id: string) {
		if (id === centre || !graph.nodes.has(id)) return;
		history = [...history, centre].slice(-30);
		centre = id;
	}
	function back(i = history.length - 1) {
		const id = history[i];
		if (!id) return;
		history = history.slice(0, i);
		centre = id;
	}
	function pick(id: string) {
		open = false;
		query = '';
		go(id);
	}
	function toggleSet(key: string) {
		if (sets.has(key)) sets.delete(key);
		else sets.add(key);
	}
	const columnLabel = (layer: number) =>
		layer === 0
			? 'Selected'
			: layer === -1
				? 'Maps to it'
				: layer === 1
					? 'It maps to'
					: layer < 0
						? `${-layer} steps back`
						: `${layer} steps on`;
</script>

<svelte:window bind:innerHeight={viewHeight} />

<div class="au-rel-trace">
	<div class="au-row au-wrap au-rel-tools">
		<div class="au-rel-search">
			<input
				class="au-input"
				type="search"
				placeholder="Find any requirement, in any source"
				aria-label="Find a requirement to trace"
				autocomplete="off"
				bind:value={query}
				oninput={() => (open = true)}
				onkeydown={(e) => {
					if (e.key === 'Enter' && hits[0]) pick(hits[0].id);
					if (e.key === 'Escape') open = false;
				}}
			/>
			{#if open && query.trim()}
				<div class="au-rel-results" role="listbox" aria-label="Matching requirements">
					{#each hits as h (h.id)}
						<button type="button" role="option" aria-selected="false" onclick={() => pick(h.id)}>
							<span class="au-rel-src"
								>{h.group === 'internal' ? h.source.title : graph.group.get(h.group)!.short}</span
							>
							<span class="au-ref">{h.ref}</span>
							{h.title}
							<span class="au-rel-src">{h.ins.length + h.outs.length} links</span>
						</button>
					{:else}
						<p class="au-muted">No requirement matches.</p>
					{/each}
				</div>
			{/if}
		</div>
		<label class="au-row"
			><span class="au-muted">Depth</span>
			<select class="au-input" bind:value={depth} aria-label="Steps to follow">
				<option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
			</select></label
		>
		<button class="au-chip" type="button" aria-pressed={subs} onclick={() => (subs = !subs)}
			>Include sub-requirements</button
		>
		<button class="au-btn" type="button" disabled={!history.length} onclick={() => back()}>Back</button>
	</div>
	<div class="au-chips au-rel-sets" role="group" aria-label="Sources to include">
		{#each graph.groups as g (g.key)}
			<button class="au-chip" type="button" aria-pressed={sets.has(g.key)} onclick={() => toggleSet(g.key)}
				><i style:background={GROUP_COLOUR[g.type]}></i>{g.short}{counts[g.key]
					? ` · ${counts[g.key]}`
					: ''}</button
			>
		{/each}
	</div>
	{#if history.length}
		<nav class="au-rel-trail" aria-label="Trace path">
			{#each history as id, i (i)}
				{@const n = graph.nodes.get(id)}
				{#if n}<button type="button" onclick={() => back(i)}>{nodeLabel(graph, n)}</button><span
						aria-hidden="true">›</span
					>{/if}
			{/each}
			{#if node}<b>{nodeLabel(graph, node)}</b>{/if}
		</nav>
	{/if}

	<div class="au-rel-scroll" bind:this={scroller}>
		<div
			class="au-rel-board"
			style:width="{layout.width}px"
			style:height="{layout.height}px"
			data-testid="trace"
		>
			<svg width={layout.width} height={layout.height} aria-hidden="true">
				{#each t.edges as e (e.from + e.to + e.link.id)}
					{@const a = cur[e.from]}
					{@const b = cur[e.to]}
					{#if a && b}
						<path
							d={edgePath(a, b)}
							stroke={LINK_COLOUR[e.link.type]}
							stroke-dasharray={e.link.status === 'proposed' ? '5 4' : undefined}
						/>
					{/if}
				{/each}
			</svg>
			{#each layout.columns as c (c.layer)}
				<div class="au-rel-colhead" style:left="{c.x}px" style:width="{CARD.w}px">{columnLabel(c.layer)}</div>
			{/each}
			{#each layout.heads as h (h.key)}
				<div class="au-rel-group" style:left="{h.x}px" style:top="{h.y + 6}px" style:width="{CARD.w}px">
					{h.label}
				</div>
			{/each}
			{#each layout.more as m (m.x)}
				<div class="au-rel-more au-muted" style:left="{m.x}px" style:top="{m.y}px" style:width="{CARD.w}px">
					and {m.count} more; turn off sub-requirements or pick a narrower requirement
				</div>
			{/each}
			{#each [...t.nodes.values()] as n (n.node.id)}
				{@const p = cur[n.node.id] ?? layout.pos[n.node.id]}
				{#if p && layout.pos[n.node.id]}
					{@const gap = gaps && isGap(graph, n.node, show)}
					<button
						type="button"
						class="au-rel-node"
						class:au-rel-node--centre={n.node.id === centre}
						style:transform="translate({p.x}px, {p.y}px)"
						style:width="{CARD.w}px"
						style:height="{CARD.h}px"
						data-testid="trace-{n.node.ref}"
						title="{n.node.ref} {n.node.title}"
						onclick={() => go(n.node.id)}
						transition:fade={{ duration: reduced ? 0 : 250 }}
					>
						<span class="au-rel-node__meta">
							<i class:au-rel-gap={gap} style:background={gap ? undefined : GROUP_COLOUR[n.node.source.type]}
							></i>
							<span class="au-ref">{n.node.ref}</span>
							{#if n.node.group !== 'internal'}<span class="au-rel-src"
									>{graph.group.get(n.node.group)!.short}</span
								>{/if}
							<span class="au-rel-src au-rel-deg">{n.node.ins.length + n.node.outs.length}</span>
						</span>
						<span class="au-rel-node__title">{n.node.title}</span>
						{#if n.via}<span class="au-rel-via">via {n.via.ref}</span>{/if}
					</button>
				{/if}
			{/each}
		</div>
	</div>
</div>
