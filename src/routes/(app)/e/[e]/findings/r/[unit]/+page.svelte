<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import AiAction from '#lib/components/ai/AiAction.svelte';
	import AddEvidencePanel from '#lib/components/findings/AddEvidencePanel.svelte';
	import FindingCard from '#lib/components/findings/FindingCard.svelte';
	import RedraftReview from '#lib/components/findings/RedraftReview.svelte';
	import FixPanel from '#lib/components/findings/FixPanel.svelte';
	import FixStrip from '#lib/components/findings/FixStrip.svelte';
	import { fixesOf, type Mode } from '#lib/components/findings/requirement-fixes.ts';
	import { readListMemory, type ListMemory } from '#lib/components/findings/requirement-list.ts';
	import SearchPick from '#lib/components/SearchPick.svelte';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import { enhance } from '$app/forms';
	import Icon from '#lib/components/Icon.svelte';
	import type { IconName } from '#lib/components/icons.ts';

	/**
	 * One requirement as a page (#212): opened from its name on Conclusions. Back returns to the list as it
	 * was; previous and next step through the list's own rows.
	 */
	let { data, form } = $props();
	type FormError = { message?: string; fields?: Record<string, string>; values?: Record<string, string> };
	const base = $derived(`/e/${page.params.e}`);
	const card = $derived(data.card);
	const row = $derived(data.row);
	const f = $derived(card.finding);
	const TONE: Record<string, string> = {
		ok: 'au-badge--ok',
		info: 'au-badge--info',
		warn: 'au-badge--warn',
		danger: 'au-badge--danger'
	};
	const name = $derived(
		data.multipleScopes && row.scopeId ? `${row.refCode} @ ${row.scopeName}` : row.refCode
	);

	// The list it was opened from, remembered by Conclusions in this browser tab.
	let memory = $state<ListMemory | null>(null);
	onMount(() => {
		memory = readListMemory();
	});
	const fromList = $derived(!!memory?.order.includes(row.unitId));
	const order = $derived(fromList ? memory!.order : data.order.map((x) => x.unitId));
	const at = $derived(order.indexOf(row.unitId));
	const refOf = (id: string) => data.order.find((x) => x.unitId === id);
	const prev = $derived(at > 0 ? refOf(order[at - 1]!) : undefined);
	const next = $derived(at >= 0 && at < order.length - 1 ? refOf(order[at + 1]!) : undefined);
	const listLabel = $derived(fromList && memory!.label ? memory!.label : 'All requirements');
	const back = $derived(`${base}/findings/conclusions?just=${row.unitId}`);

	// What came in after the approved version: notes newer than its approval.
	const since = $derived(
		f?.status === 'approved' && f.approvedAt
			? card.notes.filter((n) => String(n.at) > String(f.approvedAt)).length
			: 0
	);
	const openCount = $derived(row.openEvidence.length);

	let adding = $state(false);
	// The evidence of this requirement (#214): edit one, unlink one, link another.
	let editing = $state<string | null>(null);
	let providing = $state<string | null>(null);
	let closing = $state<string | null>(null);
	let evStatus = $state<Record<string, string>>({});
	type EvItem = (typeof card.evidence)[number];
	type EvMode = 'provide' | 'close' | 'edit';
	// The row's actions, drawn as the Fix it column draws them on Conclusions (#222).
	type EvFix = {
		icon: IconName;
		label: string;
		hint: string;
		preview: string;
		mode?: EvMode;
		ev?: boolean;
		submit?: string;
	};
	const EV_TONE: Record<string, string> = {
		received: 'au-badge--ok',
		partial: 'au-badge--info',
		promised: 'au-badge--info',
		missing: 'au-badge--warn'
	};
	const isOpen = (id: string, mode: EvMode) =>
		(mode === 'provide' ? providing : mode === 'close' ? closing : editing) === id;
	function toggleEv(id: string, mode: EvMode) {
		const was = isOpen(id, mode);
		providing = closing = editing = null;
		if (was) return;
		if (mode === 'provide') providing = id;
		else if (mode === 'close') closing = id;
		else editing = id;
	}
	function evFixes(x: EvItem): EvFix[] {
		const code = x.refCode ?? 'it';
		const open = x.status !== 'received';
		const shared = data.evidence[x.id]?.shared;
		const out: EvFix[] = [];
		if (open)
			out.push({
				icon: 'addfile',
				label: 'Provide it',
				hint: 'A document received late, or a note of what you saw or were told, answering this item.',
				preview: `${code}: Received`,
				mode: 'provide',
				ev: true
			});
		if (open && x.status !== 'missing')
			out.push({
				icon: 'nofile',
				label: 'Will not be provided',
				hint: 'Close it with the reason. Missing evidence means no reasonable assurance, never a non-conformity.',
				preview: `${code}: Will not be provided`,
				mode: 'close'
			});
		out.push({
			icon: 'pen',
			label: 'Edit',
			hint: 'What to obtain, its status, who promised it and by when.',
			preview: `${code}: a new version, history kept`,
			mode: 'edit'
		});
		out.push(
			open
				? {
						icon: 'unlink',
						label: `Not needed for ${row.refCode}`,
						hint: shared
							? 'Other requirements still use it: it is unlinked from this one only.'
							: 'Nothing else uses it: it is removed from the plan. History keeps it.',
						preview: shared ? `${code}: unlinked from ${row.refCode}` : `${code}: removed from the plan`,
						submit: '?/evidenceNotNeeded'
					}
				: {
						icon: 'unlink',
						label: `Unlink from ${row.refCode}`,
						hint: f?.evidenceItemIds.includes(x.id)
							? `${f.refCode ?? 'The finding'} relies on it; unlinking leaves the finding as it is.`
							: 'It stays received and linked to any other requirement.',
						preview: `${code}: no longer evidence for ${row.refCode}`,
						submit: '?/evidenceUnlink'
					}
		);
		return out;
	}
	let linkChosen = $state(false);
	let linkKey = $state(0);
	const statusLabel = (st: string) => data.statuses.find((x) => x.value === st)?.label ?? st;
	const keep =
		() =>
		async ({
			result,
			update
		}: {
			result: { type: string };
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			if (result.type === 'success') {
				linkChosen = false;
				linkKey++;
			}
		};
	let instructing = $state(false);
	let instructions = $state('');
	// The same fixes as the requirement's row on Conclusions, with the same icons and panels (#225).
	let fixMode = $state<Mode | null>(null);
	const fixes = $derived(fixesOf(row, name, base).filter((x) => x !== null));
	const picks = $derived(data.limitations.map((l) => ({ ...l, used: data.limitationUse[l.id] ?? 0 })));
	// Stepping to another requirement reuses this page: what was open for the last one closes (#220).
	let shownUnit = '';
	$effect.pre(() => {
		const id = row.unitId;
		if (id === shownUnit) return;
		shownUnit = id;
		adding = false;
		editing = null;
		providing = null;
		closing = null;
		evStatus = {};
		linkChosen = false;
		instructing = false;
		instructions = '';
		fixMode = null;
	});
</script>

<svelte:head><title>{row.refCode} {row.title} · Findings</title></svelte:head>

<!-- A fresh page for each requirement (#220): the last one's AI result, forms and instructions do not carry over. -->
{#key row.unitId}
	<div class="au-rq" data-testid="requirement-page">
		<div class="au-rq__top">
			<div class="au-row au-wrap">
				<a class="au-btn" href={back} data-testid="back-to-list">‹ Back to Conclusions</a>
				<nav aria-label="Breadcrumb" class="au-muted">
					<a href="{base}/findings/conclusions">Conclusions</a> · {listLabel} · {row.refCode}
				</nav>
			</div>
			{#if order.length > 1 && at >= 0}
				<div class="au-row" aria-label="Step through the list">
					{#if prev}<a
							class="au-btn au-rq__step"
							href="{base}/findings/r/{prev.unitId}"
							aria-label="Previous in the list: {prev.refCode}">‹</a
						>{:else}<span class="au-rq__step" aria-hidden="true"></span>{/if}
					<span class="au-muted">{at + 1} of {order.length}</span>
					{#if next}<a
							class="au-btn au-rq__step"
							href="{base}/findings/r/{next.unitId}"
							aria-label="Next in the list: {next.refCode}">›</a
						>{:else}<span class="au-rq__step" aria-hidden="true"></span>{/if}
				</div>
			{/if}
		</div>

		<FormMessage form={form as { message?: string; success?: string } | null} />

		<div class="au-rq__body">
			<nav class="au-rq__tree" aria-label="Clause {data.clause}">
				<span class="au-label">{row.sourceCode} · clause {data.clause}</span>
				<ul>
					{#each data.tree as n (n.unitId)}
						<li>
							<a
								class="au-rq__node"
								href="{base}/findings/r/{n.unitId}"
								aria-current={n.current ? 'page' : undefined}
								style="--depth: {n.depth}"
								><span><span class="au-ref">{n.refCode}</span> {n.title}</span>
								<span class="au-row au-wrap"
									><span class="au-badge {TONE[n.status.tone] ?? ''}">{n.status.label}</span>
									{#if n.revision}<span class="au-badge au-badge--ai">Redraft</span>{/if}</span
								></a
							>
						</li>
					{/each}
				</ul>
				{#if data.related.sameEvidence.length}
					<span class="au-label">Relies on the same evidence</span>
					<ul>
						{#each data.related.sameEvidence as u (u.unitId)}
							<li>
								<a class="au-rq__node" href="{base}/findings/r/{u.unitId}"
									><span><span class="au-ref">{u.refCode}</span> {u.title}</span>
									{#if u.finding?.refCode}<span class="au-muted">{u.finding.refCode}</span>{/if}</a
								>
							</li>
						{/each}
					</ul>
				{/if}
			</nav>

			<div class="au-rq__main">
				<header class="au-stack">
					<span class="au-ref"
						>{row.sourceCode} · {row.refCode}{data.related.children.length
							? ` · heading of ${data.related.children.map((c) => c.refCode).join(', ')}`
							: ''}{data.multipleScopes ? ` · ${row.scopeName}` : ''}</span
					>
					<h1 class="au-rq__title">{row.title}</h1>
					<div class="au-row au-wrap">
						<span class="au-badge {TONE[row.status.tone] ?? ''}" data-testid="rq-status"
							>{row.status.label}</span
						>
						{#if f}<span class="au-badge"
								>{f.refCode ?? 'Finding'} · {f.status}{f.approvedVersion
									? `, version ${f.approvedVersion}`
									: ''}</span
							>{/if}
						<span class="au-badge">Criticality {card.criticality}</span>
						{#if openCount}<span class="au-badge au-badge--warn">{openCount} evidence still open</span>{/if}
						{#if row.revision}<span class="au-badge au-badge--ai">Redraft waiting</span>{/if}
					</div>
					{#if fixes.length}
						<div class="au-rq__fixit" data-testid="rq-fixes">
							<span class="au-label">Fix it</span>
							<span class="au-rtr__fixes">
								<FixStrip
									{fixes}
									{name}
									unitId={row.unitId}
									idBase="rq-fix"
									openMode={fixMode}
									ontoggle={(m) => (fixMode = fixMode === m ? null : m)}
									ondone={() => (fixMode = null)}
								/>
							</span>
						</div>
					{/if}
					{#if data.otherScopes.length}
						<p class="au-muted">
							Also in:
							{#each data.otherScopes as o, i (o.unitId)}{i ? ', ' : ''}<a href="{base}/findings/r/{o.unitId}"
									>{o.scopeName}</a
								>
								({o.status.label}){/each}
						</p>
					{/if}
					{#if row.excludedReason}<p class="au-alert">Excluded from scope: {row.excludedReason}</p>{/if}
				</header>
				{#if fixMode}
					<div class="au-rtr__panel au-rq__fixpanel" data-testid="rq-fix-panel">
						<FixPanel
							r={row}
							mode={fixMode}
							{name}
							idBase="rq-fix"
							{base}
							{card}
							limitations={data.limitations}
							{picks}
							noteEvents={data.noteEvents}
							received={data.received}
							mentions={data.mentions}
							scale={data.scale}
							onclose={() => (fixMode = null)}
							onmode={(m) => (fixMode = m)}
						/>
					</div>
				{/if}

				<section class="au-section au-stack" aria-labelledby="rq-c">
					<h2 class="au-section__title" id="rq-c">Conclusion and statement</h2>
					{#if row.revision && row.findingId}
						<div class="au-rq__ai">
							<RedraftReview
								findingId={row.findingId}
								unitId={row.unitId}
								findingCode={row.findingCode}
								{name}
								revision={row.revision}
								scale={data.scale}
								idBase="rq"
							/>
						</div>
					{/if}
					<FindingCard
						{card}
						scale={data.scale}
						multipleScopes={data.multipleScopes}
						error={form?.values?.unit === card.unitId ? (form as FormError) : null}
						limitations={data.limitations}
						mentions={data.mentions}
					/>
					{#if since}
						<p class="au-alert au-alert--warn" data-testid="new-since">
							{since === 1 ? 'A note' : `${since} notes`} came in since version {f?.approvedVersion} was approved.
							Redraft to weigh {since === 1 ? 'it' : 'them'}.
						</p>
					{/if}
					{#if f}
						<div class="au-rq__redraft">
							<div class="au-row au-wrap">
								<AiAction
									action="propose_findings"
									label={instructing && instructions.trim()
										? 'Redraft with these instructions'
										: 'Redraft with AI'}
									testid="rq-redraft"
									context={{
										units: row.unitId,
										redraft: '1',
										instructions: instructing ? instructions.trim() || undefined : undefined
									}}
									hint="AI reads all the evidence again and proposes beside the approved finding."
								/>
								<button
									type="button"
									class="au-btn au-btn--ghost au-btn--small"
									aria-expanded={instructing}
									aria-controls="rq-instructions"
									onclick={() => (instructing = !instructing)}
									>{instructing ? 'Hide instructions' : '+ Add instructions'}</button
								>
							</div>
							{#if instructing}
								<div class="au-field" id="rq-instructions">
									<label for="rq-instr">Instructions for this redraft (optional)</label>
									<textarea
										id="rq-instr"
										rows="3"
										maxlength="2000"
										bind:value={instructions}
										placeholder="For example: treat the internal audit I observed on 4 Dec as evidence that audits happen."
									></textarea>
									<span class="au-muted"
										>AI follows them where the evidence allows and says where it cannot. They are kept with
										the AI run.</span
									>
								</div>
							{/if}
						</div>
					{/if}
				</section>

				<section class="au-section au-stack" aria-labelledby="rq-e">
					<div class="au-row au-wrap au-rq__head">
						<h2 class="au-section__title" id="rq-e">Evidence</h2>
						<button
							type="button"
							class="au-btn"
							aria-expanded={adding}
							onclick={() => (adding = !adding)}
							data-testid="rq-add-evidence">{adding ? 'Close' : 'Add evidence'}</button
						>
					</div>
					{#if adding}
						<AddEvidencePanel
							units={[{ unitId: row.unitId, name }]}
							openEvidence={row.openEvidence}
							noteEvents={data.noteEvents}
							received={data.received}
							options={data.mentions}
							onsaved={() => (adding = false)}
						/>
					{/if}
					{#if card.evidence.length}
						<ul class="au-rq__evlist" aria-label="Evidence for {row.refCode}">
							{#each card.evidence as x (x.id)}
								{@const meta = data.evidence[x.id]}
								{@const relied = f?.evidenceItemIds.includes(x.id)}
								<li class="au-rq__ev" data-testid="rq-ev-{x.refCode ?? x.id}">
									<div class="au-rq__evrow">
										<a
											class="au-ref"
											href="?item=evidence_item:{x.id}"
											data-sveltekit-reset="false"
											aria-label="Open {x.refCode ?? 'the evidence'}">{x.refCode ?? 'Open'}</a
										>
										<span class="au-rq__evtext"
											>{x.text}
											{#each x.links as l, i (i)}<span class="au-muted">
													·
													{#if l.artifactId}<a
															href="?item=artifact:{l.artifactId}"
															data-sveltekit-reset="false">{l.artifactCode ?? l.artifactTitle}</a
														>{:else}{l.artifactCode ?? l.artifactTitle}{/if} ({l.sufficiency})</span
												>{/each}
											{#if relied}<span class="au-rq__evrely au-muted"
													>{f?.refCode ?? 'The finding'} relies on it.</span
												>{/if}</span
										>
										<span class="au-badge {EV_TONE[x.status] ?? ''}">{statusLabel(x.status)}</span>
										<span class="au-rq__evfix">
											{#each evFixes(x) as fx, i (fx.label)}
												{@const popId = `ev-${x.id}-pop-${i}`}
												<span class="au-fix">
													{#if fx.submit}
														<form method="POST" action={fx.submit} use:enhance={keep}>
															<input type="hidden" name="id" value={x.id} />
															<input type="hidden" name="requirement" value={card.requirementId} />
															<button
																class="au-fix__btn"
																type="submit"
																aria-label="{fx.label}: {x.refCode ?? x.text}"
																aria-describedby={popId}><Icon name={fx.icon} /></button
															>
														</form>
													{:else}
														<button
															class="au-fix__btn"
															class:au-fix__btn--ev={fx.ev}
															type="button"
															aria-label="{fx.label}: {x.refCode ?? x.text}"
															aria-describedby={popId}
															aria-expanded={isOpen(x.id, fx.mode!)}
															onclick={() => toggleEv(x.id, fx.mode!)}><Icon name={fx.icon} /></button
														>
													{/if}
													<span class="au-fix__pop" role="tooltip" id={popId}>
														<strong>{fx.label}</strong>
														<span class="au-muted">{fx.hint}</span>
														<span class="au-fix__preview">{fx.preview}</span>
													</span>
												</span>
											{/each}
										</span>
									</div>
									{#if providing === x.id}
										<div class="au-rq__evedit">
											<AddEvidencePanel
												units={[{ unitId: row.unitId, name }]}
												openEvidence={[
													{ id: x.id, refCode: x.refCode ?? null, text: x.text, status: x.status }
												]}
												answering={x.id}
												noteEvents={data.noteEvents}
												received={data.received}
												options={data.mentions}
												onsaved={() => (providing = null)}
											/>
										</div>
									{/if}
									{#if closing === x.id && meta}
										<form
											method="POST"
											action="?/evidenceEdit"
											class="au-rq__evedit"
											use:enhance={() =>
												async ({ result, update }) => {
													await update({ reset: false });
													if (result.type === 'success') closing = null;
												}}
										>
											<input type="hidden" name="id" value={x.id} />
											<input type="hidden" name="base_version" value={meta.version} />
											<input type="hidden" name="status" value="missing" />
											<div class="au-field">
												<label for="ev-{x.id}-close">Why {x.refCode ?? 'it'} will not be provided</label>
												<textarea id="ev-{x.id}-close" name="closed_reason" rows="2" required></textarea>
											</div>
											<div class="au-row au-wrap">
												<button class="au-btn au-btn--primary" type="submit"
													>Close {x.refCode ?? 'it'} as will not be provided</button
												>
											</div>
										</form>
									{/if}
									{#if editing === x.id && meta}
										<form
											method="POST"
											action="?/evidenceEdit"
											class="au-rq__evedit"
											use:enhance={() =>
												async ({ result, update }) => {
													await update({ reset: false });
													if (result.type === 'success') editing = null;
												}}
										>
											<input type="hidden" name="id" value={x.id} />
											<input type="hidden" name="base_version" value={meta.version} />
											<div class="au-field">
												<label for="ev-{x.id}-text">What to obtain</label>
												<textarea id="ev-{x.id}-text" name="text" rows="3" defaultValue={x.text}></textarea>
											</div>
											<div class="au-field">
												<label for="ev-{x.id}-status">Status</label>
												<select
													id="ev-{x.id}-status"
													name="status"
													value={evStatus[x.id] ?? x.status}
													onchange={(e) => (evStatus[x.id] = (e.currentTarget as HTMLSelectElement).value)}
												>
													{#each data.statuses as st (st.value)}<option value={st.value}>{st.label}</option
														>{/each}
												</select>
											</div>
											{#if (evStatus[x.id] ?? x.status) === 'promised'}
												<div class="au-row au-wrap">
													<div class="au-field">
														<label for="ev-{x.id}-by">Promised by</label>
														<input
															id="ev-{x.id}-by"
															name="promised_by"
															defaultValue={meta.promisedBy ?? ''}
														/>
													</div>
													<div class="au-field">
														<label for="ev-{x.id}-due">By when</label>
														<input
															id="ev-{x.id}-due"
															name="promised_due"
															type="date"
															defaultValue={meta.promisedDue ?? ''}
														/>
													</div>
												</div>
											{/if}
											{#if (evStatus[x.id] ?? x.status) === 'missing'}
												<div class="au-field">
													<label for="ev-{x.id}-why">Why it will not be provided</label>
													<textarea
														id="ev-{x.id}-why"
														name="closed_reason"
														rows="2"
														defaultValue={meta.closedReason ?? ''}></textarea>
												</div>
											{/if}
											<div class="au-row au-wrap">
												<button class="au-btn au-btn--primary" type="submit"
													>Save {x.refCode ?? 'evidence'}</button
												>
												<a
													class="au-btn au-btn--ghost"
													href="?item=evidence_item:{x.id}&tab=history"
													data-sveltekit-reset="false">History</a
												>
											</div>
										</form>
									{/if}
								</li>
							{/each}
						</ul>
					{:else}<p class="au-muted">No evidence planned for {row.refCode}.</p>{/if}
					{#if data.linkable.length}
						<form method="POST" action="?/evidenceLink" class="au-rq__evlink" use:enhance={keep}>
							<input type="hidden" name="requirement" value={card.requirementId} />
							{#key linkKey}
								<SearchPick
									id="rq-link"
									name="evidence"
									label="Link planned evidence to {row.refCode}"
									options={data.linkable}
									placeholder="Type part of its EV code or text"
									max={6}
									listWhenEmpty={false}
									onchoose={(o) => (linkChosen = !!o)}
								/>
							{/key}
							<button class="au-btn" type="submit" disabled={!linkChosen}>Link to {row.refCode}</button>
						</form>
					{/if}
				</section>

				{#if data.related.children.length || data.related.parent}
					<section class="au-section au-stack" aria-labelledby="rq-s">
						<h2 class="au-section__title" id="rq-s">
							{data.related.children.length
								? 'Sub-requirements: they decide the heading'
								: 'The heading it sits under'}
						</h2>
						<ul class="au-rq__list">
							{#each data.related.children.length ? data.related.children : [data.related.parent!] as u (u.unitId)}
								<li>
									<a class="au-ref" href="{base}/findings/r/{u.unitId}"
										>{u.refCode}{u.finding?.refCode ? ` ${u.finding.refCode}` : ''}</a
									>
									<span>{u.finding?.statement ?? u.title}</span>
									<span class="au-badge"
										>{data.scale.find((v) => v.code === u.finding?.value)?.label ?? 'No finding'}</span
									>
								</li>
							{/each}
						</ul>
					</section>
				{/if}

				<section class="au-section au-stack" aria-labelledby="rq-r">
					<h2 class="au-section__title" id="rq-r">Requirement and what you check</h2>
					{#if card.text}<p class="au-rq__text">{card.text}</p>{:else}<p class="au-muted">
							No requirement text in the Library.
						</p>{/if}
					{#if card.internalRules.length}
						<span class="au-label">The auditee's own rules</span>
						<ul class="au-rq__list">
							{#each card.internalRules as ir (ir.id)}
								<li>
									<span class="au-ref">{ir.refCode}</span><span>{ir.title}</span><span class="au-muted"
										>{ir.coverage ?? ''}</span
									>
								</li>
							{/each}
						</ul>
					{/if}
					{#if card.suspectedIssues.length}
						<span class="au-label">Suspected issues</span>
						<ul>
							{#each card.suspectedIssues as s (s.id)}<li>{s.text}</li>{/each}
						</ul>
					{/if}
				</section>

				<div class="au-rq__pair">
					<section class="au-section au-stack" aria-labelledby="rq-n">
						<h2 class="au-section__title" id="rq-n">Notes it rests on</h2>
						{#if card.notes.length}
							<ul class="au-notes-on">
								{#each card.notes as n (n.id)}<li>
										<span class="au-muted">{n.eventTitle ?? 'Event'} · {String(n.at).slice(0, 10)}</span>
										<p class="au-gap-panel__text">{n.text}</p>
									</li>{/each}
							</ul>
						{:else}<p class="au-muted">No note mentions {row.refCode} yet.</p>{/if}
					</section>
					<section class="au-section au-stack" aria-labelledby="rq-h">
						<h2 class="au-section__title" id="rq-h">History and comments</h2>
						{#if f}
							<p class="au-muted">
								Every version of {f.refCode ?? 'the finding'}, with who wrote it: you, or AI for you.
							</p>
							<div class="au-row au-wrap">
								<a class="au-btn" href="?item=finding:{f.id}&tab=history" data-sveltekit-reset="false"
									>History</a
								>
								<a class="au-btn" href="?item=finding:{f.id}&tab=comments" data-sveltekit-reset="false"
									>Comments</a
								>
							</div>
						{:else}<p class="au-muted">No finding yet.</p>{/if}
					</section>
				</div>

				<div class="au-rq__next">
					<span>Done with {row.refCode}? Go on down the list, or back to where you were in it.</span>
					<div class="au-row au-wrap">
						<a class="au-btn" href={back}>Back to Conclusions</a>
						{#if next}<a
								class="au-btn au-btn--primary"
								href="{base}/findings/r/{next.unitId}"
								data-testid="rq-next">Next: {next.refCode} {next.title}</a
							>{/if}
					</div>
				</div>
			</div>
		</div>
	</div>
{/key}
