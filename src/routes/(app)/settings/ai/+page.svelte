<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import Field from '#lib/components/Field.svelte';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import { formatWhen, money } from '#lib/format.ts';

	let { data, form } = $props();
	type Result = {
		action?: string;
		message?: string;
		success?: string;
		model?: string;
		available?: string[];
		fields?: Record<string, string>;
		values?: Record<string, string>;
	};
	const result = $derived((form ?? null) as Result | null);
	const resultAction = $derived(result?.action ?? result?.values?.action);
	const s = $derived(data.settings);
	const usable = $derived(s.models.filter((m) => m.check?.ok).map((m) => m.id));
	const keep = () => {
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
		};
	};
	let checking = $state<string | null>(null);
	const checkEnhance = (model: string) => () => {
		checking = model;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: resultAction === 'check' && !result?.message });
			checking = null;
		};
	};
	const from = (where: string) =>
		where === 'settings' ? 'saved here' : where === 'environment' ? 'from the environment' : 'not set';
</script>

<svelte:head><title>AI · Settings · {page.data.instance}</title></svelte:head>

<p class="au-muted">
	In-app AI reaches models through a LiteLLM gateway, so Claude, other providers and local models all work.
	Every AI action is an agent loop that calls tools, so a model must pass the tool-calling check before it can
	run one. What AI writes is stored as proposed for a person to accept.
</p>

