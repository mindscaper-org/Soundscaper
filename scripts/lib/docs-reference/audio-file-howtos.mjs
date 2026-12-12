/* SPDX-License-Identifier: AGPL-3.0-only */

import { compareText, page, table } from './markdown.mjs';

// Some export choices are encodings of the same file format. Give them one
// page so a reader can compare those choices without guessing from a suffix.
const GUIDE_ID = Object.freeze({
	'aac-adts': 'aac', 'aac-m4a': 'm4a', 'he-aac-m4a': 'm4a', 'alac-m4a': 'alac',
	'g711-alaw': 'g711', 'g711-mulaw': 'g711', g726le: 'g726',
	mat4: 'mat', mat5: 'mat', 'mp2-lsf': 'mp2', 'wav-legacy': 'wav', wavex: 'wav',
});
const GUIDE_NAME = Object.freeze({ aac: 'AAC', m4a: 'M4A', alac: 'ALAC', g711: 'G.711', mat: 'MAT' });
const GUIDE_LINK = '/guides/';

function groupFormats(imports, audioFormats, exportPaths) {
	const groups = new Map();
	for (const [id, input] of Object.entries(imports)) {
		const slug = GUIDE_ID[id] ?? id;
		const group = groups.get(slug) ?? {
			slug, name: GUIDE_NAME[slug] ?? imports[slug]?.name ?? input.name,
			inputExtensions: new Set(), notes: new Set(), outputs: [], raw: false, desktopOnly: false,
		};
		for (const extension of input.extensions) group.inputExtensions.add(extension);
		if (input.note) group.notes.add(input.note);
		group.raw ||= input.raw === true;
		group.desktopOnly ||= input.desktopOnly === true;
		groups.set(slug, group);
	}
	for (const descriptor of Object.values(audioFormats)) {
		if (descriptor.id === 'custom-ffmpeg') continue;
		const group = groups.get(GUIDE_ID[descriptor.id] ?? descriptor.id);
		const path = exportPaths.get(descriptor.id);
		if (!group || !path || !descriptor.extension) {
			throw new Error(`Audio format ${descriptor.id} needs a reviewed file guide and export path.`);
		}
		group.outputs.push({ descriptor, ...path });
	}
	return [...groups.values()].sort((left, right) => compareText(left.name.toLowerCase(), right.name.toLowerCase()));
}

function extensionList(extensions) {
	return [...extensions].sort(compareText).map(extension => `\`.${extension}\``).join(', ');
}

function titleFor({ name }) {
	return `How to convert and edit ${name} files`;
}

function setExportChoices({ choices }) {
	return `set ${choices.map(([control, option]) => `**${control}** to **${option}**`).join(', then ')}`;
}

function destinationOption(output) {
	const { descriptor, availability } = output;
	const { id, label, extension, lossless, maximumChannels } = descriptor;
	const settings = id === 'wav' ? 'selected by default' : setExportChoices(output);
	const fidelity = lossless === true ? 'Lossless.' : lossless === false ? 'Lossy.' : 'Fidelity depends on the encoding.';
	const channels = maximumChannels ? ` Up to ${maximumChannels} ${maximumChannels === 1 ? 'channel' : 'channels'}.` : '';
	return `- **${label}** (\`.${extension}\`) — ${settings}. ${fidelity}${channels}${availability ? ` ${availability}` : ''}`;
}

function inputStep(format) {
	if (format.raw) {
		return 'Choose **Tools → Import raw data** and select the file. Set **Sample format**, **Sample rate**, and the applicable channel, byte order, and offset fields from the source settings. Choose **Import**.';
	}
	return `Choose **File → Import** and select your file (${extensionList(format.inputExtensions)}). The audio appears as a clip on the timeline.`;
}

function renderFormat(format, order, section, alternateOutput) {
	const canExport = format.outputs.length > 0;
	const { name } = format;
	const exportStep = alternateOutput.descriptor.id === 'wav'
		? 'Choose **File → Export audio**, then **Export**. WAV is selected by default.'
		: `Choose **File → Export audio**. To convert to ${alternateOutput.descriptor.label}, ${setExportChoices(alternateOutput)} and choose **Export**.`;
	const description = canExport
		? `Edit ${name} files in Soundscaper and convert audio to or from this format.`
		: `Open and edit ${name} files in Soundscaper and export the result in a supported format.`;
	const body = [
		format.desktopOnly ? 'Open Soundscaper Desktop.' : '[Open Soundscaper](https://soundscaper.org/en/) or launch Soundscaper Desktop.',
		'',
		...[...format.notes].flatMap(note => [note, '']),
		...(!canExport ? ['Soundscaper supports these files as an import-only format. Export the edited audio to WAV or another supported output format.', ''] : []),
		'## Import, edit, and convert the file',
		'',
		`1. ${inputStep(format)}`,
		'2. **Optional** — Edit the audio like any other clip. For example, to keep just part of the recording, select that time range and press **Ctrl+T** (**Cmd+T** on macOS), or choose **Edit → Remove special → Trim audio outside selection**.',
		`3. ${exportStep}`,
		'4. Save the rendered file. Open it in your player and check the edit, duration, and sound.',
		'',
		...(canExport ? [
			`## Convert another file to ${name} or save an edited copy`,
			'',
			'Import your source audio and make any edits. In **File → Export audio**, use the settings below, then choose **Export**.',
			'',
			...format.outputs.map(destinationOption),
			'',
		] : []),
		'Save a Soundscaper project to keep editable tracks and clips for later.',
		'',
		`[Browse conversion guides](${GUIDE_LINK}${section.slug}/) · [Export formats](/reference/generated/formats/) · [Project files](/projects-and-data/project-files/)`,
	].join('\n');
	return page({ title: titleFor(format), description, order, body, diataxis: 'how-to' });
}

function renderSection(formats, section) {
	const rows = formats.map(format => {
		const extensions = new Set([...format.inputExtensions, ...format.outputs.map(({ descriptor }) => descriptor.extension)]);
		return [
			`[${titleFor(format)}](${GUIDE_LINK}${section.slug}/${format.slug}/)`,
			extensionList(extensions),
			format.outputs.length ? 'Import and export' : 'Import only',
		];
	});
	const body = [
		'Choose a guide for the file you have or the format you want to create. When formats share a suffix, use the codec or container name to pick the guide.',
		'',
		table(['Guide', 'File extensions', 'Soundscaper support'], rows),
		'',
		'[Import and export overview](/projects-and-data/import-and-export/) · [Export formats reference](/reference/generated/formats/)',
	].join('\n');
	return page({ title: section.title, description: section.description, order: 0, label: 'Overview', body });
}

export function renderAudioFileGuidePages({ section, imports, audioFormats, exportPaths }) {
	const formats = groupFormats(imports, audioFormats, exportPaths);
	const wav = formats.find(({ slug }) => slug === 'wav').outputs.find(({ descriptor }) => descriptor.id === 'wav');
	const mp3 = formats.find(({ slug }) => slug === 'mp3').outputs[0];
	return new Map([
		[`${section.slug}/index.md`, renderSection(formats, section)],
		...formats.map((format, index) => [
			`${section.slug}/${format.slug}.md`,
			renderFormat(format, index + 1, section, format.slug === 'wav' ? mp3 : wav),
		]),
	]);
}
