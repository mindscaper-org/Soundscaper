import { withProjectFileTarget } from './file-save-stream.ts';
import {
	createDesktopPreparedSave,
	createFileSystemPreparedSave,
} from './file-save-stream.ts';
import {
	materializeDesktopReadBlob,
	withDesktopReadCleanup as withReadCleanup,
} from './desktop-read-materialization.ts';
import {
	assertDesktopMaterializedReadProfile,
	assertDesktopScapeReadProfile,
	desktopScapeReadMaximum,
	isDesktopReadProfile,
} from './desktop-read-profile.ts';
import { createDesktopScapeArchiveByteSource } from './desktop-scape-archive-byte-source.ts';
import { createDesktopHelperVideoTimingProbe } from './desktop-helper-video-timing-probe.ts';
import { createDesktopLinkedOriginalAccess } from './desktop-linked-original-port.ts';
import { desktopReadCapabilityIdFor, nameDesktopReadBlob, registerDesktopReadCapability } from './desktop-read-capability-registry.ts';
import { readSourceWithRecovery } from './storage/source-read-recovery.ts';
import { releaseDownloadObjectUrl } from './object-url-revoke.ts';
import { createDesktopLinkedVideoOriginalAccess } from './storage/desktop-linked-video-original-port.ts';
import { bindSoundscaperPersistentDeliverySave } from './soundscaper-persistent-delivery-save-target.ts';
import { createDesktopExternalMediaFiles } from './desktop-external-media-files.ts';
import { registerDesktopOriginalFile, withDesktopOriginalReadCleanup } from './desktop-original-file-port.ts';
import { sanitizeSuggestedFileName as sanitizeSuggestedName } from './portable-save-file-name.ts';
const DEFAULT_WRITE_CHUNK_BYTES = 1024 * 1024;
const NEVER_ABORTED_READ_SIGNAL = new AbortController().signal;
const FRAMESCAPER_DESKTOP_BRIDGE_ENABLED = typeof __SCAPE_PRODUCT__ === 'undefined'
	|| __SCAPE_PRODUCT__ === 'framescaper';
