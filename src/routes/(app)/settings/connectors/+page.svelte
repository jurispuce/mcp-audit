<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';

	let { data, form } = $props();
</script>

<svelte:head><title>Connectors · Settings · {page.data.instance}</title></svelte:head>

<section class="au-section" aria-labelledby="cn-title">
	<h2 class="au-section__title" id="cn-title">Connectors</h2>
	<p class="au-muted">
		Assistants connect to <code>{data.mcpUrl}</code> and sign in as the person using them. An assistant either registers
		itself first, or names itself by the web address of its own description (a client ID metadata document, MCP
		2026-07-28). Choose which of the second kind may sign in here.
	</p>
	<FormMessage form={form as { message?: string; success?: string } | null} />
	<form
		method="POST"
		action="?/save"
		class="au-form au-form--stack"
		use:enhance={() =>
			async ({ update }) =>
				update({ reset: false })}
	>
		<fieldset class="au-field">
			<legend>Assistants that name themselves by their description</legend>
			<label class="au-check-row"
				><input type="radio" name="mode" value="any" checked={data.policy.mode === 'any'} /> Any, once its description
				checks out</label
			>
			<label class="au-check-row"
				><input type="radio" name="mode" value="listed" checked={data.policy.mode === 'listed'} /> Only those whose
				description is on these hosts</label
			>
		</fieldset>
		<div class="au-field">
			<label for="cn-hosts">Hosts, one per line</label>
			<textarea id="cn-hosts" name="hosts" rows="4" placeholder="claude.ai"
				>{data.policy.hosts.join('\n')}</textarea
			>
			<span class="au-muted"
				>For example claude.ai. Assistants that register themselves are not affected.</span
			>
		</div>
		<div><button class="au-btn au-btn--primary" type="submit">Save connectors</button></div>
	</form>
</section>
