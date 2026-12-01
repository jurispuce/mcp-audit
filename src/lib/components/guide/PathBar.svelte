<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { covers, type PathProgress, type SubstepProgress } from '#lib/guide/content.ts';

	/**
	 * The path bar (#115), on every screen of an engagement but Home: which substep of the audit path
	 * this screen is for, and the next one to do. It replaces the guide bar (#106). Folding it keeps one
	 * slim line; the choice is kept in a cookie for this browser.
	 */
	interface Props {
		engagementId: string;
		path: PathProgress;
		folded: boolean;
	}
	let { engagementId, path, folded }: Props = $props();

	const base = $derived(`/e/${engagementId}`);
	const here = $derived.by(() => {
		const p = page.url.pathname.startsWith(base) ? page.url.pathname.slice(base.length) : '';
		return p === '/' ? '' : p;
	});
	const all = $derived(path.steps.flatMap((s) => s.subs.map((sub) => ({ step: s, sub }))));
	/** This screen's substeps; the one shown is the path's current one if it is here, else the first open. */
	const onScreen = $derived(all.filter((x) => covers(x.sub.screen, here)));
	const shown = $derived(
		onScreen.find((x) => x.sub.state === 'current') ??
			onScreen.find((x) => !x.sub.done) ??
			onScreen[0] ??
			null
	);
	/** The next substep to do after the one shown, on another screen; else the path's current one. */
	const next = $derived.by((): SubstepProgress | null => {
		if (!shown) return path.current;
		const i = all.findIndex((x) => x.sub.key === shown.sub.key);
		return (
			all.slice(i + 1).find((x) => !x.sub.done && !covers(x.sub.screen, here))?.sub ??
			all.find((x) => !x.sub.done && !covers(x.sub.screen, here))?.sub ??
			null
		);
	});
</script>

<aside
	class="au-pathbar"
	class:au-pathbar--folded={folded}
	aria-label="Audit path"
	data-testid="path-bar"
	data-substep={shown?.sub.key ?? ''}
>
	<div class="au-pathbar__where">
		{#if shown}
			<span>{shown.step.number}. {shown.step.title} · {shown.sub.number} of {shown.step.subs.length}</span>
			<b data-testid="path-bar-title"
				>{shown.sub.title}{#if shown.sub.done}<span class="au-muted">&nbsp;· done</span>{/if}</b
			>
			{#if !folded}<span class="au-muted">{shown.sub.fact}</span>{/if}
		{:else if path.current}
			<span>Audit path</span>
			<b data-testid="path-bar-title">Next in the path: {path.current.number} {path.current.title}</b>
		{:else}
			<span>Audit path</span>
			<b data-testid="path-bar-title">Every step is done</b>
		{/if}
	</div>
	{#if shown && !folded}
		<div class="au-pathbar__dots" aria-hidden="true">
			{#each shown.step.subs as s (s.key)}<i class:done={s.done} class:on={s.key === shown.sub.key && !s.done}
				></i>{/each}
		</div>
	{/if}
	<div class="au-pathbar__actions">
		{#if next}
			<a
				class="au-btn au-btn--small {folded ? '' : 'au-btn--primary'}"
				href="{base}{next.screen}"
				data-testid="path-bar-next">Next: {next.number} {next.title}</a
			>
		{/if}
		{#if !folded && shown}
			<a class="au-btn au-btn--small au-btn--ghost" href="/guide/{shown.step.key}?e={engagementId}">Guide</a>
		{/if}
		<form method="POST" action="/guide?/foldBar" use:enhance>
			<input type="hidden" name="back" value={page.url.pathname + page.url.search} />
			<input type="hidden" name="fold" value={folded ? 'off' : 'on'} />
			<button
				class="au-btn au-btn--small au-btn--ghost"
				type="submit"
				aria-expanded={!folded}
				data-testid="path-bar-fold">{folded ? 'Show more' : 'Fold'}</button
			>
		</form>
	</div>
</aside>
