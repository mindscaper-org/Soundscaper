import EffectAutoIdleOverrides from './EffectAutoIdleOverrides.tsx';
import TemporaryDataPreferencesPanel, { type TemporaryDataFileService } from './TemporaryDataPreferencesPanel.tsx';
import type { TemporaryDataPreferences } from '../../saving-preferences.ts';
/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useId, useState } from 'react';
import { Button } from '@soundscaper/design-system/Button';
import { PreferencePanel } from '@soundscaper/design-system/PreferencePanel';
import { Separator } from '@soundscaper/design-system/Separator';
import type { AudioEditorPerformancePreferences } from '../../performance-preferences.ts';
import type { WaveformDisplayPreferences } from '../../waveform-display-preferences.ts';
import PreferenceDropdownField from './PreferenceDropdownField.jsx';
import PreferenceCheckbox from '../EditorPreferenceCheckbox.tsx';
import PreferenceNumberInput from './PreferenceNumberInput.tsx';
import { MAXIMUM_EFFECT_MEMORY_LIMIT_GIB } from '../../effect-memory-budget.ts';
import {
	AUDIO_COM_DEFAULT_SERVER_URL, normalizeAudioComServerUrl,
	type AudioEditorAdvancedPreferences,
} from '../../advanced-preferences.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

interface AdvancedPreferencesCopy {
	readonly advancedEffectMemory: string;
	readonly advancedEffectMemoryLimit: string;
	readonly advancedEffectMemoryDescription: string;
	readonly advancedAudioServer: string;
	readonly advancedAudioServerDescription: string;
	readonly advancedAudioServerInvalid: string;
	readonly advancedAudioServerSave: string;
	readonly advancedAudioServerUrl: string;
	readonly advancedAudioServerUseDefault: string;
	readonly optimizeFor: string;
	readonly optimizeForMemory: string;
	readonly optimizeForSpeed: string;
	readonly optimizeForDescription: string;
	readonly waveformRenderer: string;
	readonly waveformRendererCanvas: string;
	readonly waveformRendererGpu: string;
	readonly effectAutoIdleOverrides: string;
	readonly effectAutoIdleInherit: string;
	readonly suspendIdleEffectProcessing: string;
	readonly suspendIdleEffectProcessingDescription: string;
}

interface AdvancedPreferencesPageProps {
	readonly controller: { readonly actions: { readonly preferences: {
		readonly update: (changes: {
			readonly advanced?: Partial<AudioEditorAdvancedPreferences>;
			readonly temporaryData?: Partial<TemporaryDataPreferences>;
			readonly performance?: AudioEditorPerformancePreferences;
			readonly waveformDisplay?: Partial<WaveformDisplayPreferences>;
		}) => unknown;
	} } };
	readonly preferences: {
		readonly advanced: AudioEditorAdvancedPreferences;
		readonly temporaryData?: TemporaryDataPreferences;
		readonly performance?: AudioEditorPerformancePreferences;
		readonly waveformDisplay?: WaveformDisplayPreferences;
	};
	readonly productId?: string;
	readonly fileService?: TemporaryDataFileService & Readonly<{ desktopHostAvailable?: boolean }>;
	readonly copy: AdvancedPreferencesCopy;
	readonly run: (operation: () => unknown) => unknown;
}