export function resolveAudioEditorDesktopBridge(scope = globalThis) {
	const bridge = scope?.window?.scapeDesktop?.v1 || scope?.scapeDesktop?.v1
		|| scope?.window?.soundscaperDesktop?.v1 || scope?.soundscaperDesktop?.v1
		|| (FRAMESCAPER_DESKTOP_BRIDGE_ENABLED
			? scope?.window?.framescaperDesktop?.v1 || scope?.framescaperDesktop?.v1
			: null);
	return bridge && typeof bridge === 'object' ? bridge : null;
}
export function createAudioEditorFileService(options = {}) {
	const scope = options.scope || globalThis;
	const bridge = options.bridge === undefined ? resolveAudioEditorDesktopBridge(scope) : options.bridge;
	const hostBridge = bridge ?? options.hostBridge ?? null;
	const linkedMediaBridge = bridge ?? options.linkedMediaBridge ?? null;
	const saveBridge = typeof linkedMediaBridge?.chooseSaveTarget === 'function' ? linkedMediaBridge : null;
	const mcpBridge = (typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__) ? options.mcpBridge ?? bridge : null;
	const writerFor = (target) => bridge ?? (target?.id ? saveBridge : null);
	const document = options.document === undefined ? scope.document : options.document;
	const urlApi = options.urlApi || scope.URL;
	const fetchFile = options.fetch || scope.fetch?.bind(scope);
	const setTimer = options.setTimeout || scope.setTimeout?.bind(scope);
	const isDesktop = Boolean(bridge);
	const externalMediaFiles = createDesktopExternalMediaFiles(linkedMediaBridge, fetchFile);
	const releaseOriginalFile = (id) => linkedMediaBridge?.releaseOriginalFile?.(id);
	const registerOriginal = (file, descriptor) => registerDesktopOriginalFile(file, descriptor.originalFile, releaseOriginalFile);
	const nativeTierControlsAvailable = typeof bridge?.readNativeTierControls === 'function'
		&& typeof bridge?.applyNativeTierControl === 'function';
	const readMaximumBytes = desktopReadMaximum(options.readMaximumBytes);
	const scapeReadMaximumBytes = desktopScapeReadMaximum(options.scapeReadMaximumBytes);
	const linkedVideoOriginals = createDesktopLinkedVideoOriginalAccess({
		bridge: linkedMediaBridge, fetch: fetchFile, openReadDescriptor,
	});
	const linkedOriginals = createDesktopLinkedOriginalAccess({
		bridge: linkedMediaBridge,
		fetch: fetchFile,
		videoPort: linkedVideoOriginals.port,
		openReadDescriptor,
	});
	const linkedVideoOriginalPort = createLinkedVideoOriginalPortCompatibility(
		linkedVideoOriginals.port,
		linkedOriginals.port,
	);
	return Object.freeze({
		kind: isDesktop ? 'desktop' : 'browser',
		isDesktop,
		desktopHostAvailable: typeof hostBridge?.getEnvironment === 'function',
		desktopProjectFilesAvailable: typeof linkedMediaBridge?.chooseProjectFiles === 'function',
		desktopSessionMediaAvailable: typeof linkedMediaBridge?.resolveSesxMedia === 'function',
		desktopAudioFilesAvailable: typeof linkedMediaBridge?.chooseAudioFiles === 'function',
		desktopMediaFilesAvailable: typeof linkedMediaBridge?.chooseMediaFiles === 'function',
		desktopMacroFilesAvailable: typeof linkedMediaBridge?.chooseAudioFiles === 'function'
			&& typeof linkedMediaBridge?.prepareBatchSaveTarget === 'function',
		desktopProjectSavingAvailable: Boolean(saveBridge),
		desktopTemporaryDataAvailable: typeof linkedMediaBridge?.temporaryDataStatus === 'function' && typeof linkedMediaBridge?.chooseTemporaryDataFolder === 'function',
		desktopAudioCodecsAvailable: typeof linkedMediaBridge?.getDesktopAudioCodecCapabilities === 'function',
		desktopFfmpegPreferencesAvailable: typeof linkedMediaBridge?.getExternalFfmpegStatus === 'function',
		desktopWindowClosingAvailable: typeof linkedMediaBridge?.onCloseRequested === 'function',
		signalProjectOpenReady: () => linkedMediaBridge?.signalProjectOpenReady?.(),
		browserProjectPickerAvailable: !isDesktop && typeof scope.showOpenFilePicker === 'function',
		chooseBrowserProjectFiles: async () => (await import('./browser-project-files.ts')).chooseBrowserProjectFiles(scope),
		originalOverwriteAvailable: typeof linkedMediaBridge?.prepareOriginalOverwrite === 'function',
		prepareOriginalOverwrite: async (id, allowProjectSavePicker = false) => { const target = await linkedMediaBridge?.prepareOriginalOverwrite?.(id, allowProjectSavePicker); return target ? Object.freeze({ ...target, originalOverwrite: true, originalFile: { id, name: target.name } }) : null; },
		releaseSaveTarget: (target) => writerFor(target)?.releaseSaveTarget?.(target?.id),
		releaseOriginalFile,
		externalMediaResolver: externalMediaFiles.resolve, captureExternalMediaFile: (file) => externalMediaFiles.capture(file),
		bridge: bridge ?? options.assistanceBridge ?? null,
		localAssistanceAvailable: typeof (bridge ?? options.assistanceBridge)?.localAssistance?.models === 'function',
		helperTimingProbe: createDesktopHelperVideoTimingProbe({ bridge }),
		linkedVideoOriginalsAvailable: linkedVideoOriginals.available,
		linkedVideoOriginalPort,
		chooseLinkedVideoOriginal: linkedVideoOriginals.choose,
		releaseLinkedVideoOriginal: linkedVideoOriginals.release,
		linkedOriginalsAvailable: linkedOriginals.available,
		linkedAudioOriginalsAvailable: linkedOriginals.audioAvailable,
		linkedOriginalPort: linkedOriginals.port,
		chooseLinkedAudioOriginal: linkedOriginals.chooseAudio,
		releaseLinkedAudioOriginal: linkedOriginals.releaseAudio,
		cpuProfiler: hostBridge?.cpuProfiler,
		getEnvironment: () => hostBridge?.getEnvironment?.() ?? null,
		rememberProjectFile: (value) => linkedMediaBridge?.rememberProjectFile?.(value) ?? null,
		restoreProjectFile: (value) => linkedMediaBridge?.restoreProjectFile?.(value) ?? null,
		temporaryDataStatus: () => linkedMediaBridge?.temporaryDataStatus?.() ?? null,
		chooseTemporaryDataFolder: () => linkedMediaBridge?.chooseTemporaryDataFolder?.() ?? null,
		confirmProjectSave: (value) => linkedMediaBridge?.confirmProjectSave?.(value) ?? 'cancel',
		...((typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__) ? {
			desktopMcpAvailable: typeof mcpBridge?.readMcpStatus === 'function' && typeof mcpBridge?.startMcp === 'function'
				&& typeof mcpBridge?.stopMcp === 'function' && typeof mcpBridge?.onMcpRequest === 'function' && typeof mcpBridge?.respondMcpRequest === 'function',
			readMcpStatus: () => mcpBridge?.readMcpStatus?.() ?? null,
			startMcp: () => mcpBridge?.startMcp?.() ?? null,
			stopMcp: () => mcpBridge?.stopMcp?.() ?? null,
			onMcpRequest: (listener) => subscribeBridgeEvent(mcpBridge, 'onMcpRequest', listener),
			respondMcpRequest: (response) => mcpBridge?.respondMcpRequest?.(response),
		} : {}),
		chooseFiles,
		protectProjectCopySource,
		openReadDescriptor,
		withScapeReadDescriptor,
		withReadDescriptors,
		releaseRead,
		resolveSesxMedia: (request) => linkedMediaBridge?.resolveSesxMedia?.(request) ?? Promise.resolve({ status: 'missing' }),
		chooseSesxMediaFolder: (request) => linkedMediaBridge?.chooseSesxMediaFolder?.(request) ?? Promise.resolve({ status: 'cancelled' }),
		releaseSesxSession: (sessionReadId) => linkedMediaBridge?.releaseSesxSession?.(sessionReadId) ?? Promise.resolve(false),
		chooseSaveTarget,
		chooseBatchSaveDirectory: (suggestedNames = []) => linkedMediaBridge?.chooseBatchSaveDirectory?.({ suggestedNames }) ?? null,
		planBatchSaveOutputs: (batchId, suggestedNames) => linkedMediaBridge?.planBatchSaveOutputs?.({ batchId, suggestedNames }) ?? null,
		prepareBatchSaveTarget: (batchId, index) => linkedMediaBridge?.prepareBatchSaveTarget?.({ batchId, index }) ?? null,
		releaseBatchSaveDirectory: (batchId) => linkedMediaBridge?.releaseBatchSaveDirectory?.(batchId),
		prepareSave,
		writeFile,
		saveFile,
		createDownload,
		signalReady: () => linkedMediaBridge?.signalReady?.(),
		respondToClose: (request) => linkedMediaBridge?.respondToClose?.(request),
		setLocale: (locale) => hostBridge?.setLocale?.(locale),
		getExternalFfmpegStatus: () => linkedMediaBridge?.getExternalFfmpegStatus?.() ?? null,
		chooseExternalFfmpeg: () => linkedMediaBridge?.chooseExternalFfmpeg?.() ?? null,
		clearExternalFfmpeg: () => linkedMediaBridge?.clearExternalFfmpeg?.() ?? null,
		rescanExternalFfmpeg: () => linkedMediaBridge?.rescanExternalFfmpeg?.() ?? null,
		installExternalFfmpeg: () => linkedMediaBridge?.installExternalFfmpeg?.() ?? null,
		getDesktopAudioCodecCapabilities: (request) => linkedMediaBridge?.getDesktopAudioCodecCapabilities?.(request) ?? null,
		getDesktopVideoExportCapabilities: () => bridge?.getDesktopVideoExportCapabilities?.() ?? null,
		runDesktopAudioCodecStreamCommand: (request) => linkedMediaBridge?.runDesktopAudioCodecStreamCommand?.(request) ?? null,
		runDesktopAudioCodecOperation: (request) => linkedMediaBridge?.runDesktopAudioCodecOperation?.(request) ?? null,
		cancelDesktopAudioCodecOperation: (requestId) => linkedMediaBridge?.cancelDesktopAudioCodecOperation?.(requestId) ?? null,
		beginDesktopVideoCodecOperation: (request) => bridge?.beginDesktopVideoCodecOperation?.(request) ?? null,
		writeDesktopVideoCodecInput: (request) => bridge?.writeDesktopVideoCodecInput?.(request) ?? null,
		closeDesktopVideoCodecInput: (request) => bridge?.closeDesktopVideoCodecInput?.(request) ?? null,
		executeDesktopVideoCodecOperation: (request) => bridge?.executeDesktopVideoCodecOperation?.(request) ?? null,
		statDesktopVideoCodecOutput: (request) => bridge?.statDesktopVideoCodecOutput?.(request) ?? null,
		readDesktopVideoCodecOutput: (request) => bridge?.readDesktopVideoCodecOutput?.(request) ?? null,
		deleteDesktopVideoCodecOperation: (request) => bridge?.deleteDesktopVideoCodecOperation?.(request) ?? null,
		cancelDesktopVideoCodecOperation: (operationId) => bridge?.cancelDesktopVideoCodecOperation?.(operationId) ?? null,
		runWindowAction: (action) => hostBridge?.runWindowAction?.(action),
		readNativeTierControls: nativeTierControlsAvailable ? () => bridge.readNativeTierControls() : undefined,
		applyNativeTierControl: nativeTierControlsAvailable ? (request) => bridge.applyNativeTierControl(request) : undefined,
		checkForUpdates: () => hostBridge?.checkForUpdates?.(),
		updatePreferences: (enabled) => hostBridge?.updatePreferences?.(enabled),
		openExternal: (destination) => hostBridge?.openExternal?.(destination),
		editText: (command) => hostBridge?.editText?.(command),
		onOpenProject: (listener) => subscribeBridgeEvent(linkedMediaBridge, 'onOpenProject', listener),
		onMenuCommand: (listener) => subscribeBridgeEvent(hostBridge, 'onMenuCommand', listener),
		onCloseRequested: (listener) => subscribeBridgeEvent(linkedMediaBridge, 'onCloseRequested', listener),
		onWindowStateChanged: (listener) => subscribeBridgeEvent(hostBridge, 'onWindowStateChanged', listener),
	});
	async function chooseFiles(request = {}) {
		const descriptors = !bridge && request.purpose === 'project' ? await linkedMediaBridge?.chooseProjectFiles?.()
			: !bridge && request.purpose === 'audio' ? await linkedMediaBridge?.chooseAudioFiles?.(request.multiple === true)
			: !bridge && (request.purpose === 'media' || request.purpose === 'audio-video')
				? await linkedMediaBridge?.chooseMediaFiles?.(request.purpose, request.multiple === true)
			: await bridge?.chooseFiles?.({
				purpose: normalizePurpose(request.purpose, ['project', 'audio', 'video', 'audio-video', 'media', 'image', 'labels', 'lut']),
				...(request.multiple ? { multiple: true } : {}),
			});
		return Array.isArray(descriptors) ? descriptors.filter(isReadDescriptor) : [];
	}
	async function openReadDescriptor(descriptor, request = {}) {
		const FileConstructor = scope.File || globalThis.File;
		if (typeof FileConstructor === 'function' && descriptor instanceof FileConstructor) {
			throwIfAborted(request.signal);
			return descriptor;
		}
		return withDesktopOriginalReadCleanup([descriptor], releaseOriginalFile, () => withReadCleanup(uniqueReadIds([descriptor]), releaseRead, async () => {
			if (!isReadDescriptor(descriptor)) throw new TypeError('A valid desktop read descriptor is required.');
			assertDesktopMaterializedReadProfile(descriptor);
			const blob = await materializeReadDescriptor(descriptor, request.signal);
			const file = nameDesktopReadBlob(blob, descriptor, scope.File || globalThis.File); registerOriginal(file, descriptor); await externalMediaFiles.capture(file, descriptor.id); return file;
		}), false);
	}
	async function withReadDescriptors(descriptors, request = {}, consume) {
		if (!Array.isArray(descriptors)) throw new TypeError('Desktop read descriptors must be an array.');
		if (typeof consume !== 'function') throw new TypeError('A desktop read consumer is required.');
		const readIds = request.retainReads === true ? [] : uniqueReadIds(descriptors);
		return withDesktopOriginalReadCleanup(descriptors, releaseOriginalFile, () => withReadCleanup(readIds, releaseRead, async () => {
			let aggregateBytes = 0;
			for (const descriptor of descriptors) {
				if (!isReadDescriptor(descriptor)) throw new TypeError('A valid desktop read descriptor is required.');
				if (descriptor.readProfile === 'linked-audio-range-v1' || descriptor.readProfile === 'selected-range-v1') continue;
				assertDesktopMaterializedReadProfile(descriptor);
				if (descriptor.size > readMaximumBytes - aggregateBytes) {
					throw new RangeError('The desktop read aggregate exceeds its admitted maximum.');
				}
				aggregateBytes += descriptor.size;
			}
			throwIfAborted(request.signal);
			const audioRanges = descriptors.some((descriptor) => descriptor.readProfile === 'linked-audio-range-v1')
				? await import('./desktop-audio-range-blob.ts') : null;
			const selectedRanges = descriptors.some((descriptor) => descriptor.readProfile === 'selected-range-v1')
				? await import('./desktop-selected-range-blob.ts') : null;
			const files = [];
			for (const descriptor of descriptors) {
				if (descriptor.readProfile === 'linked-audio-range-v1') {
					files.push(audioRanges.createDesktopAudioRangeBlob(descriptor, { fetch: fetchFile, signal: request.signal }));
				} else if (descriptor.readProfile === 'selected-range-v1') {
					files.push(selectedRanges.createDesktopSelectedRangeBlob(descriptor, { fetch: fetchFile, signal: request.signal }));
				} else {
					const blob = await materializeReadDescriptor(descriptor, request.signal);
					files.push(nameDesktopReadBlob(blob, descriptor, scope.File || globalThis.File));
				}
			}
			try { for (const [index, file] of files.entries()) { registerOriginal(file, descriptors[index]); await externalMediaFiles.capture(file, descriptors[index].id); } return await consume(Object.freeze(files)); }
			finally { for (const file of files) { audioRanges?.retireDesktopAudioRangeBlob(file); selectedRanges?.retireDesktopSelectedRangeBlob(file); } }
		}));
	}
	async function withScapeReadDescriptor(descriptor, request = {}, consume) {
		const readIds = uniqueReadIds([descriptor]);
		return withDesktopOriginalReadCleanup([descriptor], releaseOriginalFile, () => withReadCleanup(readIds, releaseRead, async () => {
			if (!isReadDescriptor(descriptor)) throw new TypeError('A valid desktop read descriptor is required.');
			assertDesktopScapeReadProfile(descriptor, scapeReadMaximumBytes);
			if (typeof consume !== 'function') throw new TypeError('A desktop Scape read consumer is required.');
			if (typeof fetchFile !== 'function') throw new Error('Desktop Scape range reads are unavailable.');
			if (typeof linkedMediaBridge?.releaseRead !== 'function') {
				throw new Error('Desktop Scape capability release is unavailable.');
			}
			throwIfAborted(request.signal);
			const source = createDesktopScapeArchiveByteSource(descriptor, { fetch: fetchFile });
			registerDesktopReadCapability(source, descriptor.id); registerOriginal(source, descriptor);
			return consume(source);
		}));
	}
	async function materializeReadDescriptor(descriptor, signal) {
		if (typeof fetchFile !== 'function') throw new Error('Desktop file reads are unavailable.');
		return materializeDesktopReadBlob(descriptor, {
			fetch: fetchFile,
			signal: signal ?? NEVER_ABORTED_READ_SIGNAL,
			maximumBytes: readMaximumBytes,
		});
	}

	async function releaseRead(id) {
		if (id == null || !linkedMediaBridge?.releaseRead) return;
		await readSourceWithRecovery(() => linkedMediaBridge.releaseRead(String(id)), { maximumAttempts: 1 });
	}

	async function protectProjectCopySource(input) {
		const readId = desktopReadCapabilityIdFor(input);
		if (!readId || !saveBridge) return null;
		const sourceId = await saveBridge.chooseSaveTarget({ kind: 'protect-project-copy-source', readId });
		if (typeof sourceId !== 'string' || !/^[a-f0-9]{48}$/u.test(sourceId)) throw new TypeError('Invalid project copy source.');
		return sourceId;
	}

	async function chooseSaveTarget(request = {}) {
		const purpose = normalizePurpose(request.purpose, ['project', 'project-copy', 'aup3', 'aup4', 'audacity-recovery', 'audio-pcm-mix', 'audio', 'video', 'media', 'labels', 'preset', 'macro', 'report', 'attribution-csv', 'interchange', 'translation']);
		const suggestedName = sanitizeSuggestedName(request.suggestedName || request.fileName);
		if (saveBridge) {
			return saveBridge.chooseSaveTarget({
				purpose,
				suggestedName,
				...(request.projectCopySourceId === undefined ? {} : { projectCopySourceId: request.projectCopySourceId }),
				...(request.mimeType ? { mimeType: String(request.mimeType) } : {}),
			});
		}
		if (request.useFileSystemAccess && typeof scope.showSaveFilePicker === 'function') {
			return scope.showSaveFilePicker({
				suggestedName,
				...(Array.isArray(request.types) ? { types: request.types } : {}),
				excludeAcceptAllOption: false,
			});
		}
		return Object.freeze({ browserDownload: true, name: suggestedName });
	}

	async function writeFile(target, input, request = {}) {
		throwIfAborted(request.signal);
		const blob = toBlob(input, request.mimeType);
		const fileName = sanitizeSuggestedName(target?.name || request.suggestedName || request.fileName);
		if (!target) return { cancelled: true, fileName, size: blob.size };
		const persistent = bindSoundscaperPersistentDeliverySave(target, fileName);
		if (persistent) return writeDesktopFile(persistent.bridge, persistent.target, blob, fileName, request.signal, request.onProgress);
		const writer = writerFor(target);
		if (writer) return writeDesktopFile(writer, target, blob, fileName, request.signal, request.onProgress);
		if (typeof target.createWritable === 'function') return writeFileSystemHandle(target, blob, fileName, request.signal);
		return triggerBrowserDownload(blob, fileName, request.signal);
	}

	async function prepareSave(request = {}) {
		throwIfAborted(request.signal);
		const fileName = sanitizeSuggestedName(request.target?.originalOverwrite ? request.target.name : request.suggestedName || request.fileName);
		let target = request.target;
		if (target === undefined) {
			try {
				target = await chooseSaveTarget({ ...request, suggestedName: fileName });
				if (target && request.signal?.aborted) await writerFor(target)?.releaseSaveTarget?.(target.id);
				throwIfAborted(request.signal);
			} catch (error) {
				throwIfAborted(request.signal);
				if (error?.name === 'AbortError') return Object.freeze({ mode: 'cancelled', cancelled: true, fileName });
				throw error;
			}
		}
		if (!target) return Object.freeze({ mode: 'cancelled', cancelled: true, fileName });
		const persistent = bindSoundscaperPersistentDeliverySave(target, fileName);
		if (persistent) return withProjectFileTarget(createDesktopPreparedSave({ ...persistent, fileName, signal: request.signal }), target);
		const writer = writerFor(target);
		if (writer) {
			const prepared = withProjectFileTarget(createDesktopPreparedSave({ bridge: writer, target, fileName, signal: request.signal }), target);
			if (typeof writer.releaseSaveTarget !== 'function') return prepared;
			return Object.freeze({
				...prepared,
				/** @param {unknown} [reason] */
				async abort(reason) {
					try { await prepared.abort(reason); }
					finally { await writer.releaseSaveTarget(target.id); }
				},
			});
		}
		if (typeof target.createWritable === 'function') {
			return withProjectFileTarget(createFileSystemPreparedSave({ target, fileName, signal: request.signal }), target);
		}
		return Object.freeze({ mode: 'blob', target, fileName });
	}

	async function saveFile(request = {}) {
		throwIfAborted(request.signal);
		const blob = toBlob(request.blob ?? request.bytes ?? request.text ?? '', request.mimeType);
		let target = request.target;
		if (target === undefined) {
			try {
				target = await chooseSaveTarget(request);
				throwIfAborted(request.signal);
			} catch (error) {
				throwIfAborted(request.signal);
				if (error?.name === 'AbortError') return { cancelled: true, fileName: request.suggestedName, size: blob.size };
				throw error;
			}
		}
		return writeFile(target, blob, request);
	}

	async function createDownload(request = {}) {
		throwIfAborted(request.signal);
		const blob = toBlob(request.blob ?? request.bytes ?? request.text ?? '', request.mimeType);
		const fileName = sanitizeSuggestedName(request.suggestedName || request.fileName);
		if (bridge || saveBridge) return saveFile({ ...request, blob, suggestedName: fileName });
		if (!urlApi?.createObjectURL) return { method: 'blob', blob, fileName, size: blob.size, url: null, cleanup: async () => {} };
		const url = urlApi.createObjectURL(blob);
		let revoked = false;
		return {
			method: 'object-url',
			blob,
			fileName,
			size: blob.size,
			url,
			cleanup: async () => {
				if (revoked) return;
				revoked = true;
				urlApi.revokeObjectURL?.(url);
			},
		};
	}

	async function writeDesktopFile(bridge, target, blob, fileName, signal, onProgress) {
		throwIfAborted(signal);
		if (!target?.id || !bridge.beginWrite || !bridge.writeChunk || !bridge.finishWrite) {
			throw new Error('Desktop file writing is unavailable.');
		}
		const session = await bridge.beginWrite({ targetId: target.id, size: blob.size });
		if (!session?.writeId) throw new Error('The desktop save session could not be started.');
		const chunkSize = Math.max(1, Math.min(DEFAULT_WRITE_CHUNK_BYTES, Number(session.chunkSize) || DEFAULT_WRITE_CHUNK_BYTES));
		let offset = 0;
		try {
			onProgress?.(0);
			throwIfAborted(signal);
			while (offset < blob.size) {
				throwIfAborted(signal);
				const bytes = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
				throwIfAborted(signal);
				const result = await bridge.writeChunk({ writeId: session.writeId, offset, bytes });
				throwIfAborted(signal);
				const expectedOffset = offset + bytes.byteLength;
				if (Number(result?.nextOffset) !== expectedOffset) throw new Error('The desktop save stream lost synchronization.');
				offset = expectedOffset;
				onProgress?.(Math.min(0.999, offset / blob.size));
			}
			throwIfAborted(signal);
			const result = await bridge.finishWrite(session.writeId);
			if (Number(result?.byteLength) !== blob.size) throw new Error('The desktop save completed with an unexpected size.');
			onProgress?.(1);
			return { method: 'desktop', fileName: target.name || fileName, size: blob.size };
		} catch (error) {
			await Promise.resolve(bridge.abortWrite?.(session.writeId)).catch(() => undefined);
			throw error;
		}
	}

	async function writeFileSystemHandle(handle, blob, fileName, signal) {
		throwIfAborted(signal);
		const writable = await handle.createWritable();
		try {
			throwIfAborted(signal);
			await writable.write(blob);
			throwIfAborted(signal);
			await writable.close();
		} catch (error) {
			await writable.abort?.().catch(() => undefined);
			throw error;
		}
		return { method: 'file-system-access', fileName, size: blob.size };
	}

	function triggerBrowserDownload(blob, fileName, signal) {
		throwIfAborted(signal);
		if (!document?.createElement || !urlApi?.createObjectURL) return { method: 'blob', blob, fileName, size: blob.size };
		const url = urlApi.createObjectURL(blob);
		try {
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = fileName;
			anchor.hidden = true;
			document.body?.append(anchor);
			throwIfAborted(signal);
			anchor.click();
			anchor.remove?.();
		} finally {
			releaseDownloadObjectUrl(url, {
				revoke: urlApi.revokeObjectURL ? (value) => urlApi.revokeObjectURL(value) : null,
				setTimer,
			});
		}
		return { method: 'download', fileName, size: blob.size };
	}
}

