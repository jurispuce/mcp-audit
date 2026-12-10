<script lang="ts">
	import { enhance } from '$app/forms';
	import AiAction from '../ai/AiAction.svelte';
	import NoteComposer from '../run/NoteComposer.svelte';
	import SearchPick from '../SearchPick.svelte';

	/**
	 * Add evidence from Conclusions (#206), for one requirement or several: a document the auditee sent
	 * (with when it was received, and whether the report says so), or a note of what the auditor saw or was
	 * told, saved on the event it belongs to or the Post-audit review. Then AI can redraft the findings.
	 */
	interface Props {
		/** The requirements it is for: one row, or the selected. */
		units: { unitId: string; name: string }[];
		/** Planned or promised evidence of the one requirement, to answer. */
		openEvidence?: { id: string; refCode: string | null; text: string; status: string }[];
		noteEvents: { id: string; title: string; date: string | null; code: string | null }[];
		received: { id: string; code: string | null; name: string; receivedAt: string }[];
		options: Parameters<typeof NoteComposer>[1]['options'];
		/** Called after a save, so the list can close the panel. */
		onsaved?: () => void;
		/** The planned evidence it is opened for (#216): ticked as what it answers from the start. */
		answering?: string;
	}
	let { units, openEvidence = [], noteEvents, received, options, onsaved, answering }: Props = $props();
	const id = $props.id();
	const one = $derived(units.length === 1);
	const forWhom = $derived(one ? units[0]!.name : `${units.length} requirements`);

	let tab = $state<'document' | 'note'>('document');
	let where = $state<string>('post_audit');
	const pad = (n: number) => String(n).padStart(2, '0');
	const now = new Date();
	let day = $state(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
	let time = $state(`${pad(now.getHours())}:${pad(now.getMinutes())}`);
	// The browser's time zone decides what the date and time mean.
	const receivedAt = $derived(day ? new Date(`${day}T${time || '00:00'}`).getTime() : '');
	let busy = $state(false);
	let msg = $state<{ ok: boolean; text: string } | null>(null);
	/** After Save and redraft: the running job, shown by its AI button. */
	let redrafting = $state(false);
	/** Bumped after a save: the fields start empty again, with their defaults chosen. */
	let fresh = $state(0);
	const receivedOptions = $derived(
		received.map((d) => ({ id: d.id, label: d.code ? `${d.code} ${d.name}` : d.name }))
	);
	/** A document received before keeps its date (#206): no date to give unless a file is added too. */
	let reused = $state<{ id: string; receivedAt: string } | null>(null);
	let hasFiles = $state(false);
	const fmt = (iso: string) =>
		new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
	const unitList = $derived(units.map((u) => u.unitId).join(','));
	function selectTab(t: 'document' | 'note') {
		tab = t;
		msg = null;
	}
	function onkey(e: KeyboardEvent) {
		if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
			e.preventDefault();
			selectTab(tab === 'document' ? 'note' : 'document');
			document.getElementById(`${id}-tab-${tab}`)?.focus();
		}
	}
</script>

