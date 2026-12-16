<script lang="ts">
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import RelDetails from '#lib/components/library/relationships/RelDetails.svelte';
	import RelMapping from '#lib/components/library/relationships/RelMapping.svelte';
	import RelOverview from '#lib/components/library/relationships/RelOverview.svelte';
	import RelTrace from '#lib/components/library/relationships/RelTrace.svelte';
	import {
		buildGraph,
		coverage,
		LINK_COLOUR,
		LINK_TYPES,
		type Link,
		type LinkType
	} from '#lib/relationships.ts';

	let { data } = $props();

	type View = 'overview' | 'trace' | 'mapping';
	const graph = $derived(buildGraph(data.graph));
	const params = untrack(() => page.url.searchParams);
	let view = $state<View>(
		(['overview', 'trace', 'mapping'] as const).find((v) => v === params.get('view')) ?? 'overview'
	);
	const types = new SvelteSet<LinkType>(LINK_TYPES);
	const statuses = new SvelteSet(['confirmed', 'proposed']);
	let gaps = $state(true);
	let linkedOnly = $state(false);
	let history = $state<string[]>([]);
	let selected = $state<string | null>(params.get('r'));
	let centre = $state(
		untrack(() => {
			const asked = params.get('r');
			if (asked && graph.nodes.has(asked)) return asked;
			const best = graph.list
				.filter((n) => !n.heading)
				.sort((a, b) => b.ins.length + b.outs.length - (a.ins.length + a.outs.length))[0];
			return best?.id ?? '';
		})
	);
	let pairKey = $state(untrack(() => params.get('pair') ?? graph.pairs[0]?.key ?? ''));
	const pair = $derived(graph.pairs.find((p) => p.key === pairKey) ?? graph.pairs[0]);
	const show = $derived((l: Link) => types.has(l.type) && statuses.has(l.status));
	const present = $derived(LINK_TYPES.filter((t) => graph.links.some((l) => l.type === t)));
	const focus = $derived(view === 'trace' ? centre : selected);
	const node = $derived(focus ? graph.nodes.get(focus) : undefined);

	const standard = $derived(
		graph.groups.find((g) => g.type === 'standard' && graph.pairs.some((p) => p.to === g.key))
	);
	const headline = $derived.by(() => {
		if (!graph.links.length) return 'No requirements are mapped to each other yet.';
		const proposed = graph.links.filter((l) => l.status === 'proposed').length;
		const base = `${graph.links.length} links across ${graph.groups.length} sets${proposed ? `, ${proposed} still proposed` : ''}.`;
		if (!standard) return base;
		const c = coverage(graph, standard.key);
		return `${c.covered} of ${c.total} ${standard.short} requirements have a confirmed mapping; ${c.gaps} have nothing mapped. ${base}`;
	});

	// Another engagement's graph may not have the requirement traced: start from the busiest one.
	$effect(() => {
		if (centre && graph.nodes.has(centre)) return;
		const best = graph.list
			.filter((n) => !n.heading)
			.sort((a, b) => b.ins.length + b.outs.length - (a.ins.length + a.outs.length))[0];
		untrack(() => {
			history = [];
			centre = best?.id ?? '';
		});
	});

	// Keep the view in the address, so it can be bookmarked or sent.
	$effect(() => {
		const u = new URL(page.url.href);
		u.searchParams.set('view', view);
		if (view === 'trace' && centre) u.searchParams.set('r', centre);
		else if (view === 'mapping' && selected) u.searchParams.set('r', selected);
		else u.searchParams.delete('r');
		if (view === 'mapping' && pair) u.searchParams.set('pair', pair.key);
		else u.searchParams.delete('pair');
		if (u.href !== untrack(() => page.url.href)) replaceState(u, {});
	});

	function toggle<T>(set: SvelteSet<T>, v: T) {
		if (set.has(v)) set.delete(v);
		else set.add(v);
	}
	function openPair(key: string) {
		pairKey = key;
		selected = null;
		view = 'mapping';
	}
	function traceFrom(id: string) {
		history = [];
		centre = id;
		view = 'trace';
	}
	function pick(id: string) {
		if (view === 'trace') {
			history = [...history, centre];
			centre = id;
			return;
		}
		const n = graph.nodes.get(id);
		if (n && pair && n.group !== pair.from && n.group !== pair.to) {
			const other = graph.pairs.find((p) => p.from === n.group || p.to === n.group);
			if (other) pairKey = other.key;
		}
		selected = id;
	}
	function chooseEngagement(e: Event) {
		const id = (e.currentTarget as HTMLSelectElement).value;
		const u = new URL(page.url.href);
		if (id) u.searchParams.set('e', id);
		else u.searchParams.delete('e');
		u.searchParams.delete('r');
		goto(u, { invalidateAll: true });
	}
