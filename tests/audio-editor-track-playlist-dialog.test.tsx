/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useSyncExternalStore } from 'react';
import TrackPlaylistsDialog from '../src/common/editor/ui/dialogs/TrackPlaylistsDialog.tsx';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createClipboardCustody } from './helpers/clipboard-source-custody.ts';
import { mountControllerDataDom, waitForControllerDataState } from './helpers/controller-data-dom.ts';
import { reactProps } from './helpers/react-test-dom.ts';

test('playlist choices distinguish identical saved names across activation', async context => {
	const { controller, open, store } = await createClipboardCustody(context);
	const trackId = 'voice';
	const project = createSoundscaperProject({ id: 'named-playlists', tracks: [{ id: trackId, type: 'audio' }] });
	await open(project, new Map());
	controller.actions.timeline.selectTrack(trackId);
	const { create, activate } = controller.actions.trackPlaylists;
	const first = await create(trackId, 'Dialogue edit', 'empty', 'Original');
	const second = await create(trackId, 'Dialogue edit', 'duplicate', 'Original');
	const authoredSuffix = await create(trackId, 'Dialogue edit (2)', 'empty', 'Original');
	const authoredMarker = await create(trackId, 'Original (active)', 'empty', 'Original');
	const original = readTrackPlaylists(controller.project)[0]?.playlists[0];
	assert.ok(original);
	await activate(trackId, original.id);

	const fixture = mountControllerDataDom();
	function Dialog() {
		const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
		const activeProject = snapshot.project;
		assert.ok(validateSoundscaperProject(activeProject));
		return <TrackPlaylistsDialog controller={controller} snapshot={{ ...snapshot, project: activeProject }} copy={ENGLISH_COPY} onClose={() => undefined} />;
	}
	const options = () => fixture.dom.one('select').options.map(option => [option.value, option.textContent]);
	try {
		await fixture.render(<Dialog />);
		assert.deepEqual(options(), [[original.id, 'Original (2) (active)'], [first, 'Dialogue edit'],
			[second, 'Dialogue edit (3)'], [authoredSuffix, 'Dialogue edit (2)'], [authoredMarker, 'Original (active)']]);
		await act(async () => {
			void reactProps(fixture.dom.one('select')).onChange({ currentTarget: { value: second } });
		});
		assert.equal(fixture.dom.one('input').value, 'Dialogue edit');
		const activateButton = fixture.dom.container.querySelectorAll('button').find(button => button.textContent === 'Activate playlist');
		assert.ok(activateButton);
		await act(async () => {
			void reactProps(activateButton).onClick();
			await waitForControllerDataState(controller, state => readTrackPlaylists(state.project)[0]?.activeId === second,
				'the second saved dialogue edit becomes active');
		});
		assert.deepEqual(options(), [[original.id, 'Original'], [first, 'Dialogue edit'],
			[second, 'Dialogue edit (3) (active)'], [authoredSuffix, 'Dialogue edit (2)'], [authoredMarker, 'Original (active)']]);
		await act(async () => { await controller.actions.project.flush(); });
		const stored = readTrackPlaylists(await store.loadProject(project.id))[0];
		assert.deepEqual(stored?.playlists.map(playlist => [playlist.id, playlist.name]), [[original.id, 'Original'],
			[first, 'Dialogue edit'], [second, 'Dialogue edit'], [authoredSuffix, 'Dialogue edit (2)'], [authoredMarker, 'Original (active)']]);
	} finally {
		await fixture.dispose();
	}
});
