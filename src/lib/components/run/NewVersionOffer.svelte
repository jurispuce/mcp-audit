<script lang="ts">
	import { enhance } from '$app/forms';

	/**
	 * A file that looks like a new version of an earlier document (#146): same name once versions and
	 * dates are left out, different content. The auditor decides; nothing is linked until they do.
	 */
	let {
		artifactId,
		name,
		earlier
	}: { artifactId: string; name: string; earlier: { id: string; name: string } } = $props();
</script>

<div class="au-row au-wrap" data-testid="new-version-offer">
	<span class="au-badge au-badge--info">Looks like a new version of {earlier.name}</span>
	<form
		method="POST"
		action="?/makeNewVersion"
		use:enhance={() =>
			async ({ update }) =>
				update({ reset: false })}
	>
		<input type="hidden" name="id" value={artifactId} />
		<input type="hidden" name="old" value={earlier.id} />
		<button
			class="au-btn au-btn--small"
			type="submit"
			aria-label="Make {name} the new version of {earlier.name}">Make it the new version</button
		>
	</form>
</div>