</script>

<svelte:head><title>Relationships · Library · {page.data.instance}</title></svelte:head>

<p class="au-muted au-rel-headline" data-testid="rel-headline">{headline}</p>

<div class="au-rel-bar">
	<div class="au-segmented" role="group" aria-label="View">
		<button type="button" aria-pressed={view === 'overview'} onclick={() => (view = 'overview')}
			>Overview</button
		>
		<button type="button" aria-pressed={view === 'trace'} onclick={() => (view = 'trace')}>Trace</button>
		<button type="button" aria-pressed={view === 'mapping'} onclick={() => (view = 'mapping')}>Mapping</button
		>
	</div>
	<label class="au-row">
		<span class="au-muted">Internal requirements of</span>
		<select
			class="au-input"
			aria-label="Engagement whose internal requirements to show"
			onchange={chooseEngagement}
		>
			<option value="" selected={!data.graph.engagement}>No engagement</option>
			{#each data.engagements as e (e.id)}
				<option value={e.id} selected={data.graph.engagement?.id === e.id}>{e.name} · {e.auditee}</option>
			{/each}
		</select>
	</label>
	{#if view === 'mapping' && graph.pairs.length}
		<label class="au-row">
			<span class="au-muted">Mapping</span>
			<select
				class="au-input"
				aria-label="Sources to compare"
				bind:value={pairKey}
				onchange={() => (selected = null)}
			>
				{#each graph.pairs as p (p.key)}
					<option value={p.key}
						>{graph.group.get(p.from)?.short} → {graph.group.get(p.to)?.short} ({p.count})</option
					>
				{/each}
			</select>
		</label>
	{/if}
</div>
<div class="au-rel-bar">
	<div class="au-chips" role="group" aria-label="Link types">
		{#each present as t (t)}
			<button class="au-chip" type="button" aria-pressed={types.has(t)} onclick={() => toggle(types, t)}
				><i style:background={LINK_COLOUR[t]}></i>{t}</button
			>
		{/each}
	</div>
	<div class="au-chips" role="group" aria-label="Link status">
		{#each ['confirmed', 'proposed'] as s (s)}
			<button class="au-chip" type="button" aria-pressed={statuses.has(s)} onclick={() => toggle(statuses, s)}
				>{s}</button
			>
		{/each}
	</div>
	<div class="au-chips">
		<button class="au-chip" type="button" aria-pressed={gaps} onclick={() => (gaps = !gaps)}>Show gaps</button
		>
		{#if view === 'mapping'}
			<button
				class="au-chip"
				type="button"
				aria-pressed={linkedOnly}
				onclick={() => (linkedOnly = !linkedOnly)}>Linked only</button
			>
		{/if}
	</div>
</div>

<div class="au-rel-layout">
	<div class="au-rel-stage">
		{#if view === 'overview'}
			<RelOverview {graph} {show} onpair={openPair} />
		{:else if view === 'trace'}
			{#if centre}
				<RelTrace {graph} {show} {gaps} bind:centre bind:history />
			{:else}
				<div class="au-empty"><p>The library has no requirements yet.</p></div>
			{/if}
		{:else if pair}
			<RelMapping {graph} {show} {pair} {gaps} {linkedOnly} bind:selected />
		{:else}
			<div class="au-empty">
				<p>No requirements are mapped to each other yet. Map a source on Library, Mapping.</p>
			</div>
		{/if}
	</div>
	<aside class="au-rel-side" aria-label="Requirement details">
		{#if node && view !== 'overview'}
			<RelDetails
				{graph}
				{node}
				{show}
				engagementId={data.graph.engagement?.id ?? null}
				onpick={pick}
				ontrace={view === 'trace' ? null : traceFrom}
			/>
		{:else}
			<h2 class="au-section__title">
				{view === 'overview'
					? 'What is in the library'
					: view === 'trace'
						? 'Trace a requirement'
						: 'Read the mapping'}
			</h2>
			<p class="au-muted">
				{#if view === 'overview'}
					Each circle is a set of requirements; line width is the number of links between two sets. Click a
					line to open its mapping.
				{:else if view === 'mapping'}
					Left requirements point to the ones on the right they implement or detail. A hollow amber dot is a
					gap. Click a requirement to fold the view down to it and what it links to; Show all or Esc brings
					everything back.
				{:else}
					Find any requirement. What maps to it is on the left, what it maps to on the right. Click a card to
					move on.
				{/if}
			</p>
			<h3 class="au-muted">Link types</h3>
			<p class="au-row au-muted">
				{#each present as t (t)}<span class="au-rel-key"><i style:background={LINK_COLOUR[t]}></i>{t}</span
					>{/each}
				<span>dashed: proposed</span>
			</p>
		{/if}
	</aside>
</div>
