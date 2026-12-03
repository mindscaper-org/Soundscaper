/* SPDX-License-Identifier: AGPL-3.0-only */

import { isBundledVideoDelivery } from '../wmv/bundled-video-delivery.ts';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { ac3EncodeBitrate } from '../ac3/ac3-syncframes.ts';
import { createDesktopAudioCodecSingleCapabilityQuery } from '../desktop-audio-codec-capabilities.ts';
import { normalizeDesktopAudioCodecCapabilityResult } from '../../../../desktop/desktop-audio-codec-capability-contract.ts';
import { DESKTOP_AUDIO_CODEC_FORMATS } from '../../../../desktop/desktop-audio-codec-operation-contract.ts';
import { createExportFormatAvailability } from '../controller/export/export-format-availability.ts';
import { createDesktopExportCodecQuery } from './desktop-export-codec-model.ts';
import { videoExportPlanFormat } from '../video-export-request-format.ts';
import type { DesktopVideoExportFormat, DesktopVideoExportFileService } from '../desktop-video-export-capability.ts';

interface FileService extends DesktopVideoExportFileService {
	readonly getDesktopAudioCodecCapabilities?: (query: unknown) => unknown | Promise<unknown>;
	readonly getExternalFfmpegStatus?: () => unknown | Promise<unknown>;
	readonly installExternalFfmpeg?: () => unknown | Promise<unknown>;
}

type Settings = Parameters<typeof createDesktopExportCodecQuery>[0] & Readonly<{ videoAudioCodec?: unknown; videoAudioLayout?: unknown }>;
const COMPRESSED = new Set<string>(DESKTOP_AUDIO_CODEC_FORMATS);

/** React adapter; the export controller owns async selection and installation custody. */
export function useDesktopExportAvailability(
	fileService: FileService | undefined, isOpen: boolean, owner: object,
	settings: Settings, projectChannelCount: number, bundledVideoAudio = false,
) {
	const format = String(settings.format);
	const desktop = fileService?.isDesktop === true;
	const store = useMemo(() => createExportFormatAvailability({
		readFfmpegStatus: () => fileService?.getExternalFfmpegStatus?.(),
		...(fileService?.installExternalFfmpeg ? { installFfmpeg: () => fileService.installExternalFfmpeg!() } : {}),
	}), [fileService]);
	const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
	const query = useMemo(() => {
		if (bundledVideoAudio) {
			const channelCount = settings.videoAudioLayout === 'mono' ? 1 : settings.videoAudioLayout === 'stereo' ? 2 : projectChannelCount;
			const ac3 = settings.videoAudioCodec === 'ac3';
			const bitrateKbps = ac3 ? ac3EncodeBitrate(channelCount) : channelCount === 1 ? 96 : channelCount === 2 ? 192 : channelCount <= 6 ? 320 : undefined;
			if (bitrateKbps === undefined) return new RangeError('The selected video audio codec does not support this channel layout.');
			return createDesktopAudioCodecSingleCapabilityQuery({ operation: 'audio-encode', format: ac3 ? 'ac3' : 'aac-m4a',
				sampleRate: 48_000, channelCount, settings: { bitrateKbps } });
		}
		if (!desktop || !COMPRESSED.has(format)) return null;
		try {
			const batch = createDesktopExportCodecQuery(settings, projectChannelCount);
			const selected = batch.operations.find(tuple => tuple.format === format);
			return selected ? createDesktopAudioCodecSingleCapabilityQuery(selected) : new RangeError('Unsupported export geometry.');
		} catch (error) { return error instanceof Error ? error : new Error(String(error)); }
	}, [desktop, format, projectChannelCount, settings.sampleRate, settings.channelMapping, settings.channelMatrix,
		settings.binaural, settings.earLayout, settings.sampleFormat, settings.compressionLevel, settings.quality, settings.bitRate,
		settings.bitRateMode, settings.averageBitRate, settings.vbrQuality, settings.bitRatePreset, settings.vbrMode,
		bundledVideoAudio, settings.videoAudioCodec, settings.videoAudioLayout]);
	const selection = useMemo(() => ({ owner, query, format }), [owner, query, format]);
	const needsCheck = desktop && (COMPRESSED.has(format) || (format.startsWith('video-') && !isBundledVideoDelivery(videoExportPlanFormat(format))) || format === 'custom-ffmpeg');
	useEffect(() => {
		if (!isOpen || !needsCheck) { store.reset(); return undefined; }
		void store.check(selection, async () => {
			if (query instanceof Error) return { available: false, reasonCode: 'unsupported-settings', cause: query.message };
			if (format === 'custom-ffmpeg') return { available: false, reasonCode: 'custom-unsupported' };
			if (format.startsWith('video-')) {
				const { resolveDesktopRendererVideoExportCapabilities } = await import('../platform-video-delivery-encoder.ts');
				const capabilities = await resolveDesktopRendererVideoExportCapabilities(fileService!);
				if (bundledVideoAudio && capabilities.pictureOnlyMp4) {
					if (!query || !fileService?.getDesktopAudioCodecCapabilities) throw new Error('The desktop audio codec capability service is unavailable.');
					const raw = await fileService.getDesktopAudioCodecCapabilities(query);
					const audio = normalizeDesktopAudioCodecCapabilityResult(raw, query).capabilities[0]!;
					return { available: audio.available && (audio.provider === 'bundled' || audio.provider === 'operating-system'),
						requiresFfmpeg: false, reasonCode: audio.reason };
				}
				const entry = capabilities.formats[bundledVideoAudio ? 'mp4' : videoExportPlanFormat(format) as DesktopVideoExportFormat];
				return { available: entry.available, requiresFfmpeg: true, cause: entry.reason ?? undefined };
			}
			if (!query || !fileService?.getDesktopAudioCodecCapabilities) throw new Error('The desktop audio codec capability service is unavailable.');
			const raw = await fileService.getDesktopAudioCodecCapabilities(query);
			const entry = normalizeDesktopAudioCodecCapabilityResult(raw, query).capabilities[0]!;
			return { available: entry.available, reasonCode: entry.reason,
				requiresFfmpeg: entry.reason === 'configure-external-ffmpeg' || entry.reason === 'unsupported-by-configured-ffmpeg', missingCapabilities: entry.missingCapabilities };
		});
		return () => { store.reset(); };
	}, [bundledVideoAudio, fileService, format, isOpen, needsCheck, query, selection, store]);
	useEffect(() => () => store.dispose(), [store]);
	const current = state.owner === selection;
	return {
		available: !needsCheck || (current && state.available),
		problem: current ? state.problem : null,
		installing: current && state.installing,
		query: query instanceof Error ? null : query,
		dismiss: store.dismiss,
		install: store.install,
		retry: store.retry,
	};
}
