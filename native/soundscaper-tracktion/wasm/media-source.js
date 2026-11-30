/* SPDX-License-Identifier: AGPL-3.0-only */
/* global addToLibrary, tracktionMediaBinding:writable, wasmFS$backends, Module, HEAPU8 */

// WasmFS invokes these operations for JUCE readers and its file-cache threads.
addToLibrary({
	$tracktionMediaBinding: null,
	tracktion_file_size__deps: ['$wasmFS$backends'],
	tracktion_file_size__sig: 'dii',
	tracktion_file_size__proxy: 'sync',
	tracktion_file_size(backend, file) {
		return wasmFS$backends[backend].getSize(file);
	},
	tracktion_bind_media_source__deps: ['$wasmFS$backends', '$tracktionMediaBinding'],
	tracktion_bind_media_source__proxy: 'sync',
	tracktion_bind_media_source(backend, token, byteLength) {
		tracktionMediaBinding = token ? { token, byteLength } : null;
		if (wasmFS$backends[backend]) return;
		const files = new Map();
		wasmFS$backends[backend] = {
			allocFile(file) { files.set(file, tracktionMediaBinding); return 0; },
			freeFile(file) {
				const source = files.get(file);
				if (source) Module['tracktionReleaseMedia'](source.token);
				files.delete(file);
				return 0;
			},
			getSize(file) { return files.get(file)?.byteLength ?? 0; },
			read(file, pointer, length, position) {
				const source = files.get(file);
				if (!source) return -29; // EIO
				const count = Math.min(length, source.byteLength - position);
				if (count <= 0) return 0;
				return Module['tracktionReadMedia'](source.token, position, HEAPU8.subarray(pointer, pointer + count)) ? count : -29;
			},
		};
	},
	tracktion_bind_render_output__deps: ['$wasmFS$backends'],
	tracktion_bind_render_output__proxy: 'sync',
	tracktion_bind_render_output(backend) {
		wasmFS$backends[backend] = {
			allocFile(file) { return Module['tracktionRenderOutput']('allocate', file); },
			freeFile(file) { return Module['tracktionRenderOutput']('release', file); },
			getSize(file) { return Module['tracktionRenderOutput']('size', file); },
			read(file, pointer, length, position) {
				return Module['tracktionRenderOutput']('read', file, position, HEAPU8.subarray(pointer, pointer + length));
			},
			write(file, pointer, length, position) {
				return Module['tracktionRenderOutput']('write', file, position, HEAPU8.subarray(pointer, pointer + length));
			},
		};
	},
	_wasmfs_jsimpl_alloc_file__proxy: 'sync',
	_wasmfs_jsimpl_free_file__proxy: 'sync',
	_wasmfs_jsimpl_read__proxy: 'sync',
	_wasmfs_jsimpl_write__proxy: 'sync',
});
