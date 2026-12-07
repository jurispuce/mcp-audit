<script lang="ts">
	import { enhance } from '$app/forms';

	/**
	 * Evidence the auditor adds while deciding a finding (#179): a note, files, and screenshots pasted into
	 * the note. Stored as documents with evidence IDs and linked to the planned evidence they support.
	 */
	interface Props {
		unitId: string;
		refCode: string;
		evidence: { id: string; text: string }[];
	}
	let { unitId, refCode, evidence }: Props = $props();
	const PASTE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
	let open = $state(false);
	let pasted = $state<{ file: File; name: string; url: string }[]>([]);
	let msg = $state<{ ok: boolean; text: string } | null>(null);
	let busy = $state(false);

	function onpaste(e: ClipboardEvent) {
		const files = [...(e.clipboardData?.files ?? [])].filter((f) => PASTE_TYPES.includes(f.type));
		if (!files.length) return;
		if (!e.clipboardData?.getData('text/plain')) e.preventDefault();
		const now = new Date();
		const pad = (n: number) => String(n).padStart(2, '0');
		const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}`;
		pasted = [
			...pasted,
			...files.map((file, i) => {
				const n = pasted.length + i + 1;
				const ext = file.type.split('/')[1] === 'jpeg' ? 'jpg' : file.type.split('/')[1];
				return {
					file,
					name: `Screenshot ${stamp}${n > 1 ? ` (${n})` : ''}.${ext}`,
					url: URL.createObjectURL(file)
				};
			})
		];
	}
	function unpaste(i: number) {
		URL.revokeObjectURL(pasted[i]!.url);
		pasted = pasted.filter((_, j) => j !== i);
	}
</script>

<details class="au-finding__add" bind:open data-testid="add-evidence-{refCode}">
	<summary>Add evidence</summary>
	<!-- Only while open: the card stays light, and its own evidence labels stay unique. -->
	{#if open}<form
			method="POST"
			action="?/addEvidence"
			enctype="multipart/form-data"
			class="au-form"
			use:enhance={({ formData }) => {
				for (const p of pasted) formData.append('files', p.file, p.name);
				busy = true;
				msg = null;
				return async ({ result, update }) => {
					busy = false;
					if (result.type === 'success') {
						for (const p of pasted) URL.revokeObjectURL(p.url);
						pasted = [];
						msg = { ok: true, text: String((result.data as { success?: string })?.success ?? 'Added.') };
						await update({ reset: true });
					} else if (result.type === 'failure') {
						msg = { ok: false, text: String((result.data as { message?: string })?.message ?? 'Not added.') };
					} else await update({ reset: false });
				};
			}}
		>
			<input type="hidden" name="unit" value={unitId} />
			<div class="au-field au-wide">
				<label for="ae-note-{unitId}">Note</label>
				<textarea id="ae-note-{unitId}" name="note" rows="3" {onpaste}></textarea>
				<span class="au-muted">What you saw or were told. Paste a screenshot here to add it.</span>
			</div>
			{#if pasted.length}
				<ul class="au-pasted au-wide" aria-label="Pasted images">
					{#each pasted as p, i (p.url)}
						<li>
							<img src={p.url} alt={p.name} />
							<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => unpaste(i)}
								>Remove {p.name}</button
							>
						</li>
					{/each}
				</ul>
			{/if}
			<div class="au-field au-wide">
				<label for="ae-files-{unitId}">Files</label>
				<input id="ae-files-{unitId}" name="files" type="file" multiple />
			</div>
			<fieldset class="au-stack au-wide">
				<legend>It supports</legend>
				{#each evidence as x (x.id)}
					<label class="au-check-row"
						><input type="checkbox" name="item" value={x.id} />
						{x.text}</label
					>
				{/each}
				<div class="au-field">
					<label for="ae-new-{unitId}"
						>{evidence.length ? 'Or new planned evidence' : 'New planned evidence'}</label
					>
					<input
						id="ae-new-{unitId}"
						name="new_item"
						placeholder="For example: Configuration baseline for laptops"
					/>
				</div>
			</fieldset>
			<div class="au-field">
				<label for="ae-suff-{unitId}">How well</label>
				<select id="ae-suff-{unitId}" name="sufficiency">
					<option value="supports">Supports it</option>
					<option value="partial">Partly supports it</option>
					<option value="contradicts">Contradicts it</option>
				</select>
			</div>
			<div class="au-wide au-row au-wrap">
				<button class="au-btn au-btn--small au-btn--primary" type="submit" disabled={busy}
					>{busy ? 'Adding…' : 'Add as evidence'}</button
				>
				{#if msg}<span class={msg.ok ? 'au-muted' : 'au-field__error'} role={msg.ok ? 'status' : 'alert'}
						>{msg.text}</span
					>{/if}
			</div>
		</form>{/if}
</details>
