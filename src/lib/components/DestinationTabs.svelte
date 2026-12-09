<script lang="ts">
	import { page } from '$app/state';
	import type { PathProgress } from '#lib/guide/content.ts';
	import { DESTINATIONS, type Destination } from '#lib/navigation.ts';

	let { destination, engagementId }: { destination: Destination['key']; engagementId: string } = $props();
	const dest = $derived(DESTINATIONS.find((d) => d.key === destination)!);
	const path = $derived((page.data.pathBar?.path ?? null) as PathProgress | null);
	/** A tab's state in the audit path (#115): done when all its substeps are, current when it holds the next one. */
	function stateOf(tabPath: string, also: string[] = []): 'done' | 'current' | 'todo' | null {
		const subs =
			path?.steps.flatMap((s) => s.subs).filter((x) => x.screen === tabPath || also.includes(x.screen)) ?? [];
		if (!subs.length) return null;
		if (subs.some((x) => x.state === 'current')) return 'current';
		return subs.every((x) => x.done) ? 'done' : 'todo';
	}
	const LABEL = { done: 'done', current: 'next', todo: 'to do' } as const;
</script>

<header class="au-screen__head">
	<h1 class="au-screen__title">{dest.label}</h1>
</header>
<nav class="au-tabbar" aria-label="{dest.label} tabs">
	{#each dest.tabs as t (t.path)}
		{@const href = `/e/${engagementId}${t.path}`}
		{@const state = stateOf(t.path, t.also)}
		<a
			{href}
			data-state={state}
			aria-current={page.url.pathname === href ||
			page.url.pathname.startsWith(`${href}/`) ||
			(t.also ?? []).some((p) => page.url.pathname === `/e/${engagementId}${p}`)
				? 'page'
				: undefined}
			>{#if state}<span
					class="au-tabstate"
					class:au-tabstate--done={state === 'done'}
					class:au-tabstate--current={state === 'current'}
					aria-hidden="true"
				></span>{/if}{t.label}{#if state}<span class="au-visually-hidden">, {LABEL[state]}</span>{/if}</a
		>
	{/each}
</nav>
