<script lang="ts">
	import { enhance } from '$app/forms';
	import Icon from '../Icon.svelte';
	import type { Fix, Mode } from './requirement-fixes';

	/** The fix buttons of a requirement (#201, #225): each an icon with its card, on its row or its page. */
	interface Props {
		fixes: (Fix | null)[];
		name: string;
		unitId: string;
		idBase: string;
		openMode: Mode | null;
		ontoggle: (mode: Mode) => void;
		ondone?: () => void;
	}
	let { fixes, name, unitId, idBase, openMode, ontoggle, ondone }: Props = $props();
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

{#each fixes as f, i (i)}
	{#if f}
		{@const popId = `${idBase}-pop-${i}`}
		<span class="au-fix">
			{#if f.href}
				<a
					class="au-fix__btn"
					class:au-fix__btn--ai={f.ai}
					href={f.href}
					aria-label="{f.label}: {name}"
					aria-describedby={popId}><Icon name={f.icon} /></a
				>
			{:else if f.include}
				<form method="POST" action="?/include" use:enhance={done}>
					<input type="hidden" name="unit" value={unitId} />
					<button class="au-fix__btn" type="submit" aria-label="{f.label}: {name}" aria-describedby={popId}
						><Icon name={f.icon} /></button
					>
				</form>
			{:else}
				<button
					class="au-fix__btn"
					class:au-fix__btn--ai={f.ai}
					class:au-fix__btn--ev={f.mode === 'add'}
					type="button"
					aria-label="{f.label}: {name}"
					aria-describedby={popId}
					aria-expanded={openMode === f.mode}
					onclick={() => ontoggle(f.mode!)}><Icon name={f.icon} /></button
				>
			{/if}
			<span class="au-fix__pop" role="tooltip" id={popId}>
				<strong>{f.label}</strong>
				<span class="au-muted">{f.hint}</span>
				<span class="au-fix__preview">{f.preview}</span>
			</span>
		</span>
	{:else}
		<span class="au-fix" aria-hidden="true"></span>
	{/if}
{/each}
