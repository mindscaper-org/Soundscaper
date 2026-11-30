/* SPDX-License-Identifier: AGPL-3.0-only */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MIDI_INSTRUMENTS, type MidiInstrument } from '../../midi-model.ts';
import { midiNativeInstallationId } from '../../midi-native-installation-id.ts';
import type { TracktionMidiInstrumentActions } from '../../tracktion-midi-instrument-contract.ts';
import { nativePluginPresetBridge } from '../../controller/effects/native-plugin-preset-runtime.ts';
import { resolveSoundscaperNativeServicesBridge } from '../soundscaper-native-services-bridge.ts';
import { midiNativeInstrumentChoices, type MidiNativeInstrumentChoice } from './midi-native-instrument-choices.ts';
import { Dropdown } from '@soundscaper/design-system/Dropdown';
import { resolveMidiCopy } from '../../../i18n/editor-midi-copy.ts';
import { openSoundscaperMidiInstrumentSettings } from './SoundscaperNativeServicesSurface.tsx';
import { subscribeNativePluginRegistryChanges } from '../native-plugin-registry-events.ts';

interface Props {
	readonly controller: {
		getSnapshot(): { readonly selectedTrackId?: string | null };
		readonly tracktionMidiInstruments?: TracktionMidiInstrumentActions;
		readonly actions: {
			readonly timeline: { selectTrack(trackId: string): unknown };
			readonly midi: { setInstrument(trackId: string, instrument: MidiInstrument): unknown };
		};
	};
	readonly track: { readonly id: string };
	readonly instrument: MidiInstrument;
	readonly sampleRate: number;
	readonly disabled: boolean;
	readonly copy: Readonly<Record<string, string>>;
	readonly tabIndex: number;
	readonly run: (operation: () => unknown) => unknown;
}

/** Instrument availability lives inside the existing MIDI selector, independently of effect menus. */
export default function MidiInstrumentSelect({ controller, track, instrument, sampleRate, disabled, copy: inputCopy, tabIndex, run }: Props) {
	const copy = useMemo(() => resolveMidiCopy(inputCopy), [inputCopy]);
	const [choices, setChoices] = useState<readonly MidiNativeInstrumentChoice[]>([]);
	const selectionRevision = useRef(0);
	useLayoutEffect(() => () => { selectionRevision.current += 1; }, [controller, disabled, track.id]);
	const tracktion = (typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__) ? controller.tracktionMidiInstruments : undefined;
	const bridge = tracktion ?? resolveSoundscaperNativeServicesBridge();
	const refresh = useCallback(async () => bridge ? midiNativeInstrumentChoices(await bridge.listNativePlugins(), track) : [], [bridge, track]);
	useEffect(() => {
		let current = true;
		let generation = 0;
		const update = () => {
			const requested = ++generation;
			void refresh().then(next => { if (current && requested === generation) setChoices(next); })
				.catch(() => { if (current && requested === generation) setChoices([]); });
		};
		const unsubscribe = subscribeNativePluginRegistryChanges(update);
		update();
		return () => { current = false; unsubscribe(); };
	}, [refresh]);
	const selected = typeof instrument === 'string' ? instrument : `native:${midiNativeInstallationId(instrument)}`;
	const options = useMemo(() => [
		...(typeof instrument !== 'string' && !choices.some(choice => `native:${choice.installationId}` === selected)
			? [{ value: selected, label: instrument.name }] : []),
		...MIDI_INSTRUMENTS.map(value => ({ value, label: copy[value] })),
		...choices.map(choice => ({ value: `native:${choice.installationId}`, label: choice.label })),
		...(bridge ? [{ value: 'native:settings', label: copy.instrumentSettings }] : []),
	], [bridge, choices, copy, instrument, selected]);
	const assign = (value: string) => {
		const revision = ++selectionRevision.current;
		if (!value.startsWith('native:')) {
			run(() => controller.actions.midi.setInstrument(track.id, value as MidiInstrument));
			return;
		}
		run(async () => {
			if (controller.getSnapshot().selectedTrackId !== track.id) await controller.actions.timeline.selectTrack(track.id);
			const isCurrent = () => revision === selectionRevision.current && controller.getSnapshot().selectedTrackId === track.id;
			if (!isCurrent()) return;
			if (value === 'native:settings') {
				if (tracktion) await tracktion.openSettings(track.id, copy);
				else openSoundscaperMidiInstrumentSettings(controller);
				return;
			}
			const installationId = value.slice('native:'.length);
			if (tracktion) {
				await tracktion.assign(track.id, installationId, isCurrent);
				return;
			}
			const native = nativePluginPresetBridge(controller);
			if (!native) throw new Error('The desktop MIDI instrument runtime is unavailable.');
			await native.selectNativePluginInstallation({ installationId });
			if (!isCurrent()) return;
			const instance = await native.instantiateNativePlugin({ installationId, instanceId: null, sampleRate });
			await native.closeNativePluginInstance({ instanceId: instance.instanceId });
		});
	};
	return <Dropdown ariaLabel={copy.instrument} options={options} value={selected} onChange={assign}
		disabled={disabled} tabIndex={tabIndex} width="100%" />;
}
