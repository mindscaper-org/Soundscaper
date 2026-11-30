/* SPDX-License-Identifier: AGPL-3.0-only */

import { DESIGN_SYSTEM_EDITOR_SHELL_COMPONENT_CHUNK_TEST, EDITOR_VARISPEED_CONTROL_CHUNK_TEST } from './build-chunk-tests.mjs';

/** @type {import('rolldown').CodeSplittingGroup[]} */
export const EDITOR_UI_CHUNK_GROUPS = [
	{
		// The palette is mounted only when its workspace panel is opened.
		name: 'editor-macros-palette',
		test: /src[\\/]common[\\/]editor[\\/]ui[\\/]workspace[\\/]MacrosPalette(?:WorkspacePanel\.jsx|Panel\.(?:tsx|css))$/,
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// The optional piano roll and the upstream note widgets initialize together.
		// Letting the shell claim the host while its widgets follow the lazy entry
		// creates an emitted initialization cycle before the editor can mount.
		name: 'editor-midi-piano-roll',
		test: /(?:src[\\/]common[\\/]editor[\\/]ui[\\/]workspace[\\/](?:PianoRollWorkspacePanel\.(?:tsx|css)|MidiNote(?:NumberField|Picker)\.tsx|midi-panel-projection\.ts)|vendor[\\/]audacity-design-system[\\/]components[\\/]src[\\/](?:PianoRoll|NoteRect)[\\/])/,
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// The optional toolbar adapter and its upstream component initialize together.
		name: 'editor-varispeed-control',
		test: EDITOR_VARISPEED_CONTROL_CHUNK_TEST,
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Components used by the ready editor shell belong to that consumer. Components
		// reached only by a lazy dialog remain unowned and follow the dialog instead of
		// being hoisted into a broad shared vendor chunk.
		name: 'editor-shell-design-components',
		test: DESIGN_SYSTEM_EDITOR_SHELL_COMPONENT_CHUNK_TEST,
		priority: 94,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
];
