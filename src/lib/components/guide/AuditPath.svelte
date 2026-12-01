<script lang="ts">
	import type { PathProgress } from '#lib/guide/content.ts';

	/**
	 * The audit path on Home (#115): five steps, each with its substeps in the order the work is done.
	 * The current step is open; the others can be opened. Each substep opens the screen it is done on.
	 */
	let { path, base }: { path: PathProgress; base: string } = $props();
	const STATE = { done: 'done', current: 'next', todo: 'to do' } as const;
</script>

<ol class="au-path" data-testid="audit-path">
	{#each path.steps as step (step.key)}
		<li>
			<details
				class="au-path__step"
				class:au-path__step--current={step.state === 'current'}
				open={step.state === 'current'}
				data-testid="path-step-{step.key}"
				data-state={step.state}
			>
				<summary class="au-path__head">
					<span
						class="au-phase__dot"
						class:au-path__dot--done={step.state === 'done'}
						class:au-path__dot--current={step.state === 'current'}
						aria-hidden="true">{step.state === 'done' ? '✓' : step.number}</span
					>
					<b>{step.number}. {step.title}<span class="au-visually-hidden">, {STATE[step.state]}</span></b>
					<span class="au-muted">{step.done} of {step.subs.length} done</span>
				</summary>
				<ol class="au-path__subs">
					{#each step.subs as sub (sub.key)}
						<li>
							<a
								class="au-sub"
								class:au-sub--done={sub.state === 'done'}
								class:au-sub--current={sub.state === 'current'}
								href="{base}{sub.screen}"
								data-testid="substep-{sub.key}"
								data-state={sub.state}
								aria-current={sub.state === 'current' ? 'step' : undefined}
							>
								<span class="au-phase__dot" aria-hidden="true">{sub.done ? '✓' : ''}</span>
								<span class="au-sub__no">{sub.number}</span>
								<span class="au-sub__name"
									><b>{sub.title}<span class="au-visually-hidden">, {STATE[sub.state]}</span></b><span
										>{sub.fact}</span
									></span
								>
							</a>
						</li>
					{/each}
				</ol>
			</details>
		</li>
	{/each}
</ol>
