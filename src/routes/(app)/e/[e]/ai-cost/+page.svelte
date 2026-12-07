<script lang="ts">
	import { page } from '$app/state';
	import { formatWhen, money } from '#lib/format.ts';

	let { data } = $props();
	const c = $derived(data.cost);
	const tokens = (n: number) => n.toLocaleString('en-US');
	const STATUS: Record<string, string> = {
		running: 'Running',
		succeeded: 'Done',
		failed: 'Failed',
		cancelled: 'Cancelled'
	};
</script>

<svelte:head><title>AI cost · {data.engagement.name} · {page.data.instance}</title></svelte:head>

<section class="au-screen">
	<header class="au-screen__head">
		<span class="au-ref">Engagement</span>
		<h1 class="au-screen__title">AI cost</h1>
	</header>
	<p class="au-muted">
		What the in-app AI actions cost this audit, as the AI gateway priced each call, in US dollars. Work done
		through your own Claude is not counted here.
	</p>

	<div class="au-cost-total" data-testid="ai-cost-total">
		<strong>{money(c.total)}</strong>
		<span>{c.calls} {c.calls === 1 ? 'call' : 'calls'}</span>
		<span>{tokens(c.tokens)} tokens</span>
		{#if c.unpriced}<span class="au-muted"
				>{c.unpriced} {c.unpriced === 1 ? 'call' : 'calls'} without a price from the gateway</span
			>{/if}
	</div>

	{#if c.calls}
		<section class="au-section" aria-labelledby="by-model">
			<h2 class="au-section__title" id="by-model">By model</h2>
			<table class="au-table au-table--cost" data-testid="cost-by-model">
				<thead
					><tr
						><th>Model</th><th class="au-num">Calls</th><th class="au-num">Tokens</th><th class="au-num"
							>Cost</th
						></tr
					></thead
				>
				<tbody>
					{#each c.byModel as l (l.key)}
						<tr
							><td>{l.label}</td><td class="au-num">{l.calls}</td><td class="au-num">{tokens(l.tokens)}</td
							><td class="au-num">{money(l.cost)}</td></tr
						>
					{/each}
				</tbody>
			</table>
		</section>

		<section class="au-section" aria-labelledby="by-action">
			<h2 class="au-section__title" id="by-action">By action</h2>
			<table class="au-table au-table--cost" data-testid="cost-by-action">
				<thead
					><tr
						><th>Action</th><th class="au-num">Calls</th><th class="au-num">Tokens</th><th class="au-num"
							>Cost</th
						></tr
					></thead
				>
				<tbody>
					{#each c.byAction as l (l.key)}
						<tr
							><td>{l.label}</td><td class="au-num">{l.calls}</td><td class="au-num">{tokens(l.tokens)}</td
							><td class="au-num">{money(l.cost)}</td></tr
						>
					{/each}
				</tbody>
			</table>
		</section>
	{/if}

	<section class="au-section" aria-labelledby="runs">
		<h2 class="au-section__title" id="runs">Runs</h2>
		{#if c.runs.length === 0}
			<div class="au-empty"><p>No in-app AI action has run on this engagement.</p></div>
		{:else}
			<div class="au-table-scroll">
				<table class="au-table au-table--cost" data-testid="cost-runs">
					<thead
						><tr
							><th>When</th><th>Action</th><th>Started by</th><th>Model</th><th>Status</th><th class="au-num"
								>Calls</th
							><th class="au-num">Tokens</th><th class="au-num">Cost</th></tr
						></thead
					>
					<tbody>
						{#each c.runs as r (r.jobId)}
							<tr>
								<td>{formatWhen(r.at)}</td>
								<td>{r.label}</td>
								<td>{r.userName}</td>
								<td>{r.model}</td>
								<td>{STATUS[r.status] ?? r.status}</td>
								{#if r.recorded}
									<td class="au-num">{r.calls}</td><td class="au-num">{tokens(r.tokens)}</td><td
										class="au-num">{money(r.cost)}</td
									>
								{:else}
									<td class="au-muted" colspan="3">Not recorded (before costs were recorded)</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
</section>
