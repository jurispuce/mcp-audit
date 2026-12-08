<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import LinkEditor from '#lib/components/run/LinkEditor.svelte';
	import AiAction from '#lib/components/ai/AiAction.svelte';
	import NoteComposer from '#lib/components/run/NoteComposer.svelte';

	/** Run, Evidence (#132): all planned evidence across events, filterable; the filter lives in the address. */
	let { data, form } = $props();
	const base = $derived(`/e/${data.engagement.id}`);
	const f = $derived(data.filter);
	const STATUS_TONE: Record<string, string> = {
		received: 'au-badge--ok',
		partial: 'au-badge--warn',
		promised: 'au-badge--warn',
		missing: 'au-badge--danger',
		planned: ''
	};
	const statusLabel = $derived(new Map(data.statuses));
	// Close what will not be provided (#193): the selected items, and the one whose reason is being written.
	const expected = (status: string) => status === 'planned' || status === 'promised';
	const openRows = $derived(data.rows.filter((r) => expected(r.item.status) && !r.item.proposed));
	let chosen = $state<string[]>([]);
	let closing = $state<string | null>(null);
	// Add evidence on a row (#198): the row whose form is open, and whether AI is there to judge it.
	let adding = $state<string | null>(null);
	// The row whose evidence AI was last asked to check: its run and summary stay shown after it ends.
	let checked = $state<string | null>(null);
	type Ai = {
		allowed: boolean;
		available: boolean;
		running: { action: string; context: Record<string, string> }[];
	};
	const ai = $derived(page.data.ai as Ai | undefined);
	const aiOn = $derived(!!ai?.allowed && !!ai?.available);
	const checking = (id: string) =>
		!!ai?.running.some((j) => j.action === 'assess_evidence' && j.context.evidence_item_id === id);
	const filtered = $derived(
		!!(f.status || f.event || f.requirement || f.criticality || f.kind || f.proposals || f.q)
	);
	const keep =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
	// Actions keep the filter in the address, so the list stays filtered after a change.
	const act = (name: string) => {
		const kept = page.url.search
			.slice(1)
			.split('&')
			.filter((p) => p && !p.startsWith('/'))
			.join('&');
		return `?${kept ? `${kept}&` : ''}/${name}`;
	};
	const where = (sufficiency: string) =>
		sufficiency === 'partial'
			? 'partly supports'
			: sufficiency === 'contradicts'
				? 'contradicts'
				: 'supports';
</script>

<svelte:head><title>Evidence · Run · {page.data.instance}</title></svelte:head>

<FormMessage form={form ?? null} />

