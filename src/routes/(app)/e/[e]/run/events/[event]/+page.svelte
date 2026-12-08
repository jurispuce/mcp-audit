<script lang="ts">
	import { page } from '$app/state';
	import SelectionBar from '#lib/components/SelectionBar.svelte';
	import AiAction from '#lib/components/ai/AiAction.svelte';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import ArtifactLinker from '#lib/components/run/ArtifactLinker.svelte';
	import ReceiveMentioned from '#lib/components/run/ReceiveMentioned.svelte';
	import NewVersionOffer from '#lib/components/run/NewVersionOffer.svelte';
	import LinkEditor from '#lib/components/run/LinkEditor.svelte';
	import NoteComposer from '#lib/components/run/NoteComposer.svelte';

	let { data, form } = $props();
	type Result = {
		message?: string;
		success?: string;
		values?: Record<string, string>;
		exported?: { id: string; filename: string };
	};
	const result = $derived((form ?? null) as Result | null);
	const ev = $derived(data.event);
	const base = $derived(`/e/${data.engagement.id}`);
	const STATUS_TONE: Record<string, string> = {
		received: 'au-badge--ok',
		partial: 'au-badge--warn',
		promised: 'au-badge--warn',
		missing: 'au-badge--danger',
		planned: ''
	};
	const statusLabel = $derived(new Map(data.statuses));
	const imageIds = $derived(
		new Set(data.artifacts.filter((a) => (a.mimeType ?? '').startsWith('image/')).map((a) => a.id))
	);
	const proposed = $derived(data.links.filter((l) => l.status === 'proposed'));
	// Statuses AI proposed from the notes (#128) are reviewed with the proposed links.
	const statusProposals = $derived(data.evidence.filter((x) => x.rewrite?.action === 'status'));
	const selectable = $derived([...proposed.map((l) => l.id), ...statusProposals.map((x) => `item:${x.id}`)]);
	const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
	const byId = $derived(new Map(data.evidence.map((x) => [x.id, x])));
	const first = $derived(data.notes.length ? Date.parse(data.notes[0]!.at) : 0);
	const offset = (at: string) => {
		const s = Math.max(0, Math.round((Date.parse(at) - first) / 1000));
		const h = Math.floor(s / 3600);
		const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
		const ss = String(s % 60).padStart(2, '0');
		return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
	};
	const linksOf = (id: string) => data.links.filter((l) => l.evidenceItemId === id);
	// What the meeting still has to get; what came in before (documents received on Set-up) stays below.
	const toObtain = $derived(data.evidence.filter((x) => x.status !== 'received'));
	const received = $derived(data.evidence.filter((x) => x.status === 'received'));
	const where = (locator: string | null) => locator || 'whole document';
	const keep =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
	let promising = $state<string | null>(null);
	// Will not be provided (#193): the item whose reason is being written.
	let closing = $state<string | null>(null);
	// Where Process uploaded files plans follow-up evidence (#139); empty: a Follow-up event.
	let followup = $state('');
	// Notes (#127): the one being edited, its type while editing, and the one being closed.
	let editingNote = $state<string | null>(null);
	let editType = $state<string>('note');
	let closingNote = $state<{ id: string; resolution: 'false_positive' | 'fulfilled' | 'withdrawn' } | null>(
		null
	);
	const RESOLUTION: Record<string, string> = {
		false_positive: 'False positive',
		fulfilled: 'Fulfilled',
		withdrawn: 'Withdrawn'
	};
	// Not needed (#121): the item whose confirmation is open, and whether it keeps a note.
	let discarding = $state<string | null>(null);
	let withNote = $state(false);
	const KIND_NAMES: Record<string, string> = {
		rule: 'Rule',
		record: 'Record',
		observation: 'Observation',
		testimony: 'Testimony',
		technical: 'Technical'
	};
	const refName = $derived(new Map(data.mentions.map((m) => [m.id, m.label])));
	const refs = (ids: string[]) => ids.map((id) => refName.get(id) ?? '(not selected)').join(', ') || 'none';
	let selectedLinks = $state<string[]>([]);
</script>

<svelte:head><title>{ev.title} · Run · {page.data.instance}</title></svelte:head>

