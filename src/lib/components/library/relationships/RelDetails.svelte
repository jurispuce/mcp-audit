<script lang="ts">
	import {
		isGap,
		isTarget,
		nodeLabel,
		type Graph,
		type Link,
		type Node,
		type Show
	} from '#lib/relationships.ts';

	let {
		graph,
		node,
		show,
		engagementId,
		onpick,
		ontrace
	}: {
		graph: Graph;
		node: Node;
		show: Show;
		engagementId: string | null;
		onpick: (id: string) => void;
		ontrace: ((id: string) => void) | null;
	} = $props();

	const ins = $derived(node.ins.filter(show));
	const outs = $derived(node.outs.filter(show));
	const kids = $derived(graph.children.get(node.id) ?? []);
	const href = $derived(
		node.group === 'internal'
			? engagementId
				? `/e/${engagementId}/setup/requirements`
				: null
			: `/library?source=${encodeURIComponent(node.group)}&item=requirement:${node.id}`
	);
</script>

{#snippet item(l: Link, other: Node)}
	<li>
		<button type="button" class="au-rel-linkitem" onclick={() => onpick(other.id)}>
			<span class="au-ref">{nodeLabel(graph, other)}</span>
			<span
				class="au-badge"
				class:au-badge--ai={l.status === 'proposed'}
				class:au-badge--ok={l.status === 'confirmed'}
				>{l.type}{l.coverage ? ` · ${l.coverage}` : ''}{l.status === 'proposed' ? ' · proposed' : ''}</span
			>
			<span class="au-rel-linkitem__title">{other.title}</span>
			{#if other.group === 'internal'}<span class="au-muted">{other.source.title}</span>{/if}
		</button>
	</li>
{/snippet}

<div class="au-rel-details" data-testid="rel-details">
	<p class="au-muted">{node.source.title}</p>
	<h2><span class="au-ref">{node.ref}</span> {node.title}</h2>
	<p class="au-row">
		{#if node.heading}<span class="au-badge">heading</span>{/if}
		<span class="au-badge" class:au-badge--ai={node.status === 'proposed'}>{node.status}</span>
	</p>
	{#if ins.length || isTarget(graph, node.group)}
		<h3>Covered by ({ins.length})</h3>
		{#if ins.length}
			<ul class="au-rel-linklist">
				{#each ins as l (l.id)}{@render item(l, l.from)}{/each}
			</ul>
		{:else if isGap(graph, node, show)}
			<p class="au-muted">
				<span class="au-badge au-badge--warn">gap</span> Nothing implements or details this requirement yet.
			</p>
		{:else}
			<p class="au-muted">A heading is not audited itself.</p>
		{/if}
	{/if}
	<h3>Points to ({outs.length})</h3>
	{#if outs.length}
		<ul class="au-rel-linklist">
			{#each outs as l (l.id)}{@render item(l, l.to)}{/each}
		</ul>
	{:else}
		<p class="au-muted">This requirement is not mapped to any other.</p>
	{/if}
	{#if kids.length}
		<h3>Contains ({kids.length})</h3>
		<ul class="au-rel-linklist">
			{#each kids as k (k.id)}
				<li>
					<button type="button" class="au-rel-linkitem" onclick={() => onpick(k.id)}
						><span class="au-ref">{k.ref}</span><span class="au-rel-linkitem__title">{k.title}</span></button
					>
				</li>
			{/each}
		</ul>
	{/if}
	<div class="au-row au-rel-details__actions">
		{#if ontrace}<button class="au-btn au-btn--primary" type="button" onclick={() => ontrace(node.id)}
				>Trace across all sources</button
			>{/if}
		{#if href}<a class="au-btn" {href}>Open requirement</a>{/if}
	</div>
</div>