<!-- GET form: the filter is kept in the address, so a filtered view can be shared. -->
<details class="au-filters" open={filtered}>
	<summary class="au-btn au-btn--small">Filter{filtered ? ' (on)' : ''}</summary>
	<form method="GET" class="au-row au-wrap au-filters__form" data-sveltekit-keepfocus>
		<span class="au-field"
			><label for="ev-q">Search planned evidence</label><input
				id="ev-q"
				name="q"
				type="search"
				value={f.q ?? ''}
				placeholder="EV code, text, requirement or INT code"
			/></span
		>
		<span class="au-field"
			><label for="ev-status">Status</label><select id="ev-status" name="status"
				><option value="">Any</option><option value="open" selected={f.status === 'open'}
					>Open (not received)</option
				><option value="waiting" selected={f.status === 'waiting'}
					>Still expected (planned or promised)</option
				>{#each data.statuses as [v, l] (v)}<option value={v} selected={f.status === v}>{l}</option
					>{/each}</select
			></span
		>
		<span class="au-field"
			><label for="ev-event">Event</label><select id="ev-event" name="event"
				><option value="">Any</option>{#each data.events as ev (ev.id)}<option
						value={ev.id}
						selected={f.event === ev.id}>{ev.title}{ev.date ? ` · ${ev.date}` : ''}</option
					>{/each}</select
			></span
		>
		<span class="au-field"
			><label for="ev-req">Requirement</label><select id="ev-req" name="requirement"
				><option value="">Any</option>{#each data.requirements as r (r.id)}<option
						value={r.id}
						selected={f.requirement === r.id}>{r.ref}</option
					>{/each}</select
			></span
		>
		<span class="au-field"
			><label for="ev-crit">Criticality</label><select id="ev-crit" name="criticality"
				><option value="">Any</option>{#each data.criticalities as [v, l] (v)}<option
						value={v}
						selected={f.criticality === v}>{l}</option
					>{/each}</select
			></span
		>
		<span class="au-field"
			><label for="ev-kind">Kind</label><select id="ev-kind" name="kind"
				><option value="">Any</option>{#each data.kinds as [v, l] (v)}<option
						value={v}
						selected={f.kind === v}>{l}</option
					>{/each}</select
			></span
		>
		<span class="au-field"
			><label for="ev-sort">Order</label><select id="ev-sort" name="sort"
				><option value="open" selected={f.sort === 'open'}>Open first</option><option
					value="event"
					selected={f.sort === 'event'}>By event</option
				><option value="ref" selected={f.sort === 'ref'}>By EV code</option></select
			></span
		>
		<label class="au-check-row"
			><input type="checkbox" name="proposals" value="1" checked={f.proposals} /> Proposal waiting</label
		>
		<span class="au-row">
			<button class="au-btn au-btn--small au-btn--primary" type="submit">Show</button>
			{#if filtered}<a class="au-btn au-btn--small au-btn--ghost" href="{base}/run/evidence">Clear</a>{/if}
		</span>
	</form>
</details>

<p class="au-row au-wrap au-evcounts" data-testid="evidence-counts">
	<span>{data.rows.length} of {data.total}</span>
	{#each data.statuses as [v, l] (v)}<span class="au-badge {STATUS_TONE[v]}">{l}: {data.counts[v] ?? 0}</span
		>{/each}
</p>

{#if openRows.length}
	<section class="au-item" aria-labelledby="close-title" data-testid="close-evidence">
		<h2 class="au-section__title" id="close-title">Close what will not be provided</h2>
		<p class="au-muted">
			Select the evidence the auditee will not provide. It is no longer expected, keeps the reason, and can be
			recorded as a limitation that the Not verified findings on its requirements name.
		</p>
		<AiAction
			action="suggest_closure"
			label="Suggest which to close"
			hint="Reads the event notes and proposes Will not be provided, with the reason, where the auditee said it will not come. You accept each one."
		/>
		<form
			id="close-selected"
			method="POST"
			action={act('close')}
			class="au-form"
			use:enhance={() =>
				async ({ update, result: r }) => {
					await update({ reset: r.type === 'success' });
					if (r.type === 'success') chosen = [];
				}}
		>
			<span class="au-field au-wide"
				><label for="close-reason">Why it will not be provided</label><input
					id="close-reason"
					name="reason"
					required
				/></span
			>
			<span class="au-field"
				><label for="close-limitation">Record it as</label><select id="close-limitation" name="limitation"
					><option value="new">A new limitation</option><option value="none">No limitation</option
					>{#each data.limitations as l (l.id)}<option value={l.id}
							>{l.refCode} {l.text.length > 70 ? `${l.text.slice(0, 70)}…` : l.text}</option
						>{/each}</select
				></span
			>
			<span class="au-row au-wrap au-wide">
				<button class="au-btn au-btn--primary" type="submit" disabled={!chosen.length}
					>Close {chosen.length || ''} as will not be provided</button
				>
				<button
					class="au-btn au-btn--small au-btn--ghost"
					type="button"
					onclick={() => (chosen = openRows.map((r) => r.item.id))}
					>Select all {openRows.length} listed</button
				>
			</span>
		</form>
	</section>
{/if}

{#if data.rows.length === 0}
	<div class="au-empty">
		{data.total
			? 'No planned evidence matches the filter.'
			: 'No planned evidence yet. Plan it on Plan, Events.'}
	</div>
{:else}
	<ul class="au-list au-evidence-rows" aria-label="All planned evidence">
		{#each data.rows as r (r.item.id)}
			{@const x = r.item}
			<li class="au-evidence" data-testid="register-{x.refCode}" data-status={x.status}>
				<!-- The row's first column (#193): the box to select it for closing, when it is still expected. -->
				<span class="au-evidence__pick">
					{#if expected(x.status) && !x.proposed}<input
							type="checkbox"
							form="close-selected"
							name="ids"
							value={x.id}
							bind:group={chosen}
							aria-label="Select {x.refCode} to close"
						/>{/if}
				</span>
				<span class="au-evidence__text">
					<a class="au-titlelink" href="?item=evidence_item:{x.id}" data-sveltekit-reset="false"
						><span class="au-ref">{x.refCode}</span> {x.text}</a
					>
					<span class="au-muted"
						><a href="{base}/run/events/{r.event.id}">{r.event.title}</a>{r.event.date
							? ` · ${r.event.date}`
							: ''} · {x.requirementRefs.join(', ') || 'No requirement'}{x.internalSources.length
							? ` · tests ${x.internalSources.map((s) => (s.where ? `${s.ref} (${s.where})` : s.ref)).join(', ')}`
							: ''}{x.status === 'promised'
							? ` · promised${x.promisedBy ? ` by ${x.promisedBy}` : ''}${x.promisedDue ? `, due ${x.promisedDue}` : ''}`
							: ''}{x.status === 'missing' && x.closedReason
							? ` · will not be provided: ${x.closedReason}`
							: ''}</span
					>
					{#if closing === x.id}
						<form
							method="POST"
							action={act('status')}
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
					<span class="au-crit au-crit--{x.criticality}"
						>{x.criticality.charAt(0).toUpperCase() + x.criticality.slice(1)} criticality</span
					>
					{#each r.links as l (l.id)}
						<span class="au-row au-wrap" data-testid="register-link">
							{#if l.status === 'proposed'}<span class="au-badge au-badge--ai">Proposed</span>{/if}
							<a href="?item=artifact:{l.artifactId}" data-sveltekit-reset="false">{l.title}</a>
							<span class="au-muted">{where(l.sufficiency)}</span>
							<LinkEditor link={l} name="{l.title} to {x.refCode}" action={act('editLink')} />
							{#if l.status === 'proposed'}
								<form method="POST" action={act('confirmLink')} use:enhance={keep}>
									<input type="hidden" name="id" value={l.id} />
									<button
										class="au-btn au-btn--small au-btn--primary"
										type="submit"
										aria-label="Accept link {l.title} to {x.refCode}">Accept</button
									>
								</form>
								<form method="POST" action={act('removeLink')} use:enhance={keep}>
									<input type="hidden" name="id" value={l.id} />
									<input type="hidden" name="proposed" value="true" />
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="submit"
										aria-label="Reject link {l.title} to {x.refCode}">Reject</button
									>
								</form>
							{/if}
						</span>
					{/each}
					{#if x.rewrite}
						<span class="au-rewrite" data-testid="register-proposal">
							<span class="au-row au-wrap"
								><span class="au-badge au-badge--ai">Proposed by AI</span>
								<strong
									>{x.rewrite.action === 'status'
										? statusLabel.get(x.rewrite.status ?? '')
										: x.rewrite.action === 'not_needed'
											? 'Not needed'
											: `Reworded${x.rewrite.text ? `: ${x.rewrite.text}` : ''}`}</strong
								></span
							>
							<span>{x.rewrite.explanation}</span>
							<span class="au-row au-wrap">
								<form method="POST" action={act('acceptRewrite')} use:enhance={keep}>
									<input type="hidden" name="id" value={x.id} />
									<button
										class="au-btn au-btn--small au-btn--primary"
										type="submit"
										aria-label="Accept the proposal for {x.refCode}">Accept</button
									>
								</form>
								<form method="POST" action={act('rejectRewrite')} use:enhance={keep}>
									<input type="hidden" name="id" value={x.id} />
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="submit"
										aria-label="Reject the proposal for {x.refCode}">Reject</button
									>
								</form>
							</span>
						</span>
					{/if}
					{#if checking(x.id) || checked === x.id}
						<!-- Follows the run AI started when the evidence was added (#198). -->
						<AiAction
							action="assess_evidence"
							label="Check the evidence with AI"
							testid="ai-assess-{x.refCode}"
							context={{ evidence_item_id: x.id }}
						/>
					{/if}
					{#if adding === x.id}
						<form
							method="POST"
							action={act('addEvidence')}
							enctype="multipart/form-data"
							class="au-form"
							data-testid="add-evidence-{x.refCode}"
							use:enhance={() =>
								async ({ update, result: r }) => {
									await update({ reset: r.type === 'success' });
									if (r.type === 'success') {
										adding = null;
										checked = x.id;
									}
								}}
						>
							<input type="hidden" name="id" value={x.id} />
							<div class="au-wide">
								<NoteComposer options={data.mentions} embedded id="ie-note-{x.id}" />
							</div>
							<div class="au-field au-wide">
								<label for="ie-files-{x.id}">Files</label>
								<input id="ie-files-{x.id}" name="files" type="file" multiple />
							</div>
							<div class="au-field">
								<label for="ie-how-{x.id}">How well it shows {x.refCode}</label>
								<select id="ie-how-{x.id}" name="sufficiency" value={aiOn ? 'ai' : 'supports'}>
									{#if aiOn}<option value="ai">Let AI judge it</option>{/if}
									<option value="supports">Supports it</option>
									<option value="partial">Partly supports it</option>
									<option value="contradicts">Contradicts it</option>
								</select>
							</div>
							<span class="au-row au-wrap au-wide">
								<button class="au-btn au-btn--small au-btn--primary" type="submit">Add as evidence</button>
								<button
									class="au-btn au-btn--small au-btn--ghost"
									type="button"
									onclick={() => (adding = null)}>Cancel</button
								>
							</span>
						</form>
					{:else}
						<span class="au-row au-wrap">
							<button
								class="au-btn au-btn--small"
								type="button"
								aria-label="Add evidence for {x.refCode}"
								onclick={() => (adding = x.id)}>Add evidence</button
							>
						</span>
					{/if}
				</span>
				<span class="au-stack au-evidence__state">
					<span class="au-badge {STATUS_TONE[x.status]}">{statusLabel.get(x.status)}</span>
					<form method="POST" action={act('status')} use:enhance={keep}>
						<input type="hidden" name="id" value={x.id} />
						<input type="hidden" name="base_version" value={x.version} />
						<label class="au-visually-hidden" for="rs-{x.id}">Status of {x.refCode}</label>
						<select
							id="rs-{x.id}"
							name="status"
							value={x.status}
							onchange={(e) => {
								// Will not be provided asks for the reason first (#193).
								if (e.currentTarget.value === 'missing') {
									closing = x.id;
									e.currentTarget.value = x.status;
									return;
								}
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
		{/each}
	</ul>
{/if}
