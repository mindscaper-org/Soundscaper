/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { IMPORT_FILE_EXTENSIONS } from '../../src/common/editor/import-file-extensions.ts';
import { loadGuideSources, loadReferenceSources, renderAudioFileGuideDocuments } from '../../scripts/lib/docs-reference-generator.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const nonAudio = new Set([
	'.cue', '.txt', '.srt', '.vtt', '.mid', '.midi', '.gro', '.edl', '.otio', '.fcpxml', '.omf', '.omfi', '.aaf', '.adl', '.adl.zip',
	'.ardour', '.scraft', '.scraftz', '.ptx', '.ptf', '.pts', '.nhsx', '.rpp',
]);

const [guideSources, runtime] = await Promise.all([loadGuideSources(root), loadReferenceSources(root)]);
const pages = renderAudioFileGuideDocuments(guideSources, runtime);

test('the conversion section covers concrete audio inputs and outputs with a route per file format', () => {
	const index = pages.get('convert-and-edit-files/index.md');
	assert.match(index, /^---\ntitle: "How to convert and edit files"/u);
	const guides = [...pages].filter(([name]) => !name.endsWith('/index.md'));
	for (const [name, text] of guides) {
		assert.match(text, /^---\ntitle: "How to convert and edit .+ files"/u);
		assert.match(text, /^diataxis: how-to$/mu);
		assert.ok(index.includes(`](/guides/${name.slice(0, -3)}/)`), `${name} is linked from the section`);
	}
	for (const extension of IMPORT_FILE_EXTENSIONS.filter(extension => !nonAudio.has(extension))) {
		assert.ok(index.includes(`\`${extension}\``), `missing input suffix ${extension}`);
	}
	for (const descriptor of Object.values(runtime.media.MEDIA_EXPORT_FORMATS).filter(format => format.extension)) {
		assert.ok(guides.some(([, text]) => text.includes(`- **${descriptor.label}**`)), `missing output ${descriptor.id}`);
	}
	assert.match(pages.get('convert-and-edit-files/sd2.md'), /Sound Designer II[\s\S]+desktop/iu);
	assert.doesNotMatch(index, /Custom FFmpeg|\.mid`|\.rpp`/u);
});

test('conversion guides name the actual editor controls and describe format-specific limits', () => {
	const get = (slug) => pages.get(`convert-and-edit-files/${slug}.md`);
	const wav = get('wav');
	assert.match(wav, /\*\*File → Import\*\*[\s\S]*\*\*Edit → Remove special → Trim audio outside selection\*\*[\s\S]*\*\*File → Export audio\*\*/u);
	assert.match(wav, /\*\*Format\*\* to \*\*Uncompressed audio\*\*[\s\S]*\*\*Header\*\* to \*\*WAV\*\*/u);
	assert.match(get('m4a'), /\*\*AAC mode\*\*/u);
	assert.match(get('mp3'), /Lossy/u);
	assert.match(get('raw'), /\*\*Tools → Import raw data\*\*[\s\S]*sample rate/iu);
	assert.doesNotMatch(get('raw'), /\*\*File → Import\*\*/u, 'headerless inputs need the raw import dialog');
	assert.match(get('vox'), /\*\*Encoding\*\* to \*\*Dialogic VOX ADPCM\*\*/u);
	assert.doesNotMatch(get('vox'), /import-only/u, 'raw export can write Dialogic VOX ADPCM');
	const rex = get('rex');
	assert.match(rex, /import-only/iu);
	assert.match(rex, /\*\*File → Export audio\*\*[\s\S]*\*\*WAV\*\*/u);
	assert.doesNotMatch(rex, /## Convert to REX/u);
});