<section class="au-section" aria-labelledby="gw-title">
	<h2 class="au-section__title" id="gw-title">Gateway</h2>
	{#if resultAction === 'gateway'}<FormMessage form={result} />{/if}
	<form method="POST" action="?/gateway" class="au-form" use:enhance={keep}>
		<Field
			label="Gateway address"
			name="base_url"
			type="url"
			placeholder="http://litellm:4000"
			value={resultAction === 'gateway' && result?.values ? result.values.base_url : s.baseUrl}
			error={resultAction === 'gateway' ? result?.fields?.base_url : undefined}
			hint="The LiteLLM proxy's address ({from(s.baseUrlFrom)}). LITELLM_BASE_URL sets a default."
		/>
		<Field
			label="Gateway key"
			name="api_key"
			type="password"
			autocomplete="off"
			placeholder={s.hasKey ? 'A key is set: leave empty to keep it' : 'sk-…'}
			hint="Write-only: it is never shown again ({from(s.keyFrom)}). LITELLM_API_KEY sets a default."
		/>
		{#if s.keyFrom === 'settings'}
			<label class="au-check-row"><input type="checkbox" name="clear_key" /> Remove the saved key</label>
		{/if}
		<div class="au-row"><button class="au-btn au-btn--primary" type="submit">Save gateway</button></div>
	</form>
	{#if data.usage}
		{@const u = data.usage}
		<div
			class="au-alert {u.blocked || (u.budget !== null && u.spend >= u.budget)
				? 'au-alert--warn'
				: 'au-alert--info'}"
			data-testid="ai-budget"
		>
			<p class="au-alert__title">
				{#if u.blocked}
					AI is switched off for this instance
				{:else if u.budget === null}
					{money(u.spend)} used with this key; no limit is set
				{:else}
					{money(u.spend)} of {money(u.budget)} used{u.spend >= u.budget ? ': the budget is used up' : ''}
				{/if}
			</p>
			<p>
				{#if u.blocked}
					The person who runs the gateway switched it off. Everything else works as usual.
				{:else}
					{#if u.budget !== null}{money(Math.max(0, u.budget - u.spend))} left.{/if}
					{#if u.resetsAt}Starts again on {formatWhen(u.resetsAt)}.{/if}
					The figures come from the gateway and can be a minute behind; whoever runs it sets the budget.
				{/if}
			</p>
		</div>
	{/if}
</section>

<section class="au-section" id="budget" aria-labelledby="budget-request-title">
	<h2 class="au-section__title" id="budget-request-title">Request more AI budget</h2>
	<p class="au-muted">
		Asks whoever runs this instance to raise its AI budget, by email, with the figures above. They raise it at
		the gateway.
	</p>
	{#if resultAction === 'requestBudget'}<FormMessage form={result} />{/if}
	{#if data.budgetRequest.blocked}
		<p data-testid="budget-request-blocked">{data.budgetRequest.blocked}</p>
	{:else}
		<form method="POST" action="?/requestBudget" class="au-form" use:enhance>
			<Field
				label="Amount (US dollars, optional)"
				name="amount"
				value={resultAction === 'requestBudget' ? (result?.values?.amount ?? '') : ''}
				error={resultAction === 'requestBudget' ? result?.fields?.amount : undefined}
				inputmode="decimal"
			/>
			<div class="au-field au-wide">
				<label for="budget-note">Note (optional)</label>
				<textarea id="budget-note" name="note" rows="2"
					>{resultAction === 'requestBudget' ? (result?.values?.note ?? '') : ''}</textarea
				>
			</div>
			<div class="au-wide">
				<button class="au-btn au-btn--primary" type="submit">Request more AI budget</button>
			</div>
		</form>
	{/if}
	{#if data.budgetRequest.requests.length}
		<ul class="au-list" aria-label="Budget requests" data-testid="budget-requests">
			{#each data.budgetRequest.requests as r (r.at)}
				<li class="au-muted">
					{formatWhen(r.at)} · {r.userName} asked for {r.amount !== null ? money(r.amount) : 'more'}{r.note
						? `: ${r.note}`
						: ''} (used then: {r.used}; sent to {r.sentTo})
				</li>
			{/each}
		</ul>
	{/if}
</section>

<section class="au-section" aria-labelledby="cost-title">
	<h2 class="au-section__title" id="cost-title">What the AI cost</h2>
	<p class="au-muted">
		In-app AI calls recorded on this instance, as the gateway priced them: {money(data.cost.total)} in all.
	</p>
	{#if data.cost.byEngagement.length}
		<div class="au-table-scroll">
			<table class="au-table au-table--cost" data-testid="cost-by-engagement">
				<thead
					><tr
						><th>Engagement</th><th class="au-num">Calls</th><th class="au-num">Tokens</th><th class="au-num"
							>Cost</th
						></tr
					></thead
				>
				<tbody>
					{#each data.cost.byEngagement as l (l.key)}
						<tr>
							<td
								>{#if l.engagementId}<a href="/e/{l.engagementId}/ai-cost">{l.label}</a
									>{:else}{l.label}{/if}</td
							>
							<td class="au-num">{l.calls}</td><td class="au-num">{l.tokens.toLocaleString('en-US')}</td><td
								class="au-num">{money(l.cost)}</td
							>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<table class="au-table au-table--cost" data-testid="cost-by-model">
			<thead
				><tr
					><th>Model</th><th class="au-num">Calls</th><th class="au-num">Tokens</th><th class="au-num"
						>Cost</th
					></tr
				></thead
			>
			<tbody>
				{#each data.cost.byModel as l (l.key)}
					<tr
						><td>{l.label}</td><td class="au-num">{l.calls}</td><td class="au-num"
							>{l.tokens.toLocaleString('en-US')}</td
						><td class="au-num">{money(l.cost)}</td></tr
					>
				{/each}
			</tbody>
		</table>
	{:else}
		<div class="au-empty"><p>No AI call has been recorded yet.</p></div>
	{/if}
</section>

<section class="au-section" aria-labelledby="models-title">
	<h2 class="au-section__title" id="models-title">Models</h2>
	{#if resultAction === 'check' || resultAction === 'remove' || resultAction === 'list'}
		<FormMessage form={result} />
	{/if}
	{#if !s.configured}
		<div class="au-empty"><p>Save the gateway address first.</p></div>
	{:else}
		<form method="POST" action="?/check" class="au-form" use:enhance={checkEnhance('new')}>
			<Field
				label="Model name"
				name="model"
				list="gateway-models"
				placeholder="claude-sonnet"
				required
				value={resultAction === 'check' && result?.message
					? (result.values?.model ?? result.model ?? '')
					: ''}
				error={resultAction === 'check' ? result?.fields?.model : undefined}
				hint="The name the gateway uses for the model. Adding it runs the tool-calling check."
			/>
			<datalist id="gateway-models">
				{#each result?.available ?? [] as m (m)}<option value={m}></option>{/each}
			</datalist>
			<div class="au-row">
				<button class="au-btn au-btn--primary" type="submit" disabled={checking !== null}
					>{checking === 'new' ? 'Checking…' : 'Add and check model'}</button
				>
				<button class="au-btn au-btn--ghost" type="submit" formaction="?/list" formnovalidate
					>Load models from gateway</button
				>
			</div>
		</form>
		{#if result?.available?.length}
			<p class="au-muted" data-testid="gateway-models">Offered: {result.available.join(', ')}</p>
		{/if}

		{#if s.models.length === 0}
			<div class="au-empty"><p>No models yet.</p></div>
		{:else}
			<ul class="au-list" aria-label="Models">
				{#each s.models as m (m.id)}
					<li class="au-item" data-testid="model-{m.id}" data-ok={m.check?.ok ? 'true' : 'false'}>
						<div class="au-item__head">
							<span class="au-item__title">{m.id}</span>
							{#if m.check?.ok}
								<span class="au-badge au-badge--ok">Tool calling works</span>
							{:else}
								<span class="au-badge au-badge--danger">Failed the check</span>
							{/if}
						</div>
						{#if m.check}
							<p class="au-muted">
								{m.check.message} Checked {new Date(m.check.at).toLocaleString()}.
							</p>
						{/if}
						<div class="au-item__actions au-row">
							<form method="POST" action="?/check" use:enhance={checkEnhance(m.id)}>
								<input type="hidden" name="model" value={m.id} />
								<button class="au-btn au-btn--ghost au-btn--small" type="submit" disabled={checking !== null}
									>{checking === m.id ? 'Checking…' : 'Check again'}</button
								>
							</form>
							<form
								method="POST"
								action="?/remove"
								use:enhance={({ cancel }) => {
									if (!confirm(`Remove ${m.id}? Actions using it lose their model.`)) cancel();
								}}
							>
								<input type="hidden" name="model" value={m.id} />
								<button class="au-btn au-btn--ghost au-btn--small" type="submit">Remove model</button>
							</form>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</section>

<section class="au-section" aria-labelledby="assign-title">
	<h2 class="au-section__title" id="assign-title">Model per action</h2>
	{#if resultAction === 'assign'}<FormMessage form={result} />{/if}
	{#if usable.length === 0}
		<div class="au-empty">
			<p>Add a model that passes the tool-calling check to choose models per action.</p>
		</div>
	{:else}
		<p class="au-muted">
			An action without its own model uses the default. An engagement limited to one model (its Model setting
			on Home) always uses that model.
		</p>
		<form method="POST" action="?/assign" class="au-form" use:enhance={keep}>
			{#each [{ key: 'default', label: 'Default for all actions', skill: '' }, ...data.actions] as a (a.key)}
				{@const current = (s.assignments as Record<string, string | undefined>)[a.key] ?? ''}
				<div class="au-field" data-invalid={result?.fields?.[a.key] ? '' : undefined}>
					<label for="assign-{a.key}">{a.label}</label>
					<select id="assign-{a.key}" name={a.key}>
						<option value="" selected={!current}>{a.key === 'default' ? 'None' : 'Use the default'}</option>
						{#each usable as m (m)}<option value={m} selected={current === m}>{m}</option>{/each}
					</select>
					{#if result?.fields?.[a.key]}
						<span class="au-field__error">{result.fields[a.key]}</span>
					{:else if a.skill}
						<span class="au-muted">Runs the {a.skill} skill.</span>
					{/if}
				</div>
			{/each}
			<div class="au-row"><button class="au-btn au-btn--primary" type="submit">Save models</button></div>
		</form>
	{/if}
</section>

<section class="au-section" aria-labelledby="research-title">
	<h2 class="au-section__title" id="research-title">Research</h2>
	{#if resultAction === 'research'}<FormMessage form={result} />{/if}
	<p class="au-muted">
		With web search on, Extract risks also looks for threats, incidents and regulatory changes of the last 12
		months that fit the auditee, and proposes those its register lacks, with their sources. The gateway must
		support web search for the assigned model: in LiteLLM, Claude (with web search allowed for your
		organisation in the Anthropic Console) or an OpenAI search model. Searches are billed by the provider.
	</p>
	<form method="POST" action="?/research" class="au-form" use:enhance={keep}>
		<label class="au-check-row">
			<input type="checkbox" name="web_search" checked={s.webSearch} />
			Let research actions search the web
		</label>
		<div class="au-row"><button class="au-btn au-btn--primary" type="submit">Save research</button></div>
	</form>
</section>
