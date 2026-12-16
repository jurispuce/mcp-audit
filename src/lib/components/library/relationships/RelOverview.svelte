<script lang="ts">
	import { coverage, GROUP_COLOUR, type Graph, type Show } from '#lib/relationships.ts';

	let { graph, show, onpair }: { graph: Graph; show: Show; onpair: (key: string) => void } = $props();

	let width = $state(0);
	const W = $derived(Math.max(320, width || 960));
	const COLS = [
		{ type: 'internal', label: 'Internal requirements' },
		{ type: 'standard', label: 'Standards' },
		{ type: 'law', label: 'Laws' }
	] as const;
	const size = (key: string) => graph.list.filter((n) => n.group === key).length;
	const layout = $derived.by(() => {
		const gap = W < 600 ? 120 : 150;
		const pos: Record<string, { x: number; y: number; r: number }> = {};
		COLS.forEach((c, i) =>
			graph.groups
				.filter((g) => g.type === c.type)
				.forEach(
					(g, j) =>
						(pos[g.key] = {
							x: W * (0.17 + i * 0.33),
							y: 110 + j * gap,
							r: 10 + Math.sqrt(size(g.key)) * 2.2
						})
				)
		);
		const height = Math.max(320, ...Object.values(pos).map((p) => p.y + p.r + 60));
		const edges = graph.pairs.map((p) => ({
			p,
			a: pos[p.from]!,
			b: pos[p.to]!,
			n: graph.links.filter((l) => l.from.group === p.from && l.to.group === p.to && show(l)).length
		}));
		const max = Math.max(1, ...edges.map((e) => e.n));
		return { pos, height, edges, max };
	});
	const curve = (a: { x: number; y: number }, b: { x: number; y: number }) =>
		a.x === b.x
			? `M${a.x},${a.y} C${a.x + 130},${a.y} ${b.x + 130},${b.y} ${b.x},${b.y}`
			: `M${a.x},${a.y} C${(a.x + b.x) / 2},${a.y} ${(a.x + b.x) / 2},${b.y} ${b.x},${b.y}`;
	const mid = (a: { x: number; y: number }, b: { x: number; y: number }) =>
		a.x === b.x ? { x: a.x + 98, y: (a.y + b.y) / 2 } : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
	const pct = (n: number, t: number) => `${t ? (100 * n) / t : 0}%`;
</script>

<div class="au-rel-overview" bind:clientWidth={width}>
	{#if !graph.groups.length}
		<div class="au-empty">
			<p>The library has no sources yet. Import a law or standard on Library, Import.</p>
		</div>
	{:else}
		<svg width={W} height={layout.height} role="img" aria-label="Sources and the links between them">
			{#each COLS as c, i (c.type)}
				<text class="au-rel-colhead" x={W * (0.17 + i * 0.33)} y="30" text-anchor="middle">{c.label}</text>
			{/each}
			{#each layout.edges as e (e.p.key)}
				{@const m = mid(e.a, e.b)}
				<g
					class="au-rel-edge"
					role="button"
					tabindex="0"
					aria-label="Open the mapping of {graph.group.get(e.p.from)?.short} to {graph.group.get(e.p.to)
						?.short}"
					onclick={() => onpair(e.p.key)}
					onkeydown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), onpair(e.p.key))}
				>
					<path
						d={curve(e.a, e.b)}
						stroke={GROUP_COLOUR[graph.group.get(e.p.from)!.type]}
						stroke-width={1.5 + (10 * e.n) / layout.max}
					/>
					<path d={curve(e.a, e.b)} stroke="transparent" stroke-width="24" />
					<rect x={m.x - 30} y={m.y - 14} width="60" height="28" rx="14" />
					<text x={m.x} y={m.y + 5} text-anchor="middle">{e.n}</text>
				</g>
			{/each}
			{#each graph.groups as g (g.key)}
				{@const p = layout.pos[g.key]!}
				<g data-testid="rel-source-{g.key}">
					<circle cx={p.x} cy={p.y} r={p.r} fill={GROUP_COLOUR[g.type]} />
					<text class="au-rel-name" x={p.x} y={p.y + p.r + 18} text-anchor="middle"
						>{g.key === 'internal' ? g.name : g.short}</text
					>
					<text class="au-rel-sub" x={p.x} y={p.y + p.r + 36} text-anchor="middle"
						>{g.key === 'internal' ? `${g.sources.length} documents, ` : ''}{size(g.key)} requirements</text
					>
				</g>
			{/each}
		</svg>
		<div class="au-rel-cards">
			{#each graph.pairs as p (p.key)}
				{@const c = coverage(graph, p.to, show, p.from)}
				{@const to = graph.group.get(p.to)!}
				<section class="au-rel-card" data-testid="rel-coverage-{p.key}">
					<h3>{graph.group.get(p.from)!.short} → {to.name}</h3>
					<p class="au-muted">How much of {to.short} has something mapped to it</p>
					<p class="au-rel-big">{c.total ? Math.round((100 * c.covered) / c.total) : 0}%</p>
					<div class="au-rel-meter">
						<i style:width={pct(c.covered, c.total)} class="ok"></i><i
							style:width={pct(c.proposedOnly, c.total)}
							class="ai"
						></i>
					</div>
					<p class="au-muted">
						{c.covered} confirmed · {c.proposedOnly} proposed only · {c.gaps} nothing mapped
					</p>
					<button class="au-btn" type="button" onclick={() => onpair(p.key)}>Open mapping</button>
				</section>
			{/each}
		</div>
	{/if}
</div>
