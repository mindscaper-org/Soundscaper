// @ts-check
/* SPDX-License-Identifier: AGPL-3.0-only */

import { fileURLToPath } from 'node:url';

const AUDACITY_WORKER_ENTRY = fileURLToPath(new URL('../../src/common/editor/aup4-worker.js', import.meta.url)).replaceAll('\\', '/');

/** Saxes and the XML character tables it imports inside maintained workers. */
export const WORKER_XML_VENDOR_CHUNK_TEST = /node_modules[\\/](?:saxes|xmlchars)[\\/]/;

/** Effect metadata and the dependency-closed canonical copy registry used by workers. */
export const WORKER_EFFECT_CONTRACT_CHUNK_TEST = /(?:src[\\/]common[\\/]i18n[\\/](?:(?:canonical-extras(?:-(?:audacity-(?:effects|presets)|standard-effects))?|locale)\.js|editor-(?:(?:project|recording)-recovery|match-eq|spatial-render)-copy\.ts)|src[\\/]common[\\/]editor[\\/]audacity-effects[\\/]audacity-filter-release\.ts|src[\\/]common[\\/]editor[\\/]staffpad[\\/]parameters\.js|src[\\/]common[\\/]editor[\\/]nyquist[\\/]audio-budget\.ts|src[\\/]common[\\/]editor[\\/]first-party-effects[\\/](?:hum-removal[\\/]definition\.ts|auto-tune[\\/](?:definition|realtime-contract|control-notes)\.ts|parametric-eq[\\/]coefficients\.ts|standard[\\/](?:definition|filters-definition|filters-coefficients|modulation-definition|noise-gate-definition|delay-definition|delay-pitch-admission|delay-selection-contract|parameter-range|effect-tail|nyquist-replacements|selection-contract)\.ts))$/;

/** Closed authored video-effect contracts and their inert scalar/geometry support.
 * Archive workers validate these recipes without importing UI or pixel consumers. */
export const WORKER_VIDEO_CONTRACT_CHUNK_TEST = new RegExp([
	/(?:^|[\\/])src[\\/]common[\\/]editor[\\/](?:stable-id\.js|video-effects\.js|(?:closed-domain-value|video-effect-closed-(?:creation|families-v1)|video-global-develop-v1|video-image-geometry-(?:v1|ffmpeg-v1)|video-chroma-develop-v1|video-black-white-mix-v1|video-hsl-mixer-v1|video-curves-v1|video-curve-(?:types|transfer)-v1|video-color-wheels-(?:v1|scalar-v1)|video-(?:lens-distortion|chromatic-aberration|defringe|optical-vignette)-v1|video-sharpen-(?:v1|ffmpeg-v1)|video-post-crop-vignette-(?:v1|ffmpeg-v1)|video-clarity-(?:v1|ffmpeg-v1)|video-noise-reduction-(?:v1|ffmpeg-v1)|video-grain-(?:v1|ffmpeg-v1)|video-texture-(?:v1|ffmpeg-v1)|video-dehaze-(?:v1|ffmpeg-v1)|video-original-alpha-ffmpeg-v1|imaging[\\/](?:image-geometry-v1|image-geometry-plan-v1|pixel-frame-contract-v1))\.ts)$/.source,
	/(?:^|[\\/])src[\\/]common[\\/]foundation[\\/]closed-domain-value\.ts$/.source,
].join('|'));

/** @type {import('rolldown').CodeSplittingGroup[]} */
export const workerChunkGroups = [
	{
		name: 'vendor-midi-synth-worker',
		test: /node_modules[\\/](?:libadlmidi-js|js-synthesizer)[\\/]/,
		priority: 101,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Only this worker's already-initial libraries share an owner. Keeping the
		// executable root separate prevents lazy recovery from importing it back.
		name(moduleId, context) {
			return context.getModuleInfo(AUDACITY_WORKER_ENTRY)?.isEntry && moduleId.replaceAll('\\', '/') !== AUDACITY_WORKER_ENTRY
				? 'audacity-project-worker' : null;
		},
		tags: ['$initial'],
		priority: 97,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Preview validation and the lazy raster loader both hash retained bytes.
		// A shared leaf must not live in the executable worker registration entry:
		// importing that entry from a lazy chunk can register a second listener.
		name: 'vendor-hashes-worker',
		test: /node_modules[\\/]@noble[\\/]hashes[\\/]/,
		priority: 101,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Recovery and streaming chunks share the database vocabulary. If that
		// vocabulary stays in the entry, importing it can execute the entry again
		// in WebKit and install a second dispatcher with its own empty project map.
		// Page recovery also shares CRC32 with snapshot writes. Keep that checksum
		// leaf here so the lazy recovery chunk cannot import the dispatcher entry.
		name: 'editor-audacity-project-core-worker',
		test: /src[\\/]common[\\/]editor[\\/](?:(?:audacity-binary-xml|aup[34]-(?:database|profile|conversion)(?:-[\w-]+)?)\.[jt]s|wavpack[\\/]pcm\.js)$/,
		priority: 97,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: true,
	},
	{
		name: 'vendor-sqlite-worker',
		test: /node_modules[\\/]@sqlite\.org[\\/]sqlite-wasm[\\/]/,
		priority: 100,
		maxSize: 400_000,
	},
	{
		// Keep the parser and its character tables under one explicit owner instead
		// of placing either by reachability. Non-recursive ownership keeps future
		// dependency growth from silently broadening this worker vendor surface.
		name: 'vendor-xml-worker',
		test: WORKER_XML_VENDOR_CHUNK_TEST,
		priority: 99,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Archive workers describe imported effects without running their DSP.
		// Keep that shared metadata and its complete copy dependency closure apart
		// from the database protocol, without absorbing their consumers recursively.
		// Delay capacity also reads StaffPad parameters; leaving that leaf unowned
		// creates a cycle back into the worker entry during contract initialization.
		name: 'editor-effect-contracts-worker',
		test: WORKER_EFFECT_CONTRACT_CHUNK_TEST,
		priority: 98,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Keep shared recipe admission away from the database protocol. Exact
		// static dependencies stay here so initialization never loops through
		// an importing worker entry; new render consumers remain independently owned.
		name: 'editor-video-contracts-worker',
		test: WORKER_VIDEO_CONTRACT_CHUNK_TEST,
		priority: 97,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Both Audacity database generations encode and decode typed XML records.
		// This dependency-closed codec has no imports back into the worker protocol.
		name: 'audacity-binary-xml-worker',
		test: /(?:^|[\\/])src[\\/]common[\\/]editor[\\/]audacity-binary-xml(?:\.js|-values\.ts)$/,
		priority: 96,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Recovery and streaming chunks share the database vocabulary. If that
		// vocabulary stays in the entry, importing it can execute the entry again
		// in WebKit and install a second dispatcher with its own empty project map.
		// Page recovery also shares CRC32 with snapshot writes. Keep that checksum
		// leaf here so the lazy recovery chunk cannot import the dispatcher entry.
		name: 'editor-audacity-project-core-worker',
		test: /src[\\/]common[\\/]editor[\\/](?:(?:aup[34]-(?:database|profile|conversion)(?:-[\w-]+)?)\.[jt]s|wavpack[\\/]pcm\.js)$/,
		priority: 95,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: true,
	},
];