<div class="au-add-ev" data-testid="add-evidence-panel">
	<strong class="au-add-ev__title">Add evidence for {forWhom}</strong>
	<div class="au-tabs" role="tablist" aria-label="Kind of evidence">
		<button
			class="au-tab"
			id="{id}-tab-document"
			role="tab"
			type="button"
			aria-selected={tab === 'document'}
			aria-controls="{id}-panel"
			tabindex={tab === 'document' ? 0 : -1}
			onclick={() => selectTab('document')}
			onkeydown={onkey}>A document</button
		>
		<button
			class="au-tab"
			id="{id}-tab-note"
			role="tab"
			type="button"
			aria-selected={tab === 'note'}
			aria-controls="{id}-panel"
			tabindex={tab === 'note' ? 0 : -1}
			onclick={() => selectTab('note')}
			onkeydown={onkey}>What I saw or was told</button
		>
	</div>
	<div id="{id}-panel" role="tabpanel" aria-labelledby="{id}-tab-{tab}">
		<form
			method="POST"
			action="?/lateEvidence"
			enctype="multipart/form-data"
			class="au-form"
			use:enhance={({ submitter }) => {
				busy = true;
				msg = null;
				const redraft = submitter?.getAttribute('value') === '1';
				return async ({ result, update }) => {
					busy = false;
					if (result.type === 'success') {
						msg = { ok: true, text: String((result.data as { success?: string })?.success ?? 'Added.') };
						// Refresh first, so the AI button below finds the job the save started and follows it.
						await update({ reset: false });
						redrafting = redraft;
						where = 'post_audit';
						reused = null;
						hasFiles = false;
						fresh++;
						if (!redraft) onsaved?.();
					} else if (result.type === 'failure') {
						msg = { ok: false, text: String((result.data as { message?: string })?.message ?? 'Not added.') };
					} else await update({ reset: false });
				};
			}}
		>
			{#key fresh}
				<input type="hidden" name="tab" value={tab} />
				{#each units as u (u.unitId)}<input type="hidden" name="unit" value={u.unitId} />{/each}
				{#if tab === 'document'}
					<div class="au-field au-wide">
						<label for="{id}-files">The document</label>
						<input
							id="{id}-files"
							name="files"
							type="file"
							multiple
							onchange={(ev) => (hasFiles = !!(ev.currentTarget as HTMLInputElement).files?.length)}
						/>
						{#if received.length}
							<SearchPick
								id="{id}-doc"
								name="document"
								label="Or one already received"
								options={receivedOptions}
								placeholder="Type part of its name or ID"
								max={6}
								listWhenEmpty={false}
								onchoose={(o) => (reused = o ? (received.find((d) => d.id === o.id) ?? null) : null)}
							/>
						{/if}
					</div>
					{#if reused && !hasFiles}
						<p class="au-wide" data-testid="received-on">
							Received on {fmt(reused.receivedAt)}, when it first came in. That date stays.
						</p>
					{:else}
						<div class="au-field">
							<label for="{id}-day">Received on</label>
							<input id="{id}-day" type="date" bind:value={day} required />
						</div>
						<div class="au-field">
							<label for="{id}-time">At</label>
							<input id="{id}-time" type="time" bind:value={time} />
						</div>
						<input type="hidden" name="received_at" value={receivedAt} />
						<p class="au-muted au-wide">
							When the auditee sent {reused ? 'the new file' : 'it'}, not when you add it here.{reused
								? ' The document already received keeps its own date.'
								: ''}
						</p>
					{/if}
					<label class="au-check-row au-wide"
						><input type="checkbox" name="report_late" /> Say in the report that it was received after
						fieldwork, with {reused && !hasFiles ? 'its' : 'this'} date</label
					>
					{#if one && openEvidence.length}
						<fieldset class="au-stack au-wide">
							<legend>It answers</legend>
							{#each openEvidence as x (x.id)}
								<label class="au-check-row"
									><input type="checkbox" name="item" value={x.id} checked={x.id === answering} />
									{#if x.refCode}<span class="au-ref">{x.refCode}</span>{/if}
									{x.text} <span class="au-muted">({x.status})</span></label
								>
							{/each}
						</fieldset>
					{/if}
					{#if one}
						<div class="au-field au-wide">
							<label for="{id}-new"
								>{openEvidence.length ? 'Or evidence that was not planned' : 'What it is'}
								<span class="au-muted">(optional)</span></label
							>
							<input id="{id}-new" name="new_item" placeholder="For example: Signed appointment letters" />
							<span class="au-muted"
								>Leave it empty and it is named after the document; AI reads it to see what it shows.</span
							>
						</div>
					{/if}
					<div class="au-field">
						<label for="{id}-suff">How well it supports {one ? 'it' : 'them'}</label>
						<select id="{id}-suff" name="sufficiency">
							<option value="supports">Supports</option>
							<option value="partial">Partly supports</option>
							<option value="contradicts">Contradicts</option>
						</select>
					</div>
				{:else}
					<div class="au-wide"><NoteComposer {options} embedded id="{id}-note" /></div>
					<p class="au-muted au-wide">
						Type @ to mention a requirement, document or person. Paste or drop an image: it is saved as
						evidence with the note.
					</p>
					<fieldset class="au-stack au-wide">
						<legend>What it is</legend>
						<div class="au-row au-wrap">
							<label class="au-check-row"
								><input type="radio" name="note_kind" value="observation" checked /> Observation: I saw it</label
							>
							<label class="au-check-row"
								><input type="radio" name="note_kind" value="testimony" /> Testimony: I was told</label
							>
							<label class="au-check-row"
								><input type="radio" name="note_kind" value="record" /> A record I was shown</label
							>
						</div>
					</fieldset>
					<fieldset class="au-stack au-wide">
						<legend>Where it belongs</legend>
						{#if noteEvents.length}
							<label class="au-check-row"
								><input
									type="radio"
									checked={where !== 'post_audit'}
									onchange={() => (where = noteEvents[0]!.id)}
									name="where_choice"
								/> At an event, seen there</label
							>
							{#if where !== 'post_audit'}
								<div class="au-field">
									<label for="{id}-event">Event</label>
									<select id="{id}-event" name="event" bind:value={where}>
										{#each noteEvents as ev (ev.id)}<option value={ev.id}
												>{ev.title}{ev.date ? ` · ${ev.date}` : ''}{ev.code ? ` (${ev.code})` : ''}</option
											>{/each}
									</select>
									<span class="au-muted">Saved on that event as a note added afterwards, dated today.</span>
								</div>
							{/if}
						{/if}
						<label class="au-check-row"
							><input
								type="radio"
								checked={where === 'post_audit'}
								onchange={() => (where = 'post_audit')}
								name="where_choice"
							/> After fieldwork, at no event: saved on the Post-audit review</label
						>
						{#if where === 'post_audit'}<input type="hidden" name="event" value="post_audit" />{/if}
					</fieldset>
				{/if}
			{/key}
			<div class="au-row au-wrap au-wide">
				<button
					class="au-btn au-btn--primary"
					type="submit"
					name="redraft"
					value="1"
					disabled={busy}
					data-testid="save-redraft">{busy ? 'Saving…' : `Save and redraft with AI`}</button
				>
				<button class="au-btn" type="submit" name="redraft" value="0" disabled={busy}>Save only</button>
			</div>
			<p class="au-muted au-wide">
				AI reads it with the evidence already there and proposes the finding{one ? '' : 's'} again: grade, rationale
				and statement. {one ? 'An approved finding stays' : 'Approved findings stay'} as {one
					? 'it is'
					: 'they are'} until you accept.
			</p>
		</form>
	</div>
	{#if msg}<p class={msg.ok ? 'au-muted' : 'au-field__error'} role={msg.ok ? 'status' : 'alert'}>
			{msg.text}
		</p>{/if}
	{#if redrafting}
		<AiAction
			action="propose_findings"
			label="Redraft again with AI"
			testid="ai-redraft"
			context={{ units: unitList, redraft: '1' }}
			hint="The redraft appears on the row, for you to accept."
		/>
	{/if}
</div>
