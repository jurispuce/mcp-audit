<script lang="ts">
	import { page } from '$app/state';
	import PathBar from '#lib/components/guide/PathBar.svelte';

	let { data, children } = $props();
	/** Home shows the whole path; every other screen of the engagement shows the path bar (#115). */
	const home = $derived(page.route.id === '/(app)/e/[e]');
</script>

{#if !home}<PathBar
		engagementId={data.engagement.id}
		path={data.pathBar.path}
		folded={data.pathBar.folded}
	/>{/if}
{@render children()}