<div class="au-event au-event--run">
	<a class="au-btn au-btn--ghost au-btn--small" href="{base}/run/events">All events</a>
	<header class="au-stack">
		<div class="au-row au-between">
			<h2 class="au-screen__title" data-testid="event-title">{ev.title}</h2>
			<span class="au-badge {ev.status === 'held' ? 'au-badge--ok' : ''}" data-testid="event-status"
				>{ev.status === 'held' ? 'Held' : 'Planned'}</span
			>
		</div>
		<p class="au-muted">
			{[ev.date ?? 'No date', ev.startTime, ev.formatLabel, `${ev.durationMin} min`]
				.filter(Boolean)
				.join(' · ')}{ev.participantsLine ? `, with ${ev.participantsLine}` : ''}
		</p>
		<form method="POST" action="?/held" use:enhance={keep}>
			<input type="hidden" name="held" value={ev.status === 'held' ? 'false' : 'true'} />
			<button class="au-btn {ev.status === 'held' ? 'au-btn--ghost' : 'au-btn--primary'}" type="submit"
				>{ev.status === 'held' ? 'Mark as planned' : 'Mark held'}</button
			>
		</form>
	</header>

	<FormMessage form={result} />

	<AiAction
		action="process_event"
		label="Process event materials"
		context={{ event_id: ev.id }}
		hint="Reads this event's notes and documents and proposes evidence links, promises and issues."
	/>

	{#if selectable.length}
		<div class="au-proposal" data-testid="link-proposals">
			<span class="au-proposal__text"
				>{[
					proposed.length ? plural(proposed.length, 'evidence link', 'evidence links') : '',
					statusProposals.length ? plural(statusProposals.length, 'status', 'statuses') : ''
				]
					.filter(Boolean)
					.join(' and ')} proposed by AI</span
			>
			<form method="POST" action="?/acceptAll" use:enhance={keep}>
				<button class="au-btn au-btn--small au-btn--primary" type="submit">Accept all</button>
			</form>
		</div>
		<!-- What is proposed, in one place before Accept all (#140); each line jumps to its row below. -->
		<details class="au-proposal-list" data-testid="proposal-list" open={selectable.length <= 5}>
			<summary>Show the proposals</summary>
			<ul class="au-list">
				{#each proposed as l (l.id)}
					{@const item = byId.get(l.evidenceItemId)}
					<li class="au-row au-wrap au-between">
						<a href="#ev-{l.evidenceItemId}">{item ? `${item.refCode} ${item.text}` : l.evidenceText}</a>
						<span class="au-muted"
							>{l.artifactTitle}, {where(l.locator)} · {l.sufficiency === 'supports'
								? 'supports'
								: l.sufficiency === 'partial'
									? 'partly supports'
									: 'contradicts'}</span
						>
						<span class="au-row">
							<form method="POST" action="?/confirmLink" use:enhance={keep}>
								<input type="hidden" name="id" value={l.id} /><button
									class="au-btn au-btn--small au-btn--primary"
									type="submit"
									aria-label="Accept link {l.artifactTitle} to {l.evidenceText}">Accept</button
								>
							</form>
							<form method="POST" action="?/removeLink" use:enhance={keep}>
								<input type="hidden" name="id" value={l.id} />
								<input type="hidden" name="proposed" value="true" />
								<button
									class="au-btn au-btn--small au-btn--ghost"
									type="submit"
									aria-label="Reject link {l.artifactTitle} to {l.evidenceText}">Reject</button
								>
							</form>
						</span>
					</li>
				{/each}
				{#each statusProposals as x (x.id)}
					<li class="au-row au-wrap au-between">
						<a href="#ev-{x.id}">{x.refCode} {x.text}</a>
						<span class="au-muted">proposed {statusLabel.get(x.rewrite?.status ?? '')?.toLowerCase()}</span>
						<span class="au-row">
							<form method="POST" action="?/acceptRewrite" use:enhance={keep}>
								<input type="hidden" name="id" value={x.id} />
								<button
									class="au-btn au-btn--small au-btn--primary"
									type="submit"
									aria-label="Accept the proposed status of {x.text}">Accept</button
								>
							</form>
							<form method="POST" action="?/rejectRewrite" use:enhance={keep}>
								<input type="hidden" name="id" value={x.id} />
								<button
									class="au-btn au-btn--small au-btn--ghost"
									type="submit"
									aria-label="Reject the proposed status of {x.text}">Reject</button
								>
							</form>
						</span>
					</li>
				{/each}
			</ul>
		</details>
		<SelectionBar
			id="select-links"
			all={selectable}
			bind:selected={selectedLinks}
			acceptAction="?/acceptSelected"
			rejectAction="?/rejectSelected"
			noun={statusProposals.length ? ['proposal', 'proposals'] : ['proposed link', 'proposed links']}
		/>
		{#if selectable.length > 1}
			<p class="au-muted">Each proposal is listed under its planned evidence below.</p>
		{/if}
	{/if}

	<!-- Wide screens: notes beside the planned evidence, in view while it scrolls (#122). -->
	<div class="au-event__work">
		<section class="au-section" aria-labelledby="evidence-title">
			<div class="au-row au-between au-wrap">
				<h3 class="au-section__title" id="evidence-title">Planned evidence</h3>
				{#if data.evidence.length}<span class="au-muted" data-testid="evidence-counts"
						>{toObtain.length} to obtain at this event, {received.length} already received</span
					>{/if}
			</div>
			{#if data.evidence.length === 0}
				<div class="au-empty">
					<p>
						No evidence planned for this event. Plan it on <a href="{base}/plan/events?event={ev.id}"
							>Plan, Events</a
						>.
					</p>
				</div>
			{/if}
			{#snippet evidenceRow(x: (typeof data.evidence)[number])}
				{@const links = linksOf(x.id)}
				<li class="au-evidence" id="ev-{x.id}" data-testid="evidence-{x.text}" data-status={x.status}>
					<span
						class="au-check"
						class:au-check--on={x.status === 'received'}
						class:au-check--part={x.status === 'partial' || x.status === 'promised'}
						aria-hidden="true"
					>
						{#if x.status === 'received'}<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10" /></svg
							>{:else if x.status === 'partial' || x.status === 'promised'}<svg viewBox="0 0 24 24"
								><path d="M6 12h12" /></svg
							>{/if}
					</span>
					<span class="au-evidence__text">
						<a class="au-titlelink" href="?item=evidence_item:{x.id}" data-sveltekit-reset="false"
							>{#if x.refCode}<span class="au-ref" data-testid="evidence-ref">{x.refCode}</span>
							{/if}{x.text}</a
						>
						<span class="au-muted">
							{x.requirementRefs.join(', ') || 'No requirement'}{x.internalSources.length
								? ` · tests ${x.internalSources.map((s) => (s.where ? `${s.ref} (${s.where})` : s.ref)).join(', ')}`
								: ''}{links.length
								? ` · linked: ${links.map((l) => `${l.artifactTitle} (${where(l.locator)}${l.status === 'proposed' ? ', proposed' : ''})`).join('; ')}`
								: ''}{x.status === 'promised'
								? ` · promised${x.promisedBy ? ` by ${x.promisedBy}` : ''}${x.promisedDue ? `, due ${x.promisedDue}` : ''}`
								: ''}{x.status === 'missing' && x.closedReason
								? ` · will not be provided: ${x.closedReason}`
								: ''}
						</span>
						<span class="au-crit au-crit--{x.criticality}"
							>{x.criticality.charAt(0).toUpperCase() + x.criticality.slice(1)} criticality</span
						>
						{#each links.filter((l) => l.status === 'proposed') as l (l.id)}
							<span class="au-row au-wrap au-proposed-link" data-testid="proposed-link">
								{#if selectable.length > 1}
									<label class="au-check-row">
										<input
											type="checkbox"
											form="select-links"
											name="ids"
											value={l.id}
											bind:group={selectedLinks}
											aria-label="Select link {l.artifactTitle} to {x.text}"
										/>
										Select
									</label>
								{/if}
								<span class="au-badge au-badge--ai">Proposed</span>
								<span
									><a href="?item=artifact:{l.artifactId}" data-sveltekit-reset="false">{l.artifactTitle}</a>, {where(
										l.locator
									)} · {l.sufficiency === 'supports'
										? 'supports'
										: l.sufficiency === 'partial'
											? 'partly supports'
											: 'contradicts'}</span
								>
								{#if l.excerpt}<span class="au-muted au-proposed-link__excerpt">{l.excerpt}</span>{/if}
								<form method="POST" action="?/confirmLink" use:enhance={keep}>
									<input type="hidden" name="id" value={l.id} /><button
										class="au-btn au-btn--small au-btn--primary"
										type="submit"
										aria-label="Accept link {l.artifactTitle} to {x.text}">Accept</button
									>
								</form>
								<LinkEditor link={l} name="{l.artifactTitle} to {x.text}" />
								<form method="POST" action="?/removeLink" use:enhance={keep}>
									<input type="hidden" name="id" value={l.id} />
									<input type="hidden" name="proposed" value="true" />
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="submit"
										aria-label="Reject link {l.artifactTitle} to {x.text}">Reject</button
									>
								</form>
							</span>
						{/each}
						{#if promising === x.id}
							<form
								method="POST"
								action="?/status"
								class="au-row au-wrap"
								use:enhance={() =>
									async ({ update, result: r }) => {
										await update({ reset: false });
										if (r.type === 'success') promising = null;
									}}
							>
								<input type="hidden" name="id" value={x.id} />
								<input type="hidden" name="base_version" value={x.version} />
								<input type="hidden" name="status" value="promised" />
								<span class="au-field"
									><label for="pby-{x.id}">Promised by</label><input
										id="pby-{x.id}"
										name="promised_by"
										defaultValue={x.promisedBy ?? ''}
									/></span
								>
								<span class="au-field"
									><label for="pdue-{x.id}">Due</label><input
										id="pdue-{x.id}"
										name="promised_due"
										type="date"
										defaultValue={x.promisedDue ?? ''}
									/></span
								>
								<button class="au-btn au-btn--small au-btn--primary" type="submit">Save promise</button>
							</form>
						{/if}
						{#if closing === x.id}
							<form
								method="POST"
								action="?/status"
								class="au-row au-wrap"
								data-testid="close-form"
								use:enhance={() =>
									async ({ update, result: r }) => {
										await update({ reset: false });
										if (r.type === 'success') closing = null;
									}}
							>
								<input type="hidden" name="id" value={x.id} />
								<input type="hidden" name="base_version" value={x.version} />
								<input type="hidden" name="status" value="missing" />
								<span class="au-field au-grow"
									><label for="why-{x.id}">Why it will not be provided</label><input
										id="why-{x.id}"
										name="closed_reason"
										required
									/></span
								>
								<button class="au-btn au-btn--small au-btn--primary" type="submit">Close it</button>
								<button
									class="au-btn au-btn--small au-btn--ghost"
									type="button"
									onclick={() => (closing = null)}>Cancel</button
								>
							</form>
						{/if}
						{#if x.rewrite}
							{@const p = x.rewrite}
							<span class="au-rewrite" data-testid="rewrite-proposal">
								<span class="au-row au-wrap">
									{#if p.action === 'status' && selectable.length > 1}
										<label class="au-check-row">
											<input
												type="checkbox"
												form="select-links"
												name="ids"
												value="item:{x.id}"
												bind:group={selectedLinks}
												aria-label="Select the proposed status of {x.text}"
											/>
											Select
										</label>
									{/if}
									<span class="au-badge au-badge--ai">Proposed by AI</span>
									<strong
										>{p.action === 'status'
											? (statusLabel.get(p.status!) ?? p.status)
											: p.action === 'not_needed'
												? 'Not needed'
												: 'Reworded'}</strong
									>
								</span>
								<span>{p.explanation}</span>
								{#if p.action === 'rewrite'}
									<dl class="au-rewrite__changes">
										{#if p.text}<dt>Text</dt>
											<dd>{p.text}</dd>{/if}
										{#if p.kind}<dt>Kind</dt>
											<dd>{KIND_NAMES[p.kind] ?? p.kind}</dd>{/if}
										{#if p.requirement_ids}<dt>Requirements</dt>
											<dd>{refs(p.requirement_ids)}</dd>{/if}
										{#if p.internal_ids}<dt>Internal requirements</dt>
											<dd>{refs(p.internal_ids)}</dd>{/if}
									</dl>
								{:else if p.note}
									<span class="au-muted">Note to keep: {p.note}</span>
								{/if}
								<span class="au-row au-wrap">
									<form method="POST" action="?/acceptRewrite" use:enhance={keep}>
										<input type="hidden" name="id" value={x.id} />
										<button
											class="au-btn au-btn--small au-btn--primary"
											type="submit"
											aria-label="Accept the proposal for {x.text}">Accept</button
										>
									</form>
									<form method="POST" action="?/rejectRewrite" use:enhance={keep}>
										<input type="hidden" name="id" value={x.id} />
										<button
											class="au-btn au-btn--small au-btn--ghost"
											type="submit"
											aria-label="Reject the proposal for {x.text}">Reject</button
										>
									</form>
								</span>
							</span>
						{/if}
						{#if discarding === x.id}
							{@const preview = data.notNeeded[x.id]}
							<form
								method="POST"
								action="?/notNeeded"
								class="au-stack au-not-needed"
								data-testid="not-needed-form"
								use:enhance={() =>
									async ({ update, result: r }) => {
										await update({ reset: false });
										if (r.type === 'success') discarding = null;
									}}
							>
								<input type="hidden" name="id" value={x.id} />
								<span class="au-field"
									><label for="nn-reason-{x.id}">Why it is not needed (optional)</label><input
										id="nn-reason-{x.id}"
										name="reason"
									/></span
								>
								<label class="au-check-row"
									><input type="checkbox" name="add_note" bind:checked={withNote} /> Add a note to this event</label
								>
								{#if withNote}
									<span class="au-field"
										><label for="nn-note-{x.id}">Note to add</label><textarea
											id="nn-note-{x.id}"
											name="note"
											rows="3">{x.text}</textarea
										></span
									>
								{/if}
								{#if preview?.links || preview?.uncovered.length}
									<p class="au-muted" data-testid="not-needed-warning">
										{#if preview.links}Its {preview.links === 1
												? 'document link goes'
												: `${preview.links} document links go`} with it.{/if}
										{#if preview.uncovered.length}{preview.uncovered.join(', ')}
											{preview.uncovered.length === 1 ? 'then has' : 'then have'} no other planned evidence.{/if}
									</p>
								{/if}
								<span class="au-row au-wrap">
									<button class="au-btn au-btn--small au-btn--danger" type="submit">Mark not needed</button>
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="button"
										onclick={() => (discarding = null)}>Cancel</button
									>
								</span>
							</form>
						{:else}
							<span class="au-row au-wrap au-evidence__actions">
								<AiAction
									action="clarify_evidence"
									label="Clarify with AI"
									context={{ evidence_item_id: x.id }}
								/>
								<button
									class="au-btn au-btn--small au-btn--ghost"
									type="button"
									aria-label="Not needed: {x.text}"
									onclick={() => {
										discarding = x.id;
										withNote = false;
									}}>Not needed</button
								>
							</span>
						{/if}
					</span>
					<span class="au-stack au-evidence__state">
						<span class="au-badge {STATUS_TONE[x.status]}">{statusLabel.get(x.status)}</span>
						<form method="POST" action="?/status" use:enhance={keep}>
							<input type="hidden" name="id" value={x.id} />
							<input type="hidden" name="base_version" value={x.version} />
							<input type="hidden" name="promised_by" value={x.promisedBy ?? ''} />
							<input type="hidden" name="promised_due" value={x.promisedDue ?? ''} />
							<label class="au-visually-hidden" for="st-{x.id}">Status of {x.text}</label>
							<select
								id="st-{x.id}"
								name="status"
								value={x.status}
								onchange={(e) => {
									// Will not be provided asks for the reason first (#193).
									if (e.currentTarget.value === 'missing') {
										closing = x.id;
										e.currentTarget.value = x.status;
										return;
									}
									if (e.currentTarget.value === 'promised') promising = x.id;
									e.currentTarget.form?.requestSubmit();
								}}
							>
								{#each data.statuses as [v, l] (v)}<option value={v} selected={x.status === v}>{l}</option
									>{/each}
							</select>
							<button class="au-visually-hidden" type="submit">Save status</button>
						</form>
					</span>
				</li>
			{/snippet}
			{#if toObtain.length || !received.length}
				{#if received.length}<h4 class="au-section__title">To obtain at this event</h4>{/if}
				<ul class="au-list au-evidence-rows" aria-label="Planned evidence">
					{#each toObtain as x (x.id)}
						{@render evidenceRow(x)}
					{/each}
				</ul>
			{/if}
			{#if received.length}
				<details class="au-received" data-testid="already-received" open={toObtain.length === 0}>
					<summary>Already received ({received.length})</summary>
					<ul class="au-list au-evidence-rows" aria-label="Already received">
						{#each received as x (x.id)}
							{@render evidenceRow(x)}
						{/each}
					</ul>
				</details>
			{/if}
		</section>

		<section class="au-section au-event__notes" aria-labelledby="notes-title">
			<h3 class="au-section__title" id="notes-title">Notes</h3>
			{#if data.notes.length}
				<ol class="au-list" aria-label="Notes">
					{#each data.notes as n (n.id)}
						<li class="au-note" data-testid="note" data-closed={n.resolution ?? undefined}>
							<span class="au-note__time">{offset(n.at)}</span>
							{#if editingNote === n.id}
								<form
									method="POST"
									action="?/editNote"
									class="au-stack au-note__body"
									data-testid="edit-note"
									use:enhance={() =>
										async ({ update, result: r }) => {
											await update({ reset: false });
											if (r.type === 'success') editingNote = null;
										}}
								>
									<input type="hidden" name="id" value={n.id} />
									<input type="hidden" name="base_version" value={n.version} />
									<span class="au-field"
										><label for="en-text-{n.id}">Note text</label><textarea
											id="en-text-{n.id}"
											name="text"
											rows="3"
											required>{n.text}</textarea
										></span
									>
									<span class="au-field"
										><label for="en-type-{n.id}">Type</label><select
											id="en-type-{n.id}"
											name="type"
											bind:value={editType}
											><option value="note">Note</option><option value="promise">Promise</option><option
												value="issue">Suspected issue</option
											></select
										></span
									>
									{#if editType === 'promise'}
										<span class="au-row au-wrap">
											<span class="au-field"
												><label for="en-by-{n.id}">Promised by</label><input
													id="en-by-{n.id}"
													name="promised_by"
												/></span
											>
											<span class="au-field"
												><label for="en-due-{n.id}">Due</label><input
													id="en-due-{n.id}"
													name="due"
													type="date"
												/></span
											>
										</span>
									{/if}
									<span class="au-row au-wrap">
										<button class="au-btn au-btn--small au-btn--primary" type="submit">Save note</button>
										<button
											class="au-btn au-btn--small au-btn--ghost"
											type="button"
											onclick={() => (editingNote = null)}>Cancel</button
										>
									</span>
								</form>
							{:else}
								<span class="au-note__body">
									<span class="au-row au-wrap">
										{#if n.type !== 'note'}<span
												class="au-badge {n.type === 'issue' ? 'au-badge--danger' : 'au-badge--warn'}"
												>{n.type === 'issue' ? 'Suspected issue' : 'Promise'}</span
											>{/if}
										{#if n.resolution}<span class="au-badge au-badge--ok" data-testid="note-closed"
												>{RESOLUTION[n.resolution]}</span
											>{/if}
										<!-- Written by AI (#127): its lines read apart from the auditor's own. -->
										{#if n.writtenBy}<span class="au-badge au-badge--ai" title="Written by {n.writtenBy}"
												>AI</span
											>{/if}
									</span>
									<span class:au-note__text--closed={!!n.resolution}>{n.text}</span>
									{#if n.mentions.length}<span class="au-muted"
											>{n.mentions.map((m) => m.label).join(' · ')}</span
										>{/if}
									<!-- Images pasted into the note (#124), opening in the item sheet. -->
									{#if n.mentions.some((m) => m.type === 'artifact' && imageIds.has(m.id))}
										<span class="au-row au-wrap au-note__images">
											{#each n.mentions.filter((m) => m.type === 'artifact' && imageIds.has(m.id)) as m (m.id)}
												<a href="?item=artifact:{m.id}" data-sveltekit-reset="false" title={m.label}
													><img src="{base}/documents/{m.id}/file" alt={m.label} loading="lazy" /></a
												>
											{/each}
										</span>
									{/if}
									{#if n.resolution}<span class="au-note__meta"
											>{RESOLUTION[n.resolution]}{n.resolutionReason
												? `: ${n.resolutionReason}`
												: ''}{n.resolvedBy ? ` · ${n.resolvedBy}` : ''}</span
										>{/if}
									{#if closingNote?.id === n.id}
										{@const c = closingNote}
										<form
											method="POST"
											action="?/closeNote"
											class="au-row au-wrap"
											data-testid="close-note"
											use:enhance={() =>
												async ({ update, result: r }) => {
													await update({ reset: false });
													if (r.type === 'success') closingNote = null;
												}}
										>
											<input type="hidden" name="id" value={n.id} />
											<input type="hidden" name="resolution" value={c.resolution} />
											<span class="au-field"
												><label for="cn-reason-{n.id}"
													>{c.resolution === 'false_positive'
														? 'Why it is a false positive'
														: 'Reason (optional)'}</label
												><input
													id="cn-reason-{n.id}"
													name="reason"
													required={c.resolution === 'false_positive'}
												/></span
											>
											<button class="au-btn au-btn--small au-btn--primary" type="submit"
												>{c.resolution === 'false_positive'
													? 'Mark false positive'
													: c.resolution === 'fulfilled'
														? 'Mark fulfilled'
														: 'Withdraw promise'}</button
											>
											<button
												class="au-btn au-btn--small au-btn--ghost"
												type="button"
												onclick={() => (closingNote = null)}>Cancel</button
											>
										</form>
									{/if}
								</span>
							{/if}
							<span class="au-row au-wrap au-note__actions">
								{#if editingNote !== n.id}
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="button"
										aria-label="Edit note {n.text}"
										onclick={() => {
											editingNote = n.id;
											editType = n.type;
											closingNote = null;
										}}>Edit</button
									>
								{/if}
								{#if n.resolution}
									<form method="POST" action="?/reopenNote" use:enhance={keep}>
										<input type="hidden" name="id" value={n.id} />
										<button
											class="au-btn au-btn--small au-btn--ghost"
											type="submit"
											aria-label="Reopen note {n.text}">Reopen</button
										>
									</form>
								{:else if n.type === 'issue'}
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="button"
										aria-label="Mark false positive: {n.text}"
										onclick={() => (closingNote = { id: n.id, resolution: 'false_positive' })}
										>False positive</button
									>
								{:else if n.type === 'promise'}
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="button"
										aria-label="Mark fulfilled: {n.text}"
										onclick={() => (closingNote = { id: n.id, resolution: 'fulfilled' })}>Fulfilled</button
									>
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="button"
										aria-label="Withdraw promise: {n.text}"
										onclick={() => (closingNote = { id: n.id, resolution: 'withdrawn' })}>Withdraw</button
									>
								{/if}
								<form method="POST" action="?/removeNote" use:enhance={keep}>
									<input type="hidden" name="id" value={n.id} />
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="submit"
										aria-label="Remove note {n.text}">Remove</button
									>
								</form>
							</span>
						</li>
					{/each}
				</ol>
			{/if}
			<NoteComposer
				options={data.mentions}
				error={result?.values?.action === 'note' ? result.message : null}
			/>
		</section>
	</div>

	<section class="au-section" aria-labelledby="files-title">
		<h3 class="au-section__title" id="files-title">Files, photos and transcripts</h3>
		<form
			method="POST"
			action="?/capture"
			enctype="multipart/form-data"
			class="au-row au-wrap"
			use:enhance={() =>
				async ({ update }) =>
					update()}
		>
			<label class="au-btn">
				Add files
				<input
					class="au-visually-hidden"
					type="file"
					name="files"
					multiple
					onchange={(e) => e.currentTarget.form?.requestSubmit()}
				/>
			</label>
			<label class="au-btn">
				Take photo
				<input
					class="au-visually-hidden"
					type="file"
					name="files"
					accept="image/*"
					capture="environment"
					onchange={(e) => e.currentTarget.form?.requestSubmit()}
				/>
			</label>
			<button class="au-visually-hidden" type="submit">Upload</button>
		</form>
		<!-- Any file captured here (#139): images described, documents recognised, new procedures' internal
		     requirements extracted with follow-up evidence drafted, and links proposed. -->
		{#if data.artifacts.some((a) => a.state === 'received')}
			<div class="au-stack">
				<span class="au-field"
					><label for="followup-event">Plan follow-up evidence at</label><select
						id="followup-event"
						bind:value={followup}
						><option value="">A "Follow-up" event (AI drafts it if there is none)</option
						>{#each data.otherEvents as o (o.id)}<option value={o.id}
								>{o.title}{o.date ? ` · ${o.date}` : ''}</option
							>{/each}</select
					></span
				>
				<AiAction
					action="process_files"
					label="Process uploaded files"
					context={{ event_id: data.event.id, followup_event_id: followup || undefined }}
					hint={`Reads the files captured here: ${data.imagesToDescribe ? `describes ${data.imagesToDescribe} ${data.imagesToDescribe === 1 ? 'image' : 'images'}, ` : ''}recognises documents, takes internal requirements from new procedures and policies with follow-up evidence to test them, and proposes links to this event's planned evidence.`}
				/>
			</div>
		{/if}
		<ul class="au-list" aria-label="Event artifacts">
			{#each data.artifacts as a (a.id)}
				{@const links = data.links.filter((l) => l.artifactId === a.id)}
				<li class="au-item" data-testid="artifact-{a.filename ?? a.title}">
					<div class="au-row au-between au-wrap">
						<a class="au-titlelink" href="?item=artifact:{a.id}" data-sveltekit-reset="false"
							>{#if a.registerCode}<span class="au-ref">{a.registerCode}</span>
							{/if}<strong>{a.title}</strong></a
						>
						<span class="au-muted"
							>{a.state === 'mentioned' ? 'Mentioned, not received' : (a.kind ?? 'File')}</span
						>
					</div>
					{#if a.description}<p class="au-muted au-clamp" data-testid="image-description">
							{a.description}
						</p>{/if}
					{#each links as l (l.id)}
						<div class="au-row au-between au-wrap" data-testid="link">
							<span>
								<span
									class="au-badge {l.status === 'proposed'
										? 'au-badge--ai'
										: l.sufficiency === 'contradicts'
											? 'au-badge--danger'
											: l.sufficiency === 'partial'
												? 'au-badge--warn'
												: 'au-badge--ok'}"
									>{l.status === 'proposed' ? 'Proposed: ' : ''}{l.sufficiency === 'supports'
										? 'Supports'
										: l.sufficiency === 'partial'
											? 'Partly supports'
											: 'Contradicts'}</span
								>
								{l.evidenceText}, {where(l.locator)}
							</span>
							<span class="au-row">
								{#if l.status === 'proposed'}
									<form method="POST" action="?/confirmLink" use:enhance={keep}>
										<input type="hidden" name="id" value={l.id} /><button
											class="au-btn au-btn--small au-btn--primary"
											type="submit"
											aria-label="Accept link to {l.evidenceText}">Accept</button
										>
									</form>
								{/if}
								<LinkEditor link={l} name="{l.artifactTitle} to {l.evidenceText}" />
								<form method="POST" action="?/removeLink" use:enhance={keep}>
									<input type="hidden" name="id" value={l.id} />
									<input type="hidden" name="proposed" value={l.status === 'proposed'} />
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="submit"
										aria-label="{l.status === 'proposed' ? 'Reject' : 'Remove'} link to {l.evidenceText}"
										>{l.status === 'proposed' ? 'Reject' : 'Remove'}</button
									>
								</form>
							</span>
						</div>
					{/each}
					{#if data.earlier[a.id]}<NewVersionOffer
							artifactId={a.id}
							name={a.title}
							earlier={data.earlier[a.id]!}
						/>{/if}
					{#if a.state === 'received' && data.evidence.length}
						<ArtifactLinker artifactId={a.id} picker={data.picker} eventId={ev.id} />
					{:else if a.state === 'mentioned'}
						<ReceiveMentioned artifactId={a.id} title={a.title} received={data.received} />
					{/if}
				</li>
			{:else}
				<li class="au-muted">
					Nothing captured yet. Transcripts can also arrive through Claude (register_artifact).
				</li>
			{/each}
		</ul>
	</section>
	<section class="au-section" aria-labelledby="report-title">
		<h3 class="au-section__title" id="report-title">Post-event report</h3>
		<p class="au-muted">
			For the attendees: what was received, what is outstanding and what was agreed. No suspected issues,
			sufficiency or criticality.
		</p>
		<form method="POST" action="?/report" class="au-row au-wrap" use:enhance={keep}>
			<button class="au-btn" type="submit" name="format" value="docx">Export report as DOCX</button>
			<button class="au-btn" type="submit" name="format" value="pdf">Export report as PDF</button>
		</form>
		{#if result?.exported}<a
				class="au-btn au-btn--small"
				href="{base}/documents/{result.exported.id}/file"
				download
				data-testid="download-report">Download {result.exported.filename}</a
			>{/if}
		<details class="au-item">
			<summary>Preview</summary>
			<article class="au-doc" data-testid="report-preview">
				<!-- eslint-disable-next-line svelte/no-at-html-tags -->
				{@html data.report.html}
			</article>
		</details>
	</section>
</div>
