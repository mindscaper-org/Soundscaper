/* SPDX-License-Identifier: AGPL-3.0-only */

import { editorOptionalSurfaceModule, editorPath } from './build-chunk-tests.mjs';
import { mediaRetentionChunkGroups } from './build-chunk-media-retention.mjs';
import { fileSavingChunkGroups } from './build-chunk-file-saving.mjs';

// The dialog lifecycle is shared by all products. Giving its complete neutral
// closure one owner keeps optional photo dialogs out of the timeline shell,
// whose theme provider may otherwise acquire a privacy-route initialization
// back-edge through the reachability-placed musical time-code context.
export const EDITOR_DIALOG_FOUNDATION_CHUNK_TEST = /(?:src[\\/]common[\\/]editor[\\/]ui[\\/](?:AudioEditorDialogShell\.tsx|AudioEditorResizableSurface\.jsx|dialog-(?:escape-ownership|focus-ownership|drag-bounds|move-lifecycle)\.ts|file-input-selection\.ts|modal-native-range-keys\.ts|focus-restoration\.ts|resizable-surface-mouse-lifecycle\.ts|EditorNativeControls\.tsx|editor-native-controls\.css)$|(?:^|[\\/])vendor[\\/]audacity-design-system[\\/]components[\\/]src[\\/]DialogHeader[\\/])/;

export const HDR_MERGE_COPY_CHUNK_TEST = /src[\\/]common[\\/]i18n[\\/]image-hdr-merge-copy\.ts$/;

