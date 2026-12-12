/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { APPLICATION_MENU_REFERENCE_BY_ID } from '../../src/common/editor/ui/application-menu-reference.ts';
import { LOCAL_AUDIO_BROWSER_COPY } from '../../src/common/i18n/editor-local-audio-browser-copy.ts';

const root = new URL('../src/content/docs/', import.meta.url);
const guidePath = 'soundscaper/browse-and-place-local-audio';

test('the local audio how-to covers audition, placement, and reopening a favorite with current controls', async () => {
	const page = await readFile(new URL(`${guidePath}.md`, root), 'utf8');
	const command = APPLICATION_MENU_REFERENCE_BY_ID['browse-local-audio'];
	assert.ok(command);
	assert.match(page, /^---\ntitle: .+\ndescription: .+\ndiataxis: how-to\n/u);
	assert.ok(command.locations.some(location => page.includes(`**${location} > ${command.label}**`)));
	for (const label of [LOCAL_AUDIO_BROWSER_COPY.chooseFolder, LOCAL_AUDIO_BROWSER_COPY.addToTimeline,
		LOCAL_AUDIO_BROWSER_COPY.favoriteFolder, LOCAL_AUDIO_BROWSER_COPY.favorites, LOCAL_AUDIO_BROWSER_COPY.unfavoriteFolder]) {
		assert.ok(page.includes(`**${label}**`), `Document the ${label} control.`);
	}
	assert.match(page, /preview controls/u);
	assert.match(page, /[Dd]rag .+ onto .+ track/u);
	assert.match(page, /\n## Check the result\n\n[^#]+clip/u);
	assert.match(page, /original folder/u, 'Explain what to reselect when a favorite asks for access.');
});

test('the handbook import overview links readers to the local audio workflow', async () => {
	const page = await readFile(new URL('projects-and-data/import-and-export.md', root), 'utf8');
	assert.ok(page.includes(`](/${guidePath}/)`));
});
