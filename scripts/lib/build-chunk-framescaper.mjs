/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	FRAMESCAPER_PROJECT_COMMAND_CHUNK_TEST,
	FRAMESCAPER_PROJECT_FOUNDATION_CHUNK_TEST,
	FRAMESCAPER_SESSION_CLIPBOARD_CHUNK_TEST,
} from './build-chunk-tests.mjs';

/** @type {import('rolldown').CodeSplittingGroup[]} */
export const framescaperCompositionChunkGroups = [
	{
		name: 'framescaper-project-foundations',
		test: FRAMESCAPER_PROJECT_FOUNDATION_CHUNK_TEST,
		priority: 98,
		maxSize: 490_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'framescaper-project-commands',
		test: FRAMESCAPER_PROJECT_COMMAND_CHUNK_TEST,
		priority: 98,
		minSize: 0,
		maxSize: 490_000,
		includeDependenciesRecursively: false,
	},
	{
		// The product bootstrap and finishing dialogs already share these bindings.
		name: 'framescaper-finishing-actions',
		test: /src[\\/]framescaper[\\/]editor-(?:cube-lut-actions-finishing|motion-analysis-actions-finishing|selected-finishing-authoring-controller)\.ts$/u,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'framescaper-session-clipboard',
		test: FRAMESCAPER_SESSION_CLIPBOARD_CHUNK_TEST,
		priority: 98,
		maxSize: 490_000,
		includeDependenciesRecursively: false,
	},
];
