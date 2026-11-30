/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

export const maximumTracktionEditBytes = 16 * 1024 * 1024;

type Attributes = Readonly<Record<string, string | number | boolean>>;

export function colour(color: string): Attributes {
	return /^#[\da-f]{6}$/iu.test(color) ? { colour: `ff${color.slice(1)}` } : {};
}

export function element(tag: string, attributes: Attributes, content?: string): string {
	const props = Object.entries(attributes).map(([key, value]) => {
		const text = typeof value === 'boolean' ? String(Number(value)) : String(value);
		return ` ${key}="${escapeAttribute(text)}"`;
	}).join('');
	return content === undefined ? `<${tag}${props}/>` : `<${tag}${props}>\n${content}\n</${tag}>`;
}

export function tracktionPluginCpuKey(xml: string, key: string): string {
	if (key.length > 384 || !xml.startsWith('<PLUGIN ')) return xml;
	return `<PLUGIN soundscaperCpuProfileKey="${escapeAttribute(key)}"${xml.slice('<PLUGIN'.length)}`;
}

function escapeAttribute(text: string): string {
	for (const character of text) {
		const value = character.codePointAt(0)!;
		if ((value < 32 && character !== '\t' && character !== '\r' && character !== '\n')
			|| (value >= 0xd800 && value <= 0xdfff) || value === 0xfffe || value === 0xffff) {
			throw new UnsupportedTracktionProjection('A Soundscaper name contains a character that Tracktion cannot save.');
		}
	}
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
		.replaceAll('\t', '&#9;').replaceAll('\n', '&#10;').replaceAll('\r', '&#13;');
}
