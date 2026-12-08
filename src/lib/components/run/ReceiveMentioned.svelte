<script lang="ts">
	import { enhance } from '$app/forms';

	/**
	 * A document that was mentioned and has now arrived (#137): give its file, or its text (for example an
	 * answer by email). The same document becomes received, so its mentions and history stay connected.
	 * When it is a document already received, the mention joins that one (#185).
	 */
	let {
		artifactId,
		title,
		received = []
	}: {
		artifactId: string;
		title: string;
		/** Documents already received that this one may be (#185). */
		received?: { id: string; label: string }[];
	} = $props();
	let mode = $state<'file' | 'text' | 'join' | null>(null);
	const p = $derived(`rcv-${artifactId.slice(0, 8)}`);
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
			if (result.type === 'success') mode = null;
		};
</script>

{#if mode === null}
	<span class="au-row au-wrap">
		<button
			class="au-btn au-btn--small"
			type="button"
			aria-label="Add the file of {title}"
			onclick={() => (mode = 'file')}>Add the file</button
		>
		<button
			class="au-btn au-btn--small au-btn--ghost"
			type="button"
			aria-label="Add {title} as text"
			onclick={() => (mode = 'text')}>Add as text</button
		>
		{#if received.length}<button
				class="au-btn au-btn--small au-btn--ghost"
				type="button"
				aria-label="{title} is a document already received"
				onclick={() => (mode = 'join')}>It's a document already received</button
			>{/if}
	</span>
{:else if mode === 'join'}
	<form method="POST" action="?/joinMentioned" class="au-row au-wrap" use:enhance={after}>
		<input type="hidden" name="id" value={artifactId} />
		<span class="au-field"
			><label for="{p}-to">{title} is</label><select id="{p}-to" name="to" required>
				<option value="">Choose the document</option>
				{#each received as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
			</select></span
		>
		<button class="au-btn au-btn--small au-btn--primary" type="submit">Use this document</button>
		<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (mode = null)}
			>Cancel</button
		>
	</form>
{:else if mode === 'file'}
	<form
		method="POST"
		action="?/receiveFile"
		enctype="multipart/form-data"
		class="au-row au-wrap"
		use:enhance={after}
	>
		<input type="hidden" name="id" value={artifactId} />
		<span class="au-field"
			><label for="{p}-file">File of {title}</label><input
				id="{p}-file"
				type="file"
				name="file"
				required
			/></span
		>
		<button class="au-btn au-btn--small au-btn--primary" type="submit">Add the file</button>
		<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (mode = null)}
			>Cancel</button
		>
	</form>
{:else}
	<form method="POST" action="?/receiveText" class="au-stack" use:enhance={after}>
		<input type="hidden" name="id" value={artifactId} />
		<span class="au-field"
			><label for="{p}-text">Text of {title}</label><textarea id="{p}-text" name="text" rows="6" required
			></textarea></span
		>
		<span class="au-field"
			><label for="{p}-from">Received from (optional)</label><input
				id="{p}-from"
				name="received_from"
				autocomplete="off"
			/></span
		>
		<span class="au-row">
			<button class="au-btn au-btn--small au-btn--primary" type="submit">Add as text</button>
			<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (mode = null)}
				>Cancel</button
			>
		</span>
	</form>
{/if}
