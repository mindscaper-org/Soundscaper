/* SPDX-License-Identifier: AGPL-3.0-only */

import { EDITOR_EFFECT_CONTRACT_CHUNK_TEST, EDITOR_PRESENTATION_CHUNK_TEST, EDITOR_PRODUCTION_METER_CHUNK_TEST } from './build-chunk-tests.mjs';

/** Scene values and CPU raster assets have distinct owners so lazy CanvasKit never initializes from the shell. */
const sharedFramescaperRuntimeModules = [
	'editor-project-history',
	'editor-project-runtime',
	'editor-capture-storage-runtime',
	'editor-project-store-foundation',
	'editor-project-repository',
	'editor-project-store',
	'editor-project-runtime-selection',
	'editor-current-clipboard-runtime',
	'editor-scape-image-project-publication',
	'editor-session-clipboard-image-attachments',
	'editor-session-video-proxy-detach',
	'editor-project-playback-projection',
	'editor-project-playback-retime',
	'editor-project-playback-admission',
	'editor-project-playback-finishing',
	'editor-project-playback-native-media',
	'editor-project-playback-assistance',
	'editor-project-playback',
	'editor-capture-deferred-binding',
	'editor-capture-runtime',
	'editor-project-sequence-sequence-actions',
	'editor-project-sequence-multicam-actions',
	'editor-project-retime-retime-actions',
];
const successorRuntimeModules = [
	'editor-project-successor-runtime-profile',
	'editor-project-successor-history',
	'editor-project-successor-history-custody',
	'editor-project-successor-session',
	'editor-project-successor-runtime',
	// Startup opens this repository; migration shares that same runtime owner.
	'editor-project-successor-repository',
	// Retained-original admission is shared with startup and migration.
	'editor-project-successor-archive',
	'editor-project-successor-archive-custody',
	'editor-project-successor-archive-record',
	'editor-project-successor-opaque',
	'editor-composition-link-owner-record',
	'editor-composition-link-records',
	'editor-composition-link-owner-repository',
	'editor-project-successor-media-roots',
	'editor-project-successor-store-adapter',
	'editor-project-successor-linked-timing',
	'editor-project-successor-hydration-media',
	'editor-project-successor-hydration',
	'editor-project-successor-playback',
	'editor-project-successor-environment',
	'editor-composition-link-pcm-source',
	'editor-composition-link-resources',
	'editor-composition-link-preview-controller',
	'editor-composition-link-preview-project',
	'editor-successor-controller',
	'editor-successor-native-input',
	'editor-scape-successor-native',
	'editor-composition-link-session',
	'editor-composition-link-placement',
];
export const motionChunkGroups = [
	{ name: 'framescaper-successor-native-delivery', priority: 119, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/](?:framescaper[\\/]editor-successor-native-(?:export|picture|audio(?:-lease)?|delivery-(?:adapter|contract|session))\.ts|common[\\/](?:editor[\\/]ui[\\/]FramescaperNativeDeliveryDialog\.tsx|i18n[\\/]framescaper-native-delivery-copy\.ts))$/ },
	{ name: 'framescaper-successor-foundations', priority: 118, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]framescaper[\\/](?:editor-project-successor(?:-(?:link|database|commands))?|editor-composition-link-(?:source|conform-core))\.ts$/ },
	{ name: 'framescaper-composition-links-dialog', priority: 117, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]common[\\/]editor[\\/]ui[\\/](?:FramescaperComposition(?:LinksDialog|ConformReview)\.tsx|framescaper-composition-(?:link|native)-connection\.ts)$/ },
	{ name: 'framescaper-successor-migration', priority: 117, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]common[\\/]editor[\\/]ui[\\/]framescaper-successor-migration-dialog\.tsx$/ },
	{ name: 'framescaper-source-rebind', priority: 116, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]framescaper[\\/](?:editor-project-(?:[^\\/]*-)?source-rebind|editor-multicamera-source-rebind-sequence)\.ts$/ },
	{ name: 'framescaper-successor-runtime', priority: 115, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: new RegExp(`src[\\\\/]framescaper[\\\\/](?:${successorRuntimeModules.join('|')})\\.ts$`) },
	// Both baseline and successor bootstraps already compose these modules. Keep
	// their eager owner separate from successor-only project and link authority.
	{ name: 'framescaper-shared-runtime', priority: 115, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: new RegExp(`src[\\\\/]framescaper[\\\\/](?:${sharedFramescaperRuntimeModules.join('|')})\\.ts$`) },
	{ name: 'framescaper-successor-bootstrap', priority: 114, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]common[\\/]editor[\\/]ui[\\/](?:FramescaperSuccessorBootstrap\.tsx|framescaper-successor-menu-binding\.ts)$/ },
	{ name: 'motion-link-page', priority: 113, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]common[\\/]editor[\\/]ui[\\/]composition-link[\\/]/ },
	{ name: 'motion-link-copy', priority: 112, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]common[\\/]i18n[\\/]editor-motion-link-bridge-copy\.ts$/ },
	{ name: 'motion-link-bridge', priority: 111, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]common[\\/]editor[\\/](?:motion-link-(?:wire|connection-urls)\.ts|controller[\\/]composition[\\/](?:motion-link-(?:window-bridge|connection|port)\.ts|internal[\\/]motion-link-(?:rpc|broadcast(?:-relay)?)\.ts))$/ },
	{ name: 'motion-raster', priority: 101, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /(?:src[\\/]common[\\/]editor[\\/](?:motion-(?:canvaskit-[^\\/]+|effect-decoration)\.ts|controller[\\/]composition[\\/]motion-(?:raster-runtime|preview-(?:backend|render-session|worker-backend))\.ts)|config[\\/]motionscaper-raster-runtime\.json|node_modules[\\/](?:canvaskit-wasm|@fontsource[\\/]inter)[\\/])/ },
	{ name: 'motion-aep-import', priority: 101, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		test: /src[\\/]common[\\/]editor[\\/](?:aepx?-[^\\/]+\.ts|controller[\\/]import[\\/]native-aep-import\.ts|ui[\\/]motionscaper[\\/]MotionAepImportDialog\.tsx)$/ },
	{ name: 'motion-domain', priority: 100, minSize: 0, maxSize: 400_000, includeDependenciesRecursively: false,
		// The preview client's private request lifecycle helpers share its lazy protocol owner.
		test: /src[\\/]common[\\/]editor[\\/](?:motion-(?!canvaskit-)[^\\/]+|storage[\\/]motion-asset-(?:repository|staging)|controller[\\/](?:composition[\\/](?:motion-preview-client|internal[\\/]motion-preview-worker-(?:watchdog|drain))|track-audio[\\/]motion-audio-preview|export[\\/](?:internal[\\/])?motion-[^\\/]+))\.ts$/ },
];