export default function AdvancedPreferencesPage({ controller, preferences, copy, run, fileService, productId = 'soundscaper' }: AdvancedPreferencesPageProps) {
	const serverUrl = preferences.advanced.audioComServerUrl;
	const [draft, setDraft] = useState(serverUrl);
	const [invalid, setInvalid] = useState(false);
	const fieldId = useId();
	const idleDescriptionId = useId();
	useEffect(() => { setDraft(serverUrl); setInvalid(false); }, [serverUrl]);
	const save = (value: string) => {
		let audioComServerUrl: string;
		try { audioComServerUrl = normalizeAudioComServerUrl(value); }
		catch { setInvalid(true); return; }
		setInvalid(false);
		setDraft(audioComServerUrl);
		if (audioComServerUrl !== serverUrl) run(() => controller.actions.preferences.update({ advanced: { audioComServerUrl } }));
	};
	return <>
		<TemporaryDataPreferencesPanel controller={controller} preferences={preferences.temporaryData} copy={copy as unknown as Record<string, unknown>} fileService={fileService} run={run} />
		<Separator />
		{(fileService?.isDesktop === true || fileService?.desktopHostAvailable === true) && <>
			<PreferencePanel title={copy.advancedEffectMemory}>
				<div className="kw-audio-editor-preferences__field">
					<span>{copy.advancedEffectMemoryLimit}</span>
					<PreferenceNumberInput label={copy.advancedEffectMemoryLimit} value={preferences.advanced.effectMemoryLimitGiB}
						minimum={1} maximum={MAXIMUM_EFFECT_MEMORY_LIMIT_GIB} integer
						onCommit={effectMemoryLimitGiB => run(() => controller.actions.preferences.update({ advanced: { effectMemoryLimitGiB } }))} />
				</div>
				<p className="kw-audio-editor-preferences__note">{copy.advancedEffectMemoryDescription}</p>
			</PreferencePanel>
			<Separator />
		</>}
		<PreferencePanel title={copy.optimizeFor}>
			<div className="kw-audio-editor-preferences__grid">
				<PreferenceDropdownField label={copy.optimizeFor} value={preferences.performance?.optimizeFor ?? 'memory'}
					onChange={(value: AudioEditorPerformancePreferences['optimizeFor']) => run(() => controller.actions.preferences.update({
						performance: { optimizeFor: value },
					}))} options={[
						{ value: 'memory', label: copy.optimizeForMemory },
						{ value: 'speed', label: copy.optimizeForSpeed },
					]} />
			</div>
			<p className="kw-audio-editor-preferences__note">{copy.optimizeForDescription}</p>
		</PreferencePanel>
		<Separator />
		<PreferencePanel title={copy.suspendIdleEffectProcessing}>
			<PreferenceCheckbox label={copy.suspendIdleEffectProcessing}
				checked={preferences.advanced.suspendIdleEffectProcessing !== false}
				ariaDescribedBy={idleDescriptionId}
				onChange={(enabled) => run(() => controller.actions.preferences.update({ advanced: { suspendIdleEffectProcessing: enabled } }))} />
			<p className="kw-audio-editor-preferences__note" id={idleDescriptionId}>{copy.suspendIdleEffectProcessingDescription}</p>
			<EffectAutoIdleOverrides preferences={preferences.advanced} copy={copy}
				onChange={effectAutoIdleOverrides => { run(() => controller.actions.preferences.update({ advanced: { effectAutoIdleOverrides } })); }} />
		</PreferencePanel>
		<Separator />
		<PreferencePanel title={copy.waveformRenderer}>
			<PreferenceDropdownField label={copy.waveformRenderer} value={preferences.waveformDisplay?.renderer ?? 'canvas'}
				onChange={(renderer: NonNullable<WaveformDisplayPreferences['renderer']>) => run(() => controller.actions.preferences.update({
					waveformDisplay: { renderer },
				}))} options={[
					{ value: 'canvas', label: copy.waveformRendererCanvas },
					{ value: 'gpu', label: copy.waveformRendererGpu },
				]} />
		</PreferencePanel>
		{productId === 'soundscaper' && <>
			<Separator />
			<PreferencePanel title={copy.advancedAudioServer}>
				<label className="kw-audio-editor-preferences__field" htmlFor={fieldId}>
					<EditorControlLabel>{copy.advancedAudioServerUrl}</EditorControlLabel>
					<input id={fieldId} type="url" value={draft} autoComplete="off" spellCheck={false}
						aria-invalid={invalid || undefined} aria-describedby={`${fieldId}-note${invalid ? ` ${fieldId}-error` : ''}`}
						onChange={(event) => { setDraft(event.currentTarget.value); setInvalid(false); }}
						onKeyDown={(event) => {
							if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
							event.preventDefault(); save(draft);
						}} />
				</label>
				<p className="kw-audio-editor-preferences__note" id={`${fieldId}-note`}>{copy.advancedAudioServerDescription}</p>
				{invalid && <p role="alert" id={`${fieldId}-error`}>{copy.advancedAudioServerInvalid}</p>}
				<div className="kw-audio-editor__custom-workspace-actions">
					<Button variant="primary" disabled={draft.trim() === serverUrl} onClick={() => save(draft)}>{copy.advancedAudioServerSave}</Button>
					<Button variant="secondary" disabled={draft === AUDIO_COM_DEFAULT_SERVER_URL && serverUrl === AUDIO_COM_DEFAULT_SERVER_URL}
						onClick={() => save(AUDIO_COM_DEFAULT_SERVER_URL)}>{copy.advancedAudioServerUseDefault}</Button>
				</div>
			</PreferencePanel>
		</>}
	</>;
}
