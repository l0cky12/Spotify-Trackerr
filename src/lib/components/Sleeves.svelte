<script lang="ts">
	import Cover from './Cover.svelte';
	import { u, fmt, listened } from '#lib/nav.js';

	type Item = { id: number; name: string; artist?: string | null; image?: string | null; plays: number; ms: number };
	let { track, album, artist, rankBy = 'plays' }: { track?: Item; album?: Item; artist?: Item; rankBy?: string } = $props();

	const sleeves = $derived([
		{ kind: 'Top song', item: track, href: track && u(`/track/${track.id}`), round: false },
		{ kind: 'Top album', item: album, href: album && u(`/album/${album.id}`), round: false },
		{ kind: 'Top artist', item: artist, href: artist && u(`/artist/${artist.id}`), round: true }
	]);
</script>

<section class="sleeves">
	{#each sleeves as s (s.kind)}
		<a class="sleeve" href={s.href ?? undefined} title={s.item?.name}>
			<div class="meta">
				<span class="kind">{s.kind}</span>
				<strong>{s.item?.name ?? 'Nothing yet'}</strong>
				{#if s.item?.artist}<span class="by">{s.item.artist}</span>{/if}
				{#if s.item}
					<span class="count">
						{#if rankBy === 'minutes'}
							<b>{listened(s.item.ms)}</b> · {fmt(s.item.plays)} {s.item.plays === 1 ? 'play' : 'plays'}
						{:else}
							<b>{fmt(s.item.plays)} {s.item.plays === 1 ? 'play' : 'plays'}</b> · {listened(s.item.ms)}
						{/if}
					</span>
				{/if}
			</div>
			<div class="art"><Cover src={s.item?.image} alt={s.item?.name ?? s.kind} size={480} round={s.round} /></div>
		</a>
	{/each}
</section>

<style>
	.sleeves {
		display: grid;
		grid-template-columns: 1.55fr 1fr;
		gap: 14px;
		margin-bottom: 20px;
	}
	.sleeve {
		--tint: light-dark(#a24017, #ffb084);
		min-width: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		padding: 18px 24px;
		border-radius: 18px;
		background: linear-gradient(110deg, var(--surface), color-mix(in srgb, var(--tint) 15%, var(--surface)));
		box-shadow: inset 0 0 0 1px var(--border);
		text-decoration: none;
		overflow: hidden;
	}
	.sleeve:last-child {
		--tint: light-dark(#096c54, #6ee6bf);
	}
	.sleeve:first-child {
		--tint: var(--accent);
		grid-row: span 2;
		padding: clamp(22px, 3vw, 42px);
		background: linear-gradient(115deg, light-dark(#eeeaff, #262039), light-dark(#d2c5ff, #544486));
	}
	.meta {
		display: grid;
		min-width: 0;
	}
	.kind {
		color: var(--tint);
		font-size: 0.76rem;
		font-weight: 750;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		margin-bottom: 5px;
	}
	strong {
		font-size: 1.55rem;
		font-stretch: 85%;
		letter-spacing: -0.03em;
		line-height: 1.12;
	}
	.sleeve:first-child strong {
		font-size: clamp(2rem, 3.7vw, 3.5rem);
		line-height: 1;
		margin: 6px 0;
	}
	strong, .by {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.by, .count {
		color: var(--ink-2);
	}
	.count {
		margin-top: 8px;
		font-size: 0.88rem;
		overflow-wrap: anywhere;
	}
	b {
		color: var(--ink);
	}
	.sleeve:first-child .count {
		margin-top: 24px;
		font-size: 1.05rem;
	}
	.art {
		position: relative;
		flex: none;
		width: 25%;
		max-width: 108px;
		transition: transform 240ms cubic-bezier(.2,.7,.2,1);
	}
	.art :global(.cover) {
		position: relative;
		display: grid;
		width: 100%;
		height: auto;
		aspect-ratio: 1;
		font-size: 1.7rem;
		border-radius: 7px;
		box-shadow: 0 8px 18px #100b242b;
	}
	.sleeve:last-child .art :global(.cover) {
		border-radius: 50%;
	}
	.sleeve:first-child .art {
		width: 34%;
		margin-right: 10%;
		transform: rotate(-7deg);
		max-width: 220px;
	}
	.sleeve:first-child .art::before {
		content: '';
		position: absolute;
		inset: 2%;
		border-radius: 50%;
		transform: translateX(36%);
		background:
			radial-gradient(circle, #151320 2%, #c4adff 2% 24%, transparent 25%),
			repeating-radial-gradient(circle, transparent 0 2px, #ffffff14 3px),
			conic-gradient(#101015, #41414c, #101015 24% 50%, #41414c, #101015 74%);
		transition: transform 300ms cubic-bezier(.2,.7,.2,1);
	}
	@media (hover: hover) and (prefers-reduced-motion: no-preference) {
		.sleeve[href]:hover .art {
			transform: scale(1.05);
		}
		.sleeve:first-child[href]:hover .art {
			transform: rotate(-3deg);
		}
		.sleeve:first-child[href]:hover .art::before {
			transform: translateX(49%) rotate(30deg);
		}
	}
	@media (max-width: 880px) {
		.sleeves {
			grid-template-columns: 1fr 1fr;
		}
		.sleeve:first-child {
			grid-column: 1 / -1;
		}
	}
	@media (max-width: 620px) {
		.sleeves {
			grid-template-columns: minmax(0, 1fr);
			gap: 10px;
		}
		.sleeve {
			padding: 12px 16px;
		}
		.art {
			max-width: 74px;
		}
		strong {
			font-size: 1.3rem;
		}
		.sleeve:first-child strong {
			font-size: 1.7rem;
		}
		.sleeve:first-child .count {
			margin-top: 12px;
			font-size: 0.88rem;
		}
		.count, .kind {
			margin: 0;
		}
	}
</style>
