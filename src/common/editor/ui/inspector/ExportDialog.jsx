import { isAmrFormat } from '../../amr/amr-profile.ts';
import { changeSpatialExportSetting } from '../ear-export-settings.ts';
import { useEffect, useMemo, useRef, useState } from 'react'; import { feedbackFailure, usePresentationFeedback } from '../presentation-feedback.ts';
import { Button } from '@soundscaper/design-system/Button';
import { DialogFooter } from '@soundscaper/design-system/Footer';
import { ProgressBar } from '@soundscaper/design-system/ProgressBar';
import { Separator } from '@soundscaper/design-system/Separator';
import { TextInput } from '@soundscaper/design-system/TextInput';
import { isFloatingPointExportSampleFormat, MEDIA_EXPORT_FORMATS, mediaExportDefaultBitRate } from '../../media-export.js';
import { resolveSelectionRange } from '../../selection-range.ts';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import { EXPORT_CODEC_OPTION_COPY } from '../../../i18n/export-codec-option-copy.ts';
import { EXPORT_FORMAT_TOOLTIP_COPY } from '../../../i18n/export-format-tooltip-copy.ts';
import { useTranslationScope } from '../use-translation-scope.ts';
import { useAudioEditorTelemetrySelector } from '../DesignSystemRuntime.jsx';
import VideoDeliveryFields from '../VideoDeliveryFields.jsx';
import GraphicWatermarkFields, { useGraphicWatermarkSelection } from '../GraphicWatermarkFields.tsx';
import PhotoTextWatermarkFields, { DEFAULT_IMAGE_EXPORT_TEXT_SELECTION } from '../PhotoTextWatermarkFields.tsx';
import {
	previewPresetSettingsFromDialog, previewPresetSettingsFromPreset,
	statedVideoTextWatermark,
} from '../export-preset-model.ts';
import { changeVideoDeliveryDialogSetting } from './video-delivery-setting-change.ts';
import {
	createExportDialogInitialSettings, exportDialogProjectIdentity,
} from '../export-dialog-initial-settings.ts';
import {
	VIDEO_EXPORT_DIALOG_FORMATS,
	createExportDialogRequest,
	isVideoExportDialogFormat,
	videoExportDialogCanvas,
} from '../export-dialog-model.js';
import {
	changeExportDialogSampleFormat, exportDialogAudioFormatDescriptor, exportDialogAudioFormatOptions, exportDialogAudioHeader, exportDialogAudioHeaderOptions,
	exportDialogCodecMode, exportDialogInitialFormat, UNCOMPRESSED_AUDIO_FORMAT,
	exportDialogFormatTooltip, exportDialogFormatValue, exportDialogSampleFormatForHeader, exportDialogSampleFormatOptions, restoreExportDialogWavePcm,
} from '../export-dialog-format-options.ts';
import { exportDialogOutputSettings } from '../export-dialog-output-options.ts';
import { exportDialogMetadataFields } from '../export-dialog-metadata-fields.ts';
import { useExportDialogOutput } from '../use-export-dialog-output.ts';
import { createExportPresetActions } from '../export-preset-actions.js';
import { projectHasTimelineVideo } from '../timeline-media-presence.ts';
import { exportSurfaceDialogTitle } from '../export-surface-copy.ts';
import { framescaperVideoCaptionBurnInAvailable, videoCaptionDeliveryUnavailable } from '../video-caption-delivery-surface.ts';
import { LabeledDropdown } from './inspector-controls.jsx';
import ExportChannelMappingDialog from './ExportChannelMappingDialog.tsx';
import ExportChannelsField from './ExportChannelsField.jsx';
import ExportDialogMetadataPanel from './ExportDialogMetadataPanel.jsx';
import ExportPresetSection from './ExportPresetSection.jsx';
import ExportOutputHints from './ExportOutputHints.tsx';
import ExportRenderingSection from './ExportRenderingSection.jsx';
import ExportEmbeddedChaptersField from '../ExportEmbeddedChaptersField.tsx';
import {
	compactFields, parseJsonChannelMapping, parseJsonObject,
} from './inspector-helpers.ts';
import { useDesktopExportAvailability } from '../use-desktop-export-availability.ts';
import { desktopCodecMessage } from '../../desktop-codec-presentation.ts';
import ExportFormatAvailabilityDialog from './ExportFormatAvailabilityDialog.tsx';
import { useExportDialogSubmission } from './useExportDialogSubmission.ts';
import { editorProjectEditSessionKey } from '../project-edit-session-key.ts';
import {
	constrainExportDialogSampleRate, exportDialogBitRateOptions,
	exportDialogBitRateSelectionReason, exportDialogCompressionLevels,
	exportDialogLegacyAudioProfile,
	exportDialogMaximumAudioSampleRate, exportDialogMetadata, exportDialogMetadataAvailable,
	exportDialogMp3BitRateModeOptions, exportDialogMp3QualityKey, exportDialogMp3QualityOptions,
	exportDialogOpusVbrModeOptions,
	exportDialogOutputChannelCount, exportDialogSampleFormats, exportDialogSampleRateSuggestions,
	exportDialogVorbisQualityOptions, normalizeExportDialogAudioSettings,
} from '../export-dialog-audio-codec-options.ts';
import { samePresetParams } from './effect-helpers.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';
import { isSndfileExportFormat, sndfileFixedSampleRate } from '../../sndfile-formats.ts';
import { ExportRawByteOrder } from './ExportRawByteOrder.tsx';
export function ExportDialog({
	isOpen, controller, snapshot, copy: editorCopy, productId, fileService, locale = snapshot.locale, onClose,
	clipExportRequest = /** @type {Readonly<{ projectSession: string, range: import('../../clip-content-range.ts').ClipContentRange }> | null} */ (null),
}) {
	const formatDescriptions = useTranslationScope('menuTooltips', EXPORT_FORMAT_TOOLTIP_COPY, locale, editorCopy);
	const codecCopy = useTranslationScope('exportCodecOptions', EXPORT_CODEC_OPTION_COPY, locale, editorCopy);
	const copy = useMemo(() => ({ ...editorCopy, ...codecCopy }), [editorCopy, codecCopy]);
	const exportProgress = useAudioEditorTelemetrySelector(controller, (telemetry) => telemetry.taskProgress?.kind === 'export' ? telemetry.taskProgress.value : telemetry.exportProgress);
	const [metadataOpen, setMetadataOpen] = useState(false);
	const [metadataTab, setMetadataTab] = useState('general');
	const [mappingOpen, setMappingOpen] = useState(false);
	const [editingSampleRate, setEditingSampleRate] = useState(false);
	const projectIdentity = exportDialogProjectIdentity(snapshot.project);
	const ownsClipRange = (id) => !clipExportRequest || clipExportRequest.projectSession === editorProjectEditSessionKey(controller, id);
	const clipExportCurrent = ownsClipRange(projectIdentity);
	const clipRange = clipExportCurrent ? clipExportRequest?.range : null;
	const selectionProject = useMemo(() => clipRange ? { ...snapshot.project, selection: clipRange } : snapshot.project,
		[clipRange, snapshot.project]);
	const settingsProjectIdentity = useRef(projectIdentity);
	const [settings, setSettings] = useState(() => createExportDialogInitialSettings(snapshot.project, clipRange ? 'selection' : undefined));
	const [error, setError] = usePresentationFeedback(copy);
	const [presetId, setPresetId] = useState('');
	const [presetName, setPresetName] = useState('');
	const operationOwner = useMemo(
		() => ({ controller, isOpen, projectIdentity, clipExportCurrent }),
		[controller, isOpen, projectIdentity, clipExportCurrent],
	);
	const currentOperationOwner = useRef(operationOwner);
	const graphic = useGraphicWatermarkSelection(operationOwner);
	const submission = useExportDialogSubmission(operationOwner, (cause) => setError(feedbackFailure(cause)));
	const downloadRef = useRef(null);
	const startedDownloadUrl = useRef(snapshot.export?.output?.url || null);
	currentOperationOwner.current = operationOwner;
	const desktop = fileService?.isDesktop === true;
	const bundledVideoAudio = desktop && (productId ?? 'soundscaper') === 'soundscaper'
		&& (settings.format === 'video-mp4' || settings.format === 'video-mov');
	const projectChannelCount = snapshot.project?.masterChannels || 2;
	const availability = useDesktopExportAvailability(fileService, isOpen, operationOwner, settings, projectChannelCount,
		bundledVideoAudio && settings.includeAudio !== false && snapshot.project?.clips?.some((clip) => clip.kind === 'audio'));
	const presetKind = isVideoExportDialogFormat(settings.format) ? 'video' : 'audio';
	const presets = controller.actions.export.presets.list(presetKind);
	useEffect(() => {
		if (!presetId || presets.some((preset) => preset.id === presetId)) return;
		setPresetId(''); setPresetName('');
	}, [presetId, presets]);
	const previewPresetSettings = presetId ? previewPresetSettingsFromDialog(settings, presetKind) : null;
	const presetActions = createExportPresetActions({
		controller, settings, presetId, presetName, presetKind, desktop, projectChannelCount,
		projectSampleRate: snapshot.project?.sampleRate,
		setSettings, setPresetId, setPresetName,
		isCurrent: () => currentOperationOwner.current === operationOwner,
	});
	const hasSelection = Boolean(resolveSelectionRange(selectionProject));
	const hasLoop = Boolean(snapshot.project?.loop?.enabled);
	const exporting = Boolean(snapshot.exporting);
	const settingsDisabled = exporting || submission.pending;
	const progress = Math.round(Math.max(0, Math.min(1, exportProgress ?? snapshot.export?.progress ?? 0)) * 100);
	const output = snapshot.export?.output;
	// The export action admits sources for its chosen delivery, including verified
	// render fallbacks; an unavailable unused Bin source does not block that output.
	const blocked = !clipExportCurrent || !snapshot.ready || snapshot.importing || snapshot.recording || snapshot.processingEffect || !snapshot.project?.clips?.length;
	const hasTimelineVideo = projectHasTimelineVideo(snapshot.project);
	const videoFormat = isVideoExportDialogFormat(settings.format);
	const captionDeliveryUnavailable = videoCaptionDeliveryUnavailable(
		productId, snapshot.project,
	);
	const captionBurnInOnly = framescaperVideoCaptionBurnInAvailable(productId, snapshot.project);
	const captionTracks = captionBurnInOnly
		? (snapshot.project.videoCaptionTracks ?? []).filter(track => track.sequenceId === snapshot.project.primarySequenceId)
		: (snapshot.project?.tracks || []).filter(track => track?.type === 'label');
	const admRequired = settings.format === 'bw64' && settings.adm == null;
	const admPassthrough = settings.format === 'bw64' && settings.adm?.mode === 'passthrough';
	// Only an authored programme carries the positions a binaural render places
	// from, and only outside BW64, whose metadata would describe channels the
	// delivery no longer has.
	const binauralAvailable = settings.format !== 'bw64'
		&& !videoFormat
		&& settings.mode === 'mix'
		&& settings.adm?.mode === 'authored';
	const { outputValue, outputOptions, outputNoLabelsHint, labelChapterOptions, chapterLabelTrackId } = useExportDialogOutput({
		project: snapshot.project, copy, hasSelection, hasLoop,
		sequences: snapshot.masteringSequences?.sequences, settings, setSettings,
	});
	const chooseOutput = (value) => setSettings((current) => normalizeExportDialogAudioSettings(
		{ ...current, ...exportDialogOutputSettings(value) }, desktop, projectChannelCount,
	));

	useEffect(() => {
		setError('');
	}, [operationOwner, setError]);

	useEffect(() => {
		if (settingsProjectIdentity.current === projectIdentity) return;
		settingsProjectIdentity.current = projectIdentity;
		setSettings(createExportDialogInitialSettings(snapshot.project));
		setError('');
		setPresetId('');
		setPresetName('');
		setMappingOpen(false);
		setEditingSampleRate(false);
	}, [projectIdentity, snapshot.project, setError]);


	useEffect(() => {
		if (!isOpen) {
			setMetadataOpen(false);
			setMetadataTab('general');
			setMappingOpen(false);
		}
	}, [isOpen, setError]);

	const outputUrl = output?.url;
	useEffect(() => {
		// The file is ready, so the download starts itself: the operator asked for
		// an export, not for a link to press afterwards. The link stays visible for
		// a second copy, and for the browsers that refuse a scripted download.
		if (!isOpen || !outputUrl || startedDownloadUrl.current === outputUrl) return;
		startedDownloadUrl.current = outputUrl;
		downloadRef.current?.click();
	}, [isOpen, outputUrl]);

	useEffect(() => {
		if (!['bwf', 'bw64'].includes(settings.format) && metadataTab === 'bext') setMetadataTab('general');
		if (settings.format !== 'bw64' && metadataTab === 'adm') setMetadataTab('general');
	}, [metadataTab, settings.format]);

	useEffect(() => {
		if (isVideoExportDialogFormat(settings.format) && !hasTimelineVideo) {
			setPresetId(''); setPresetName('');
			setSettings((current) => ({ ...current, format: 'wav', deliveryTarget: '' }));
			return;
		}
		const descriptor = exportDialogAudioFormatDescriptor(settings.format);
		const sampleFormats = descriptor ? exportDialogSampleFormats(settings.format, desktop) : [];
		if (sampleFormats?.length && !sampleFormats.includes(settings.sampleFormat)) {
			setSettings((current) => ({ ...current, sampleFormat: settings.format === 'wav' ? 'int16' : sampleFormats[0] }));
		} else if (isFloatingPointExportSampleFormat(settings.sampleFormat) && settings.dither !== 'none') {
			setSettings((current) => ({ ...current, dither: 'none' }));
		}
	}, [desktop, hasTimelineVideo, settings.dither, settings.format, settings.sampleFormat]);
	const set = (name, value) => setSettings((current) => changeSpatialExportSetting(current, name, value));
	const setCodec = (name, value) => setSettings((current) => normalizeExportDialogAudioSettings(
		{ ...current, [name]: value }, desktop, projectChannelCount,
	));
	// A delivery target states the container it delivers, so the format control
	// has to follow it: the request already does, and a dropdown still reading
	// MP4 while a WebM lands is the dialog telling the operator something untrue.
	// The preview follows the delivery while this dialog is open, so a 9:16
	// reframing can be judged before the render rather than after it.
	useEffect(() => {
		if (!videoFormat) {
			controller.actions.export.previewDeliveryCanvas(null);
			return undefined;
		}
		const canvas = videoExportDialogCanvas(settings);
		controller.actions.export.previewDeliveryCanvas(Object.keys(canvas).length > 0 ? canvas : null);
		return () => controller.actions.export.previewDeliveryCanvas(null);
	}, [controller, settings, videoFormat]);
	const setVideoDeliverySetting = (name, value) => setSettings((current) => changeVideoDeliveryDialogSetting(current, name, value));
	const setFormat = (format, fromCodecMode = false) => setSettings((previous) => {
		const current = restoreExportDialogWavePcm(previous, format);
		return normalizeExportDialogAudioSettings({
			...current,
			format,
			telephonyG711: fromCodecMode && exportDialogFormatValue(format) === UNCOMPRESSED_AUDIO_FORMAT,
			deliveryTarget: '',
			sampleFormat: exportDialogSampleFormatForHeader(format, current, desktop),
			sampleRate: constrainExportDialogSampleRate(current.sampleRate, format, desktop),
			bitRate: String(MEDIA_EXPORT_FORMATS[format]?.defaults.bitRate ?? current.bitRate),
			compressionLevel: format === 'flac' ? '5' : format === 'wavpack' ? '2' : current.compressionLevel,
			channelMapping: format === 'bwf' ? 'stereo' : current.channelMapping,
		}, desktop, projectChannelCount);
	});
	const metadataAvailable = exportDialogMetadataAvailable(settings.format, desktop);
	const start = () => submission.start(() => {
		if (clipExportRequest && !ownsClipRange(controller.getSnapshot().project?.id)) return;
		setError('');
		if (desktopFormatRefusal) throw new Error(desktopFormatRefusal);
		const admittedSettings = normalizeExportDialogAudioSettings(settings, desktop, projectChannelCount);
		setSettings(admittedSettings);
		const customMetadata = metadataAvailable
			? parseJsonObject(settings.metadataCustom, copy.customMetadata, copy)
			: {};
		const metadata = compactFields(exportDialogMetadataFields(settings, customMetadata));
		const request = createExportDialogRequest({ ...admittedSettings, chapterLabelTrackId }, {
			metadata: exportDialogMetadata(admittedSettings.format, desktop, metadata), desktop,
			captionDeliveryUnavailable, captionBurnInOnly, project: selectionProject,
			bext: admittedSettings.bext,
			adm: admittedSettings.adm,
			channelMapping: videoFormat
				? undefined
				: admittedSettings.binaural || admittedSettings.earLayout ? 'preserve' : admittedSettings.channelMapping === 'custom'
					? parseJsonChannelMapping(admittedSettings.channelMatrix, copy.customChannelMapping, copy)
					: admittedSettings.channelMapping,
		});
		const graphicWatermark = productId === 'framescaper' && videoFormat ? graphic.capture() : undefined;
		const textWatermark = productId === 'framescaper' && videoFormat ? statedVideoTextWatermark(admittedSettings) : undefined;
		return controller.actions.export.start({ ...request, ...(graphicWatermark ? { graphicWatermark } : {}), ...(textWatermark ? { textWatermark } : {}) });
	});

	const qualityChannelCount = desktop
		? availability.query?.operations?.[0]?.channelCount ?? projectChannelCount
		: exportDialogOutputChannelCount(settings, projectChannelCount);
	const mp3Format = settings.format === 'mp3';
	const opusFormat = settings.format === 'opus';
	/* MP3 carries Audacity's Bit Rate Mode, and its Quality row follows the mode. */
	const mp3BitRateMode = settings.bitRateMode || 'preset';
	const mp3QualityKey = exportDialogMp3QualityKey(mp3BitRateMode);
	const formatQualityOptions = mp3Format
		? exportDialogMp3QualityOptions(
			mp3BitRateMode, copy, desktop, settings.sampleRate, qualityChannelCount,
		)
		: exportDialogBitRateOptions(settings.format, desktop, settings.sampleRate, qualityChannelCount);
	const maximumAudioSampleRate = exportDialogMaximumAudioSampleRate(settings.format, desktop);
	const formatDescriptor = exportDialogAudioFormatDescriptor(settings.format);
	const formatValue = exportDialogFormatValue(settings.format, settings.telephonyG711);
	const codecMode = exportDialogCodecMode(settings.format, desktop, copy, settings.telephonyG711);
	const uncompressedAudio = formatValue === UNCOMPRESSED_AUDIO_FORMAT;
	const audioHeader = exportDialogAudioHeader(settings.format);
	const sampleFormatValue = uncompressedAudio && audioHeader !== settings.format ? settings.format : settings.sampleFormat;
	const legacyAudioProfile = exportDialogLegacyAudioProfile(settings.format);
	const legacyChannelOptions = legacyAudioProfile ? ['custom', ...[
		['preserve', projectChannelCount], ['mono', 1], ['stereo', 2],
	].filter(([, channels]) => legacyAudioProfile.channelCounts.includes(channels)).map(([mapping]) => mapping)] : null;
	const invalidLegacyMapping = legacyAudioProfile && settings.channelMapping === 'custom'
		&& !legacyAudioProfile.channelCounts.includes(exportDialogOutputChannelCount(settings, projectChannelCount));
	const sampleFormatOptions = formatDescriptor ? exportDialogSampleFormatOptions(uncompressedAudio ? audioHeader : isSndfileExportFormat(settings.format) ? settings.format : formatValue, desktop, copy) : [];
	const desktopFormatRefusal = desktop
		? (!availability.available ? desktopCodecMessage('codecUnavailableTitle', copy, { format: settings.format })
			: !videoFormat ? exportDialogBitRateSelectionReason(
				settings.format, settings[mp3Format ? mp3QualityKey : 'bitRate'], formatQualityOptions, desktop, copy,
			) : null)
		: null;
	const sndfileFormat = isSndfileExportFormat(settings.format);
	const pcmFormat = !sndfileFormat && Boolean(formatDescriptor?.sampleFormats?.length);
	const fixedSndfileRate = sndfileFormat && sndfileFixedSampleRate(settings.format, settings.sampleFormat);
	const amrFormat = isAmrFormat(settings.format);
	const bitrateFormat = mediaExportDefaultBitRate(settings.format) !== undefined;
	const requestClose = () => {
		if (metadataOpen) {
			setMetadataOpen(false);
			return;
		}
		if (!exporting) {
			if (submission.cancel()) {
				try { void Promise.resolve(controller.actions.export.cancel()).catch(() => undefined); }
				catch { /* Closing still dismisses a canceled submission if cancellation fails. */ }
			}
			onClose?.();
		}
	};
	if (metadataOpen) {
		return (
			<ExportDialogMetadataPanel
				isOpen={isOpen}
				copy={copy}
				format={settings.format}
				project={snapshot.project}
				settings={settings}
				activeTab={metadataTab}
				onTabChange={setMetadataTab}
				onChange={set}
				onClose={() => setMetadataOpen(false)}
			/>
		);
	}
	return (
		<AudioEditorDialogShell
			isOpen={isOpen}
			title={exportSurfaceDialogTitle(copy, productId)}
			onClose={requestClose}
			closeOnEscape={!exporting}
			closeOnOutside={!exporting}
			width={640}
			className="audio-editor-export-dialog"
			dataAttributes={{ 'data-export-dialog': '' }}
			footer={(
				<DialogFooter
					className="audio-editor-dialog-footer audio-editor-export-dialog__footer"
					leftContent={<><Button variant="secondary" disabled={settingsDisabled || !metadataAvailable} onClick={() => setMetadataOpen(true)}>{copy.metadata}</Button>{exporting && <div className="audio-editor-export-progress" data-export-progress aria-live="polite"><ProgressBar value={progress} width="100%" /><output>{progress}%</output></div>}</>}
					rightContent={exporting ? (
						<span data-export-action="cancel"><Button disabled={!exporting} onClick={() => controller.actions.export.cancel()}>{copy.cancelExport}</Button></span>
					) : (
						<>
							<Button variant="secondary" onClick={requestClose}>{copy.cancel}</Button>
							<span data-export-action="start"><Button variant="primary" disabled={settingsDisabled || blocked || admRequired || invalidLegacyMapping || Boolean(desktopFormatRefusal)} onClick={start}>{copy.startExport}</Button></span>
						</>
					)}
				/>
			)}
		>
			<div className="audio-editor-export-dialog__body">
				<ExportPresetSection
					key={projectIdentity}
					copy={copy}
					presets={presets}
					selectedId={presetId}
					disabled={settingsDisabled || blocked}
					resetKey={projectIdentity}
					unsaved={Boolean(presetId) && (previewPresetSettings === null || !samePresetParams(
						previewPresetSettings,
						previewPresetSettingsFromPreset(presets.find((preset) => preset.id === presetId), {
							desktop, projectSampleRate: snapshot.project?.sampleRate, projectChannelCount,
							currentFormat: settings.format, adm: settings.adm,
						}),
					))}
					onError={(cause) => currentOperationOwner.current === operationOwner && setError(
						cause == null ? '' : (cause instanceof Error ? cause.message : String(cause)),
					)}
					{...presetActions}
				/>
				<div className="audio-editor-export-dialog__content">
				<section className="audio-editor-export-section">
					<h3>{copy.exportSection}</h3>
					<LabeledDropdown label={copy.format} hook="format" showSeparators value={formatValue} onChange={(format) => {
						if (format === formatValue) void availability.retry();
						else setFormat(exportDialogInitialFormat(format));
					}} disabled={settingsDisabled} options={[
						...exportDialogAudioFormatOptions(copy, desktop, formatDescriptions),
						...(hasTimelineVideo ? VIDEO_EXPORT_DIALOG_FORMATS.filter((descriptor) => (!descriptor.desktopOnly || desktop) && (!descriptor.productId || descriptor.productId === (productId || 'soundscaper'))).map((descriptor) => ({
							value: descriptor.id,
							label: copy[descriptor.labelKey] ?? descriptor.label,
							tooltip: exportDialogFormatTooltip(descriptor.id, formatDescriptions),
						})) : []),
					]} />
					<LabeledDropdown label={copy.exportMode} hook="output" value={outputValue} onChange={chooseOutput} disabled={settingsDisabled || admPassthrough} options={outputOptions} />
					{labelChapterOptions.length > 0 && <LabeledDropdown label={copy.embeddedChapterTrack} hook="chapterLabelTrack"
						value={chapterLabelTrackId} onChange={(value) => set('chapterLabelTrackId', value)}
						disabled={settingsDisabled} options={labelChapterOptions} />}
					<ExportOutputHints copy={copy} project={snapshot.project} noLabelsHint={outputNoLabelsHint} singleFileOnly={videoFormat || ['bw64', 'sd2'].includes(settings.format)} />
				</section>
				<Separator />
				<section className="audio-editor-export-section">
					<h3>{videoFormat ? (copy.videoOptionsSection || copy.videoTrack) : copy.audioOptionsSection}</h3>
					{uncompressedAudio && <LabeledDropdown label={copy.exportAudioHeader} hook="audioHeader" value={audioHeader}
						onChange={(value) => { if (value !== audioHeader) setFormat(value); }} disabled={settingsDisabled}
						options={exportDialogAudioHeaderOptions(copy, desktop, formatDescriptions)} />}
					{codecMode && <LabeledDropdown label={codecMode.label} hook="codecMode" value={settings.format}
						onChange={(value) => { if (value !== settings.format) setFormat(value, true); }}
						disabled={settingsDisabled} options={codecMode.options} />}
					{!videoFormat && (
						<ExportChannelsField
							copy={copy}
							value={settings.binaural || settings.earLayout ? 'preserve' : settings.channelMapping}
							disabled={settingsDisabled || amrFormat || settings.format === 'bw64' || settings.binaural || Boolean(settings.earLayout)}
							eligibleOptions={legacyChannelOptions}
							onChange={(value) => setCodec('channelMapping', value)}
							onEditMapping={() => setMappingOpen(true)}
						/>
					)}
					{!videoFormat && (sampleFormatOptions.length ? (
						<LabeledDropdown label={uncompressedAudio ? copy.exportAudioEncoding : (copy.sampleFormat || copy.bitDepth)} hook="bitDepth" value={sampleFormatValue}
							onChange={(value) => setSettings(current => changeExportDialogSampleFormat(current, value, desktop, projectChannelCount))}
							disabled={settingsDisabled || admPassthrough} options={sampleFormatOptions} />
					) : bitrateFormat ? (
						<>
							{mp3Format && (
								<LabeledDropdown label={copy.bitRateMode} hook="bitRateMode" value={mp3BitRateMode} onChange={(value) => setCodec('bitRateMode', value)} disabled={settingsDisabled} options={exportDialogMp3BitRateModeOptions(copy)} />
							)}
							{opusFormat && (
								<LabeledDropdown label={copy.vbrMode} hook="vbrMode" value={settings.vbrMode || 'on'} onChange={(value) => setCodec('vbrMode', value)} disabled={settingsDisabled} options={exportDialogOpusVbrModeOptions(copy)} />
							)}
							<LabeledDropdown label={copy.quality} hook="quality" value={settings[mp3Format ? mp3QualityKey : 'bitRate']} onChange={(value) => setCodec(mp3Format ? mp3QualityKey : 'bitRate', value)} disabled={settingsDisabled} options={formatQualityOptions} />
						</>
					) : settings.format === 'ogg-vorbis' ? (
						<LabeledDropdown label={copy.quality} hook="quality" value={settings.quality} onChange={(value) => setCodec('quality', value)} disabled={settingsDisabled} options={exportDialogVorbisQualityOptions(desktop)} />
					) : null)}
					{!videoFormat && ['flac', 'wavpack'].includes(settings.format) && (
						<LabeledDropdown label={copy.quality} hook="quality" value={settings.compressionLevel} onChange={(value) => setCodec('compressionLevel', value)} disabled={settingsDisabled} options={exportDialogCompressionLevels(settings.format, desktop).map((level) => ({ value: String(level), label: `${copy.level} ${level}` }))} />
					)}
					{settings.format === 'raw' && <ExportRawByteOrder copy={copy} disabled={settingsDisabled} sampleFormat={settings.sampleFormat} value={settings.byteOrder} onChange={(value) => set('byteOrder', value)} />}
					{!videoFormat && <label className="audio-editor-field" data-export-field="sampleRate"><EditorControlLabel>{copy.sampleRate}</EditorControlLabel><input type="number" min="8000" max={maximumAudioSampleRate} step="1" list="audio-editor-export-rates" value={settings.sampleRate} disabled={settingsDisabled || admPassthrough || amrFormat || Boolean(fixedSndfileRate) || legacyAudioProfile?.sampleRates.length === 1} onFocus={() => setEditingSampleRate(true)} onChange={(event) => set('sampleRate', event.currentTarget.value)} onBlur={() => { setEditingSampleRate(false); setCodec('sampleRate', settings.sampleRate); }} /><datalist id="audio-editor-export-rates">{exportDialogSampleRateSuggestions(maximumAudioSampleRate, snapshot.project?.sampleRate, settings.format, desktop).map((value) => <option key={value} value={value} />)}</datalist></label>}
					<ExportEmbeddedChaptersField copy={copy} settings={settings} project={selectionProject} exporting={settingsDisabled} onChange={set} />
					{videoFormat && (
						<VideoDeliveryFields
							copy={copy}
							disabled={settingsDisabled}
							labelTracks={captionTracks}
							settings={settings}
							onChange={setVideoDeliverySetting}
							bundledAudio={bundledVideoAudio}
							captionDeliveryUnavailable={captionDeliveryUnavailable} captionBurnInOnly={captionBurnInOnly}
						/>
					)}
					{productId === 'framescaper' && videoFormat && <GraphicWatermarkFields {...graphic} locale={locale} disabled={exporting} />}
					{productId === 'framescaper' && videoFormat && <PhotoTextWatermarkFields value={settings.textWatermark ?? DEFAULT_IMAGE_EXPORT_TEXT_SELECTION}
						locale={locale} disabled={exporting} onChange={value => { set('textWatermark', value); }} />}
				</section>
				{!videoFormat && (
					<ExportRenderingSection
						copy={copy}
						settings={settings}
						exporting={settingsDisabled}
						admPassthrough={admPassthrough}
						pcmFormat={pcmFormat}
						binauralAvailable={binauralAvailable}
						onChange={set}
					/>
				)}
				{settings.format === 'custom-ffmpeg' && (
					<>
						<Separator />
						<details className="audio-editor-export-details" open>
							<summary>{copy.advancedOptions}</summary>
							<div className="audio-editor-export-section">
								<label className="audio-editor-field"><EditorControlLabel>{copy.customExtension}</EditorControlLabel><TextInput value={settings.customExtension} disabled={settingsDisabled} onChange={(value) => set('customExtension', value)} width="100%" /></label>
								<label className="audio-editor-field"><EditorControlLabel>{copy.customMimeType}</EditorControlLabel><TextInput value={settings.customMimeType} disabled={settingsDisabled} onChange={(value) => set('customMimeType', value)} width="100%" /></label>
								<label className="audio-editor-field"><EditorControlLabel>{copy.customArguments}</EditorControlLabel><TextInput multiline value={settings.customArguments} disabled={settingsDisabled} onChange={(value) => set('customArguments', value)} width="100%" /></label>
							</div>
						</details>
					</>
				)}
				{admRequired && <p className="audio-editor-field-error" role="alert">{copy.bw64AdmRequired}</p>}
				{invalidLegacyMapping && <p className="audio-editor-field-error" role="alert">{copy.exportChannelCountUnavailable.replace('{channels}', legacyAudioProfile.channelCounts.join(', '))}</p>}
				{error && <p className="audio-editor-field-error" role="alert">{error}</p>}
				<a
					ref={downloadRef}
					className="audio-editor-export-download"
					data-export-download
					href={output?.url || '#'}
					download={output?.fileName || ''}
					hidden={!output?.url}
				>{output?.fileName || copy.done}</a>
				</div>
			</div>
			<ExportFormatAvailabilityDialog
				problem={editingSampleRate ? null : availability.problem} installing={availability.installing} copy={copy}
				format={formatDescriptor?.label || copy[VIDEO_EXPORT_DIALOG_FORMATS.find(descriptor => descriptor.id === settings.format)?.labelKey] || settings.format}
				sampleRate={settings.sampleRate} channelCount={qualityChannelCount}
				onClose={availability.dismiss} onInstall={availability.install}
			/>
			{mappingOpen && (
				<ExportChannelMappingDialog
					copy={copy}
					inputChannelCount={projectChannelCount}
					value={settings.channelMatrix}
					onCommit={(channelMatrix) => setSettings((current) => normalizeExportDialogAudioSettings(
						{ ...current, channelMapping: 'custom', channelMatrix }, desktop, projectChannelCount,
					))}
					onClose={() => setMappingOpen(false)}
				/>
			)}
		</AudioEditorDialogShell>
	);
}

export default ExportDialog;
