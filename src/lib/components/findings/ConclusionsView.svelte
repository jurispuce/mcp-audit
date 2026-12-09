<script lang="ts">
	/** Conclusions as a list or as the Matrix (#206): one destination, two views of the same requirements. */
	let { base, current }: { base: string; current: 'list' | 'matrix' } = $props();
</script>

<nav class="au-segmented" aria-label="View">
	<a href="{base}/findings/conclusions" aria-current={current === 'list' ? 'page' : undefined}>List</a>
	<a href="{base}/findings/matrix" aria-current={current === 'matrix' ? 'page' : undefined}>Matrix</a>
</nav>
