/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRuntimeMethodMap } from './runtime-types.ts';

/** Track and sink adapters dispatch through the installed render backend. */
export const engineRenderDispatchMethods = {
	renderMixToSink({ sink, ...options } = {}) {
		if (typeof sink !== 'function' && typeof sink?.write !== 'function') {
			return Promise.reject(new TypeError('A planar PCM sink function or object with write() is required.'));
		}
		const write = typeof sink === 'function' ? sink : sink.write.bind(sink);
		return this.renderMixRealtime({ ...options, onChunk: write });
	},

	renderTrack(trackId, options = {}) {
		if (!this.project?.tracks?.some(track => track.id === trackId)) {
			return Promise.reject(new Error('The requested track could not be found.'));
		}
		return this.renderMix({ ...options, trackId, includeMaster: false, respectMuteSolo: false });
	},

	renderTrackToSink(trackId, options = {}) {
		if (!this.project?.tracks?.some(track => track.id === trackId)) {
			return Promise.reject(new Error('The requested track could not be found.'));
		}
		return this.renderMixToSink({ ...options, trackId, includeMaster: false, respectMuteSolo: false });
	},
} satisfies EngineRuntimeMethodMap<'renderMixToSink' | 'renderTrack' | 'renderTrackToSink'>;
