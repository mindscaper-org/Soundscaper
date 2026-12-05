/* SPDX-License-Identifier: AGPL-3.0-only */

// These lazy, Vite-managed runtimes are owned by the built editor. The routed
// storage and image fixtures do not load a synthesizer.
export const editorFixtureMidiAssets = Object.freeze([
	'js-synthesizer/externals/libfluidsynth-2.4.6.js',
	'libadlmidi-js/dist/libadlmidi.nuked.slim.core.js?url',
	'libadlmidi-js/dist/libadlmidi.nuked.slim.core.wasm?url',
]);
