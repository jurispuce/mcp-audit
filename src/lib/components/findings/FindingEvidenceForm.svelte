<script lang="ts">
	import { enhance } from '$app/forms';
	import NoteComposer from '../run/NoteComposer.svelte';

	/**
	 * Evidence the auditor adds while deciding a finding (#179): a note written as on the event screen
	 * (@ and / reference items, a pasted screenshot is added, #181), files, the planned evidence it
	 * supports, and whether it came from a meeting outside the plan (#182).
	 */
	interface Props {
		unitId: string;
		refCode: string;
		evidence: { id: string; text: string }[];
		/** What the note can reference with @ or /, as in event notes (#181). */
		options: Parameters<typeof NoteComposer>[1]['options'];
	}
	let { unitId, refCode, evidence, options }: Props = $props();
	let open = $state(false);
	let atMeeting = $state(false);
	let msg = $state<{ ok: boolean; text: string } | null>(null);
	let busy = $state(false);
	const today = new Date().toISOString().slice(0, 10);
</script>

<details class="au-finding__add" bind:open data-testid="add-evidence-{refCode}">
	<summary>Add evidence</summary>
	<!-- Only while open: the card stays light, and its own evidence labels stay unique. -->
	{#if open}
		<form
			method="POST"
			action="?/addEvidence"
			enctype="multipart/form-data"
			class="au-form"
			use:enhance={() => {
				busy = true;
				msg = null;
				return async ({ result, update }) => {
					busy = false;
					if (result.type === 'success') {
						msg = { ok: true, text: String((result.data as { success?: string })?.success ?? 'Added.') };
						atMeeting = false;
						await update({ reset: true });
					} else if (result.type === 'failure') {
						msg = { ok: false, text: String((result.data as { message?: string })?.message ?? 'Not added.') };
					} else await update({ reset: false });
				};
			}}
		>
			<input type="hidden" name="unit" value={unitId} />
			<div class="au-wide"><NoteComposer {options} embedded id="ae-note-{unitId}" /></div>
			<div class="au-field au-wide">
				<label for="ae-files-{unitId}">Files</label>
				<input id="ae-files-{unitId}" name="files" type="file" multiple />
			</div>
			<label class="au-check-row au-wide"
				><input type="checkbox" name="meeting" bind:checked={atMeeting} /> It came from a meeting outside the plan</label
			>
			{#if atMeeting}
				<fieldset class="au-form au-wide" data-testid="meeting-{refCode}">
					<legend>The meeting</legend>
					<div class="au-field">
						<label for="ae-mt-{unitId}">Meeting</label>
						<input
							id="ae-mt-{unitId}"
							name="meeting_title"
							placeholder="For example: Call with the CTO"
							required
						/>
					</div>
					<div class="au-field">
						<label for="ae-md-{unitId}">Date</label>
						<input id="ae-md-{unitId}" name="meeting_date" type="date" value={today} required />
					</div>
					<div class="au-field">
						<label for="ae-mf-{unitId}">Kind</label>
						<select id="ae-mf-{unitId}" name="meeting_format">
							<option value="interview">Interview</option>
							<option value="walkthrough">Walkthrough</option>
							<option value="site_visit">Site visit</option>
							<option value="other">Other</option>
						</select>
					</div>
					<div class="au-field au-wide">
						<label for="ae-mp-{unitId}">Who was there</label>
						<input id="ae-mp-{unitId}" name="meeting_participants" placeholder="Roles and names" />
					</div>
				</fieldset>
			{/if}
			<fieldset class="au-stack au-wide">
				<legend>It supports</legend>
				{#each evidence as x (x.id)}
					<label class="au-check-row"><input type="checkbox" name="item" value={x.id} /> {x.text}</label>
				{/each}
				<div class="au-field">
					<label for="ae-new-{unitId}"
						>{atMeeting
							? 'What the meeting showed (optional)'
							: evidence.length
								? 'Or new planned evidence'
								: 'New planned evidence'}</label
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
			</div>
		</form>
	{/if}
	{#if msg}<p class={msg.ok ? 'au-muted' : 'au-field__error'} role={msg.ok ? 'status' : 'alert'}>
			{msg.text}
		</p>{/if}
</details>