function createLinkedVideoOriginalPortCompatibility(videoPort, linkedOriginalPort) {
	if (!videoPort || !linkedOriginalPort) return videoPort;
	return Object.freeze({
		load: (...args) => videoPort.load(...args),
		...(typeof videoPort.leasePlayback === 'function'
			? { leasePlayback: (...args) => videoPort.leasePlayback(...args) }
			: {}),
		reconcile: (references) => linkedOriginalPort.reconcile(
			legacyLinkedVideoReferences(references).map((reference) => ({ kind: 'video', ...reference })),
		),
		release: (reference) => linkedOriginalPort.release({
			kind: 'video', ...legacyLinkedVideoReferences([reference])[0],
		}),
	});
}

function legacyLinkedVideoReferences(value) {
	if (!Array.isArray(value) || value.length > 128) {
		throw new RangeError('Linked-video reference count exceeds its limit.');
	}
	const identifiers = new Set();
	return Object.freeze(value.map((item) => {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			throw new TypeError('A linked-video locator reference is required.');
		}
		const fields = ['locatorId', 'locatorRevision'];
		const keys = Reflect.ownKeys(item);
		if (keys.length !== fields.length || keys.some((key) => !fields.includes(key))) {
			throw new TypeError('A linked-video locator reference contains an unsupported field.');
		}
		const reference = {};
		for (const field of fields) {
			const descriptor = Object.getOwnPropertyDescriptor(item, field);
			if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')
				|| typeof descriptor.value !== 'string' || !/^[a-f0-9]{64}$/u.test(descriptor.value)) {
				throw new TypeError(`Linked-video ${field} is invalid.`);
			}
			reference[field] = descriptor.value;
		}
		if (identifiers.has(reference.locatorId)) {
			throw new Error('Linked-video references contain a duplicate locator.');
		}
		identifiers.add(reference.locatorId);
		return Object.freeze(reference);
	}));
}

