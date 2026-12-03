<script lang="ts">
	import { enhance } from '$app/forms';

	/**
	 * Edit an evidence link (#141): sufficiency, where and excerpt. A proposed link can be saved as it is or
	 * accepted with the changes.
	 */
	interface Props {
		link: {
			id: string;
			version: number;
			sufficiency: string;
			locator: string | null;
			excerpt: string | null;
			status: 'proposed' | 'confirmed';
		};
		/** What the link is, for the buttons' names: "<document> to <planned evidence>". */
		name: string;
		/** The form action path, to keep a page's query (Run, Evidence). */
		action?: string;
	}
	let { link, name, action = '?/editLink' }: Props = $props();
	let open = $state(false);
	const p = $derived(`le-${link.id.slice(0, 8)}`);
	let accept = $state(false);
	const after =
		() =>
		async ({
			result,
			update
		}: {
			result: { type: string };
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			if (result.type === 'success') open = false;
		};
</script>

{#if !open}
	<button
		class="au-btn au-btn--small au-btn--ghost"
		type="button"
		aria-label="Edit link {name}"
		onclick={() => (open = true)}>Edit</button
	>
{:else}
	<form
		method="POST"
		{action}
		class="au-row au-wrap au-link-edit"
		data-testid="edit-link"
		use:enhance={after}
	>
		<input type="hidden" name="id" value={link.id} />
		<input type="hidden" name="base_version" value={link.version} />
		<input type="hidden" name="accept" value={accept} />
		<span class="au-field"
			><label for="{p}-suf">Sufficiency</label><select id="{p}-suf" name="sufficiency"
				><option value="supports" selected={link.sufficiency === 'supports'}>Supports</option><option
					value="partial"
					selected={link.sufficiency === 'partial'}>Partly supports</option
				><option value="contradicts" selected={link.sufficiency === 'contradicts'}>Contradicts</option
				></select
			></span
		>
		<span class="au-field"
			><label for="{p}-loc">Where (section, page, row, time)</label><input
				id="{p}-loc"
				name="locator"
				value={link.locator ?? ''}
				autocomplete="off"
				placeholder="Empty for the whole document"
			/></span
		>
		<span class="au-field"
			><label for="{p}-ex">Excerpt (optional)</label><input
				id="{p}-ex"
				name="excerpt"
				value={link.excerpt ?? ''}
				autocomplete="off"
			/></span
		>
		<span class="au-row">
			{#if link.status === 'proposed'}
				<button class="au-btn au-btn--small au-btn--primary" type="submit" onclick={() => (accept = true)}
					>Save and accept</button
				>
				<button class="au-btn au-btn--small" type="submit" onclick={() => (accept = false)}>Save</button>
			{:else}
				<button class="au-btn au-btn--small au-btn--primary" type="submit">Save link</button>
			{/if}
			<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (open = false)}
				>Cancel</button
			>
		</span>
	</form>
{/if}