/** @type {import('rolldown').CodeSplittingGroup[]} */
export const editorUiChunkGroups = [
	...mediaRetentionChunkGroups,
	...fileSavingChunkGroups,
	{
		// IDs, safe text, cancellation, ordering, worker lifetimes, file failures
		// and closed value/archive validation share no product domain imports. One neutral owner
		// avoids timeline passengers and preserves startup request ceilings.
		// Shared ID/record validation and preview geometry/byte admission are inert scalar leaves.
		// Shared file-failure identities and their literal labels must not acquire
		// timeline or broad catalog co-owners when a byte codec reports bad input.
		name: 'editor-neutral-foundations',
		test: new RegExp([
			/src[\\/]common[\\/](?:editor[\\/](?:platform[\\/]bounded-transfer\.ts|(?:abort-error|abort-race|desktop-read-profile|closed-domain-value|code-unit-order|error-diagnostic-message|exact-record-id-index|file-validation-failure|format-file-(?:failure|parser-failure)|image-export-graphic-request|image-export-text-v1|native-media-plan-canonical-form|pcm-stream-settlement|photo-library-develop-(?:(?:proxy|original|full-resolution|mask-raster)-port-v1|proxy-port-v2|original-current-v1)|photo-library-saved-collection-port-v1|project-validation-primitives|published-project-binary|safe-visual-text|unicode-scalar-text|scape-archive-limits|scape-blob-budget|scape-literal-json-keys|scape-project-format|video-preview-capture-admission|web-file-limit-failure|worker-error-transport|worker-protocol|worker-request-broker)\.ts|stable-id\.js)|i18n[\\/](?:editor-(?:file-validation|format-file-failure|id3-metadata)-copy|editor-copy-(?:scope|origin))\.ts)$/.source,
			/src[\\/]common[\\/](?:foundation[\\/](?:abort-error|abort-race|closed-domain-value)|scape[\\/]archive-limits)\.ts$/.source,
		].join('|')),
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Photo and timeline bootstraps share themes and component copy. File codecs
		// that report errors can load the neutral foundations without React or UI.
		name: 'editor-appearance',
		test: /src[\\/]common[\\/](?:editor[\\/](?:controller[\\/]preferences[\\/]skin-preview\.ts|skin-preferences\.ts|ui[\\/](?:EditorComponentCopyProvider\.tsx|editor-theme\.ts|theme-contrast\.ts|skins[\\/](?:EditorSkinProvider\.tsx|skin-themes\.ts)))|i18n[\\/]editor-design-system-copy\.ts)$/,
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// The photo shell composes scalar selection, culling, review and name demands.
		// Sharing the broad timeline controller owner makes those few imports pull
		// video commands, storage and effect copy into an otherwise isolated shell.
		name: 'editor-photo-library-scalars',
		test: new RegExp([
			/src[\\/]common[\\/]editor[\\/]controller[\\/]shared[\\/]photo-library-(?:definition-reader|develop-command(?:-v2)?|develop-workflow-v[12]|develop-settings-intent(?:-v2)?|develop-settings-workflow-v[12]|selection-v1|culling-v1|cull-advance-v1|compare-v1|survey-v1|import-gesture-v1|backup-save-v1|original-recovery-v1|restore-v1|workflow-slot(?:-v2)?|query-navigation|saved-command)\.ts$|src[\\/]common[\\/]editor[\\/]controller[\\/]composition[\\/]lightscaper-desktop-(?:lifecycle|archive-open-current-v1)\.ts$|src[\\/]common[\\/]editor[\\/]desktop-lightscaper-archive-open-contract-current-v1\.ts$/.source,
			/src[\\/]common[\\/]editor[\\/]controller[\\/](?:shared[\\/](?:photo-library-(?:(?:raw-development-authoring|develop-command|develop-workflow|workflow-slot|develop-settings-intent|develop-settings-workflow)-current-v1|develop-command-v3|culling-workflow-v1)|internal[\\/]photo-library-(?:develop-command|develop-workflow|workflow-slot|develop-settings-workflow)-kernel-v1)|composition[\\/](?:lightscaper-photo-backend-switch-current-v1|photo-library-linked-(?:commands|watch)-current-v1))\.ts$/.source,
		].join('|')),
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Presentation is reached only after an optional photo or Frame preview opens.
		// Keep its body/canvas owner apart from the scalar bootstrap controller.
		name: 'editor-pixel-preview-presentation',
		test: /src[\\/]common[\\/]editor[\\/](?:controller[\\/]shared[\\/](?:pixel-preview-presentation-v1|photo-library-develop-presentation-(?:v[12]|current-v1)|image-develop-draft-presentation-v1|image-brush-mask-authoring-v1|photo-library-brush-mask-authoring-v1|(?:image|photo-library)-repair-spots-authoring-v1|internal[\\/](?:image-repair-spots-authoring-kernel-v1|photo-library-develop-(?:presentation-kernel-v1|linear-presentation-v1|(?:raw|proof)-presentation-current-v1)))|imaging[\\/]photo-develop-display-frame-v1|photo-develop-mask-display-v1|image-brush-mask-resource-port-v1)\.ts$/,
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Text controls and full glyph copy stay behind the existing export menus.
		name: 'editor-export-text-dialog',
		test: /src[\\/]common[\\/](?:i18n[\\/]image-export-text-copy\.ts|editor[\\/]ui[\\/]PhotoTextWatermarkFields\.tsx)$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Full shared watermark presentation is reached through the export dialogs.
		name: 'editor-export-graphic-dialog',
		test: /src[\\/]common[\\/](?:i18n[\\/]image-export-graphic-copy\.ts|editor[\\/]ui[\\/]GraphicWatermarkFields\.tsx)$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Both product menus read these inert labels before the HDR dialog opens.
		// They must not acquire the complete timeline catalog's co-owned modules.
		name: 'editor-hdr-merge-copy',
		test: HDR_MERGE_COPY_CHUNK_TEST,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'lightscaper-editor-copy',
		test: /src[\\/]common[\\/](?:i18n[\\/]lightscaper-(?:editor|desktop-close|develop-menu|photo-(?:(?:png|jpeg)-export-menu|framescaper-handoff-menu|raw-preview)|metadata-query|saved-filter|restore)-copy\.ts|editor[\\/]ui[\\/]lightscaper[\\/]use-lightscaper-editor-copy\.ts)$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'lightscaper-photo-batch-export-menu-copy',
		test: /src[\\/]common[\\/]i18n[\\/]lightscaper-photo-batch-export-menu-copy\.ts$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Full editable-copy guidance is loaded only with the File Photo dialog.
		name: 'lightscaper-photo-framescaper-handoff-copy',
		test: /src[\\/]common[\\/]i18n[\\/]lightscaper-photo-framescaper-handoff-copy\.ts$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Reusable export settings copy stays behind the existing menu-opened dialog.
		name: 'lightscaper-photo-export-presets-copy',
		test: /src[\\/]common[\\/]i18n[\\/]lightscaper-photo-export-presets-copy\.ts$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'lightscaper-photo-batch-export-copy',
		test: /src[\\/]common[\\/]i18n[\\/]lightscaper-photo-batch-export-copy\.ts$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'lightscaper-photo-jpeg-export-copy',
		test: /src[\\/]common[\\/]i18n[\\/]lightscaper-photo-jpeg-export-copy\.ts$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// The full export dialog labels stay behind its menu-opened lazy entry.
		// Only the small menu label belongs to ordinary photo shell copy.
		name: 'lightscaper-photo-png-export-copy',
		test: /src[\\/]common[\\/]i18n[\\/]lightscaper-photo-(?:png-export|raster-(?:profile|depth))-copy\.ts$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Develop and import presets read these labels only after their surfaces open.
		// Co-owning them with the ordinary photo catalog would preload visual copy.
		name: 'lightscaper-develop-copy',
		test: /src[\\/]common[\\/]i18n[\\/]lightscaper-(?:develop(?:-(?:settings|soft-proof|brush-mask|local-adjustments|mask-management|preview-renderer|repair-spots|input-quality|shared-effect))?|raw-development)-copy\.ts$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		// Both photo and timeline surfaces read this inert shared label table.
		// The complete timeline copy owner also contains unrelated audio catalogs.
		name: 'editor-visual-effect-copy',
		test: /src[\\/]common[\\/]i18n[\\/]video-effect-copy\.js$/,
		priority: 98,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'editor-dialog-foundations',
		test: EDITOR_DIALOG_FOUNDATION_CHUNK_TEST,
		priority: 99,
		minSize: 0,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
	{
		name: 'editor-shell',
		test: new RegExp(`(?:${editorPath}documentation-links\\.ts$|src[\\\\/]motionscaper[\\\\/]desktop-locale-contract\\.ts$|${editorPath}(?!${editorOptionalSurfaceModule}$)ui[\\\\/](?!(?:lightscaper[\\\\/]|motionscaper[\\\\/](?!(?:MotionscaperShell\\.tsx|shell-menu\\.ts|motionscaper-copy\\.ts|motionscaper-documentation\\.ts|motionscaper-locale\\.ts|motionscaper-updates\\.ts|motionscaper-shell\\.css)$)|dialogs[\\\\/](?!(?:editor-dialog-model\\.js|AssistanceLoadingDialog\\.tsx|AssistanceModelGate\\.css|timed-recording-dialog-model\\.ts)$)|inspector[\\\\/]))|src[\\\\/]common[\\\\/](?:products\\.js|url\\.ts)$|src[\\\\/]common[\\\\/]offline[\\\\/](?:file-handler-launch|install-prompt|share-target-launch)\\.ts$|src[\\\\/]soundscaper[\\\\/](?:editor-capture-toolbar-control|editor-framescaper-overlay-model|editor-nested-sequence-stand-in|editor-video-preview-product-runtime|editor-application-menu-product-runtime|editor-web-desktop-command-menus|editor-workspace-application-menu-runtime|editor-workspace-panel-runtime)\\.(?:js|tsx?)$|src[\\\\/]framescaper[\\\\/]editor-soundscaper-workflow-product-runtime\\.tsx$)`),
		priority: 70,
		maxSize: 400_000,
		includeDependenciesRecursively: false,
	},
];

/** @param {import('rolldown').CodeSplittingGroup[]} chunkGroups @param {string | undefined} productId */
export function chunkGroupsForProduct(chunkGroups, productId) {
	if (productId === 'lightscaper') return chunkGroups.map(group => {
		if (group.name !== 'editor-codec-foundations' || !(group.test instanceof RegExp)) return group;
		// Archive codecs share export settings and chapter projections. Keep this
		// finite dependency closure out of the timeline's broad domain owner.
		const mediaExport = [
			/media-export(?:-(?:codec-rate|custom-arguments|values))?\.js$/.source,
			/(?:aac-export-profile|export-chapter-track|export-embedded-chapter(?:-encoding|s)|sndfile-formats|wma[\\/]wma-export-profile)\.ts$/.source,
			/(?:indexed-tempo-projector|project-validation-budget|required-array-entry|runtime-timeline-annotation-projection|timeline-(?:annotation|coordinate-limits|rounding-policy|time))\.ts$/.source,
		].join('|');
		return { ...group, test: new RegExp(`${group.test.source}|${editorPath}(?:${mediaExport})`) };
	});
	if (productId !== 'soundscaper' && productId !== 'framescaper') return chunkGroups;
	// These editors already import the photo and visual effect copy in their general catalog.
	const copyGroups = chunkGroups.filter(({ name }) => name !== 'lightscaper-editor-copy' && name !== 'editor-visual-effect-copy');
	if (productId === 'soundscaper') return copyGroups;
	// The timeline editor already starts its shared dialog foundations. Its
	// HDR menu labels can use that owner without pulling in the editor catalog.
	return copyGroups.filter(({ name }) => name !== 'editor-hdr-merge-copy').map(group => {
		if (group.name !== 'editor-dialog-foundations' || !(group.test instanceof RegExp)) return group;
		return { ...group, test: new RegExp(`${group.test.source}|${HDR_MERGE_COPY_CHUNK_TEST.source}`) };
	});
}