function subscribeBridgeEvent(bridge, method, listener) {
	if (typeof listener !== 'function' || typeof bridge?.[method] !== 'function') return () => {};
	const unsubscribe = bridge[method](listener);
	return typeof unsubscribe === 'function' ? unsubscribe : () => {};
}

function isReadDescriptor(value) {
	return Boolean(value && typeof value === 'object'
		&& value.id != null
		&& isDesktopReadProfile(value.readProfile)
		&& typeof value.url === 'string' && value.url
		&& Number.isSafeInteger(value.size) && value.size >= 0);
}

function desktopReadMaximum(value) {
	// Main approves large materialization before granting this exact descriptor.
	if (value === undefined) return Number.MAX_SAFE_INTEGER;
	const maximum = value;
	if (!Number.isSafeInteger(maximum) || maximum < 0) {
		throw new RangeError('The desktop read maximum must not exceed its hard limit.');
	}
	return maximum;
}

function uniqueReadIds(descriptors) {
	return [...new Set(descriptors
		.map((descriptor) => descriptor?.id)
		.filter((id) => id != null)
		.map(String))];
}

function toBlob(input, mimeType) {
	if (input instanceof Blob) return input;
	return new Blob([input], { type: mimeType || 'application/octet-stream' });
}

function normalizePurpose(value, allowed) {
	const purpose = String(value || '').trim().toLowerCase();
	if (!allowed.includes(purpose)) throw new RangeError(`Unsupported file purpose: ${purpose || 'empty'}.`);
	return purpose;
}

function throwIfAborted(signal) {
	if (!signal?.aborted) return;
	if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
	if (signal.reason instanceof Error) throw signal.reason;
	throw new DOMException('The file operation was cancelled.', 'AbortError');
}
