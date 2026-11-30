/* SPDX-License-Identifier: AGPL-3.0-only */
import { readFile } from 'node:fs/promises';

/** Expose the pinned upstream single-file module without eval, blobs or a global script loader. */
export function fluidSynthModulePlugin() {
	return { name: 'soundscaper-fluid-synth-module', enforce: 'pre',
		async load(id) {
			if (!id.replaceAll('\\', '/').endsWith('/js-synthesizer/externals/libfluidsynth-2.4.6.js')) return null;
			const upstream = await readFile(id, 'utf8');
			const embedded = upstream.match(/"data:application\/octet-stream;base64,([A-Za-z0-9+/=]+)"/u);
			const initializer = 'var Module=typeof Module!="undefined"?Module:{};';
			if (!embedded || !upstream.startsWith(initializer)) throw new Error('The pinned FluidSynth runtime changed its WASM initializer.');
			const reference = this.emitFile({ type: 'asset', name: 'libfluidsynth-2.4.6.wasm', source: Buffer.from(embedded[1], 'base64') });
			const module = upstream.slice(initializer.length).replace(embedded[0], 'wasmAssetUrl');
			return `
const wasmAssetUrl = import.meta.ROLLUP_FILE_URL_${reference};
let initialization;
export default function loadFluidSynth() {
	initialization ??= initialize().catch(error => { initialization = undefined; throw error; });
	return initialization;
}
async function initialize() {
	const response = await fetch(wasmAssetUrl);
	if (!response.ok) throw new Error('The FluidSynth WASM runtime could not be loaded.');
	const Module = { wasmBinary: new Uint8Array(await response.arrayBuffer()) };
	${module}
	return Module;
}
`;
		},
	};
}