/**
 * A separate bridge entry needs its own copy owner. Single-entry editors read
 * only the shared inventory, so its table stays in the existing editor-copy owner.
 * @param {import('rolldown').CodeSplittingGroup[]} chunkGroups
 * @param {{ compositionLinkEntry: boolean, productId?: string, framescaperLine?: 'baseline' | 'successor' }} composition
 * @returns {import('rolldown').CodeSplittingGroup[]}
 */
export function motionChunkGroupsForBuild(chunkGroups, { compositionLinkEntry, productId, framescaperLine = 'baseline' }) {
	if (productId !== 'framescaper' && productId !== 'soundscaper') {
		return compositionLinkEntry ? chunkGroups : chunkGroups.filter(group => group.name !== 'motion-link-copy');
	}
	const baselineFramescaper = productId === 'framescaper' && framescaperLine === 'baseline';
	const sharedGroups = new Set(['editor-presentation', 'editor-production-meter']);
	const baselineExcludedGroups = new Set(['motion-raster', 'framescaper-shared-runtime']);
	return chunkGroups.filter(group => !sharedGroups.has(group.name)
		&& (compositionLinkEntry || group.name !== 'motion-link-copy')
		&& (!baselineFramescaper || !baselineExcludedGroups.has(group.name))).map(group => {
		if (productId === 'framescaper' && group.name === 'editor-scape-archive-bytes' && group.test instanceof RegExp) {
			// Both Framescaper lines read the Scape archive envelope and byte adapters at startup.
			const archiveInputs = /src[\\/]common[\\/]scape[\\/](?:archive-byte-source|archive-envelope|asset-bytes|expanded-byte-budget)\.ts$/u;
			return { ...group, test: new RegExp(`${group.test.source}|${archiveInputs.source}`) };
		}
		if (baselineFramescaper && group.name === 'site-entry') return { ...group, test: undefined, priority: 110 };
		if (baselineFramescaper && group.name === 'framescaper-source-rebind' && group.test instanceof RegExp) return {
			...group,
			name: 'framescaper-native-scape',
			// The baseline Scape runtime rebinds sources and validates their shared asset plans.
			test: new RegExp(`${group.test.source}|${/src[\\/]framescaper[\\/]editor-scape-(?:native|assets(?:-finishing)?|asset-(?:plan|import)-finishing|durable-asset-plan-core)\.ts$/.source}`),
		};
		// Audio and video previews both use the presentation contracts.
		if (group.name === 'editor-effect-contracts') return {
			...group,
			test: new RegExp(`${EDITOR_EFFECT_CONTRACT_CHUNK_TEST.source}|${EDITOR_PRESENTATION_CHUNK_TEST.source}`),
		};
		// Engine disposal eagerly uses the production meter session.
		if (group.name === 'editor-engine' && group.test instanceof RegExp) return {
			...group,
			test: new RegExp(`${group.test.source}|${EDITOR_PRODUCTION_METER_CHUNK_TEST.source}`),
		};
		return group;
	});
}
