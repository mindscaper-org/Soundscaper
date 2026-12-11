/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useMemo, useState } from 'react';
import { useTheme } from '@soundscaper/design-system/ThemeProvider';
import { useEditorSkin } from './skins/EditorSkinProvider.tsx';
import type { SkinMode } from './skins/skin-themes.ts';
import { wcagContrastRatio } from './theme-contrast.ts';

// The component package consumes its theme as JavaScript rather than exposing
// a semantic CSS-variable sheet. Project the same active theme into the small
// set of variables used by editor-owned surfaces (canvas, timeline, and
// application layout) and targeted component fixes, so they cannot drift into
// a second palette.
export function useAudioEditorThemeVariables() {
	const { theme } = useTheme();
	const { mode, skin } = useEditorSkin();

	return useMemo(() => ({
		'--accent': theme.accent.primary,
		'--accent-strong': skin === 'retro' ? theme.accent.primary : theme.background.control.button.primary.active,
		'--accent-soft': theme.semantic.info.backgroundSubtle,
		'--bg': theme.background.surface.default,
		'--panel': theme.background.surface.elevated,
		'--control': theme.background.control.input.idle,
		'--skin-timecode-bg': theme.background.control.timecode.idle,
		'--skin-timecode-hover': theme.background.control.timecode.hover,
		'--text': theme.foreground.text.primary,
		'--primary-button-bg': theme.background.control.button.primary.idle,
		'--primary-button-hover': theme.background.control.button.primary.hover,
		// Both themes paint the primary button a light blue, so the readable
		// label is the dark one in both — the body token in light, the inverse
		// token in dark. Naming either outright fails the other theme's scan.
		'--primary-button-text': readablePrimaryButtonText(theme),
		'--muted': theme.foreground.text.secondary,
		'--line': theme.border.onSurface,
		'--dialog-separator': theme.border.onElevated,
		'--stage': theme.background.canvas.default,
		'--stage-raised': theme.background.surface.inset,
		'--stage-hover': theme.background.surface.hover,
		'--stage-line': theme.background.canvas.grid.major,
		'--stage-grid-major': theme.background.canvas.grid.major,
		'--stage-grid-minor': theme.background.canvas.grid.minor,
		'--stage-text': theme.foreground.text.contrastPrimary,
		'--stage-muted': theme.foreground.text.contrastSecondary,
		'--danger': theme.semantic.error.text,
		'--danger-bg': theme.semantic.error.backgroundSubtle,
		'--danger-line': theme.semantic.error.border,
		'--success': theme.semantic.success.text,
		'--success-bg': theme.semantic.success.backgroundSubtle,
		'--toolbar-bg': theme.background.toolbar,
		'--toolbar-border': theme.border.default,
		'--toolbar-divider': theme.border.divider,
		'--toolbar-button-bg': theme.background.control.button.secondary.idle,
		'--toolbar-button-hover': theme.background.control.button.secondary.hover,
		'--toolbar-button-active': theme.background.control.button.secondary.active,
		'--toolbar-button-primary': theme.background.control.button.primary.idle,
		'--toolbar-button-primary-hover': theme.background.control.button.primary.hover,
		// The vendored Footer stylesheet reads these design tokens directly and
		// falls back to a light literal when they are undefined, which painted
		// every dialog footer light regardless of theme.
		'--background-surface-bg-surface-primary-idle': theme.background.surface.default,
		'--stroke-main-stroke-primary': theme.border.default,
		...(skin === 'high-contrast' ? {
			'--accent': mode === 'dark' ? '#ffffff' : '#000000',
			'--line': mode === 'dark' ? '#ffffff' : '#000000',
			'--bg': mode === 'dark' ? '#000000' : '#ffffff',
			'--panel': mode === 'dark' ? '#000000' : '#ffffff',
			'--control': mode === 'dark' ? '#000000' : '#ffffff',
			'--text': mode === 'dark' ? '#ffffff' : '#000000',
			'--muted': mode === 'dark' ? '#eeeeee' : '#222222',
			'--stage': '#000000',
			'--stage-raised': mode === 'dark' ? '#000000' : '#ffffff',
		} : {}),
		colorScheme: mode,
	}), [theme, mode, skin]);
}

// Button.css swaps the primary fill for :hover and for :active but paints the
// label from a single variable, so the colour has to stay readable on every
// fill the label is shown on rather than on the idle one alone. Where no text
// token clears AA on all three — the dark theme's pressed blue is the case —
// take the candidate whose worst fill reads best, so the weakest state is as
// strong as the token pair allows.
export function readablePrimaryButtonText(theme: {
	readonly background: { readonly control: { readonly button: { readonly primary: {
		readonly idle: string;
		readonly hover: string;
		readonly active: string;
	} } } };
	readonly foreground: { readonly text: { readonly primary: string; readonly inverse: string } };
}): string {
	const fills = theme.background.control.button.primary;
	const backgrounds = [fills.idle, fills.hover, fills.active];
	const candidates = [theme.foreground.text.primary, theme.foreground.text.inverse];
	let best = candidates[0];
	let bestRatio = -1;
	for (const candidate of candidates) {
		const ratio = backgrounds.reduce(
			(worst, background) => Math.min(worst, wcagContrastRatio(candidate, background)),
			Number.POSITIVE_INFINITY,
		);
		if (ratio > bestRatio) {
			best = candidate;
			bestRatio = ratio;
		}
	}
	return best;
}

export function useSiteTheme(): SkinMode {
	const readTheme = (): SkinMode => document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
	const [theme, setTheme] = useState(readTheme);

	useEffect(() => {
		if (typeof MutationObserver === 'undefined') return undefined;
		const observer = new MutationObserver(() => setTheme(readTheme()));
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
		return () => observer.disconnect();
	}, []);

	return theme;
}
