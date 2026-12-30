// Higher counts get darker on paper and brighter on dark surfaces.
const RAMP = [
	'light-dark(#d6cefa, #413467)', 'light-dark(#b3a4ea, #594698)',
	'light-dark(#9581dc, #775fc1)', 'light-dark(#7558c8, #977dea)',
	'light-dark(#5736ac, #b9a6ff)', 'light-dark(#371c7c, #e2d9ff)'
];
export function shade(v: number, max: number) {
	if (!v) return 'var(--surface-2)';
	return RAMP[Math.min(RAMP.length - 1, Math.floor((v / Math.max(1, max)) * RAMP.length))];
}
export const RAMP_STEPS = RAMP;
