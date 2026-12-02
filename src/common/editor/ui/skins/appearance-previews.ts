/* SPDX-License-Identifier: GPL-3.0-only
 * Copyright (C) 2021 MuseScore BVBA and others.
 * Adapted from Audacity's ThemeSample.qml: QML geometry translated to SVG,
 * with Soundscaper skin tokens. See previews/NOTICE.md for provenance.
 */
import type { SkinId } from '../../skin-preferences.ts';
import { resolveSkinTheme } from './skin-themes.ts';

/** Audacity's theme sample: inset window, text card and neutral/accent buttons. */
export function appearancePreview(skin: SkinId, mode: 'light' | 'dark'): string {
	const theme = resolveSkinTheme(skin, mode);
	if (skin === 'retro') return retroPreview(theme);
	const contrast = skin === 'high-contrast';
	const background = contrast ? mode === 'dark' ? '#000' : '#fff' : theme.background.surface.default;
	const panel = contrast ? background : theme.background.surface.elevated;
	const stroke = contrast ? mode === 'dark' ? '#fff' : '#000' : theme.border.default;
	const text = contrast ? stroke : theme.foreground.text.primary;
	const button = contrast ? background : theme.background.control.button.secondary.idle;
	const accent = contrast ? stroke : theme.accent.primary;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 88 64" fill="none">
<rect width="88" height="64" rx="2" fill="${background}"/>
<path d="M12 8H88V62Q88 64 86 64H12Z" fill="${panel}" stroke="${stroke}"/>
<rect x="16" y="12" width="68" height="32" rx="2" fill="${background}" stroke="${stroke}"/>
<g fill="${text}"><rect x="23" y="19" width="54" height="3" rx="1.5"/><rect x="23" y="26" width="54" height="3" rx="1.5"/><rect x="23" y="33" width="36" height="3" rx="1.5"/></g>
<rect x="16" y="48" width="32" height="12" rx="2" fill="${button}" stroke="${stroke}"/>
<rect x="52" y="48" width="32" height="12" rx="2" fill="${accent}" stroke="${stroke}"/>
<rect x=".5" y=".5" width="87" height="63" rx="2" stroke="${stroke}"/>
</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function retroPreview(theme: ReturnType<typeof resolveSkinTheme>): string {
	const panel = theme.background.surface.elevated;
	const text = theme.foreground.text.primary;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 88 64" fill="none">
<rect width="88" height="64" fill="${theme.background.canvas.default}"/>
<rect x="8" y="7" width="72" height="50" fill="${panel}"/>
<path d="M8.5 56V7.5H79" stroke="#fff" stroke-opacity=".8"/>
<path d="M9 56.5H79.5V8" stroke="#151515"/>
<rect x="11" y="10" width="66" height="9" fill="#000080"/>
<path d="M15 14.5H43" stroke="#fff"/>
<rect x="13.5" y="23.5" width="61" height="14" fill="${theme.background.control.input.idle}" stroke="${theme.border.default}"/>
<path d="M18 28.5H61M18 32.5H43" stroke="${text}"/>
<rect x="18" y="42" width="23" height="10" fill="${theme.background.control.button.secondary.idle}"/>
<rect x="47" y="42" width="23" height="10" fill="${theme.background.control.button.primary.idle}"/>
<path d="M18.5 51V42.5H41M47.5 51V42.5H70" stroke="#fff" stroke-opacity=".8"/>
<path d="M19 51.5H40.5V43M48 51.5H69.5V43" stroke="#151515"/>
<path d="M25 46.5H34M54 46.5H63" stroke="${text}"/>
</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
