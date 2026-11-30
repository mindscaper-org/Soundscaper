/* SPDX-License-Identifier: AGPL-3.0-only */

import type { createAudioEditorController } from '../common/editor/app.js';
import { registerMidiInstrumentProvider } from '../common/editor/engine/midi-audio-renderer.ts';
import { readMidiTrack, type MidiInstrument } from '../common/editor/midi-model.ts';
import { midiNativeInstallationId } from '../common/editor/midi-native-installation-id.ts';
import { normalizeMidiNativeInstrument, type MidiNativeInstrument } from '../common/editor/midi-native-instrument.ts';
import { readNativePluginParameterDescriptors, readNativePluginParameterValue } from '../common/editor/native-plugin-parameters.ts';
import { TRACKTION_MIDI_PORT_EVENT, type TracktionMidiInstrumentActions, type TracktionMidiInstrumentBridge } from '../common/editor/tracktion-midi-instrument-contract.ts';
import type { TracktionEffectParameterChange } from './tracktion-effect-contract.ts';

export type TracktionMidiController = Pick<ReturnType<typeof createAudioEditorController>, 'project' | 'getSnapshot' | 'subscribe' | 'actions'
	| 'captureProjectGeneration' | 'assertProjectGeneration'>;

export function createTracktionMidiInstrumentController(controller: TracktionMidiController, bridge: TracktionMidiInstrumentBridge) {
	let closing = false;
	let runtime: ReturnType<typeof loadRuntime> | undefined;
	let closeSettings: (() => void) | undefined;
	async function loadRuntime() {
		const implementation = await import('../common/editor/controller/track-audio/native-midi-instrument-runtime.ts');
		const sessions = implementation.createNativeMidiInstrumentSessions({
			open: (installationId, instanceId, sampleRate) => bridge.openInstrument({ installationId, instanceId, sampleRate }),
			close: instanceId => bridge.closeInstrument(instanceId),
		}, TRACKTION_MIDI_PORT_EVENT);
		return { sessions, encode: implementation.encodeNativeMidiState, decode: implementation.decodeNativeMidiState };
	}
	const useRuntime = () => runtime ??= loadRuntime();
	const unregister = registerMidiInstrumentProvider(async (instrument, rate) => {
		if (closing) throw new Error('The Tracktion instrument editor has closed.');
		return await (await useRuntime()).sessions.render(instrument, rate);
	});
	const actions: TracktionMidiInstrumentActions = {
		listNativePlugins: () => bridge.listNativePlugins(),
		async assign(trackId, installationId, isSelected) {
			const target = trackTarget(trackId);
			await bridge.selectInstallation(installationId);
			if (!isSelected()) return;
			target.assertCurrent();
			const { sessions, encode, decode } = await useRuntime();
			const session = await sessions.open(installationId, target.sampleRate);
			try {
				const { instrument } = target;
				if (typeof instrument !== 'string' && midiNativeInstallationId(instrument) === installationId && instrument.state) {
					await session.rpc.request('load-state', { bytes: decode(instrument.state) });
				}
				const captured = await session.rpc.request('save-state');
				if (!isSelected()) return;
				await target.publish(normalizeMidiNativeInstrument({ ...session.instance, kind: 'native', state: encode(captured.bytes) }));
			} finally { await session.close(); }
		},
		async openSettings(trackId, copy) {
			const target = trackTarget(trackId);
			const { openTracktionMidiInstrumentSettings } = await import('./ui/TracktionMidiInstrumentSettings.tsx');
			target.assertCurrent();
			closeSettings?.();
			closeSettings = openTracktionMidiInstrumentSettings(controller, { bridge, actions, trackId, openControls }, copy);
		},
	};
	return { actions, async dispose() {
		closing = true;
		closeSettings?.();
		unregister();
		if (runtime) await (await runtime).sessions.dispose();
	} };

	function openControls(trackId: string) {
		const target = trackTarget(trackId);
		const instrument = target.instrument;
		if (typeof instrument === 'string') throw new Error('Select a native MIDI instrument first.');
		const exactInstrument: MidiNativeInstrument = instrument;
		return {
			instrument,
			async parameters() {
				return await withSession(async rpc => {
					const parameters = [];
					for (const descriptor of await descriptors(rpc)) {
						const reply = await rpc.request('parameter-get', { index: descriptor.index });
						if (reply.index !== descriptor.index) throw new Error('The instrument returned a different parameter.');
						parameters.push({ ...descriptor, value: readNativePluginParameterValue(reply.value) });
					}
					return parameters;
				});
			},
			async update(changes: readonly TracktionEffectParameterChange[]) {
				await withSession(async (rpc, encode) => {
					const available = await descriptors(rpc);
					for (const { index, value } of changes) {
						const parameter = available[index];
						if (!parameter || parameter.index !== index || !Number.isFinite(value) || value < parameter.minimumValue || value > parameter.maximumValue) {
							throw new RangeError('The instrument parameter is outside its range.');
						}
						const reply = await rpc.request('parameter-set', { index, value });
						if (reply.index !== index) throw new Error('The instrument returned a different parameter.');
					}
					await target.publish({ ...instrument, state: encode((await rpc.request('save-state')).bytes) });
				});
			},
			readPreset() {
				target.assertCurrent();
				const { format, stablePluginId, binarySha256, state } = instrument;
				return { format, stablePluginId, binarySha256, state };
			},
			async applyPreset(preset: Readonly<Record<string, unknown>>) {
				const { format, stablePluginId, binarySha256 } = instrument;
				if (preset.format !== format || preset.stablePluginId !== stablePluginId || preset.binarySha256 !== binarySha256) {
					throw new Error('This preset belongs to a different plug-in or binary version.');
				}
				const next = normalizeMidiNativeInstrument({ ...instrument, state: preset.state });
				await withSession(async (rpc, encode, decode) => {
					await rpc.request('load-state', { bytes: decode(next.state) });
					await target.publish({ ...instrument, state: encode((await rpc.request('save-state')).bytes) });
				});
			},
			async openVendorWindow() {
				const { session, encode } = await openSavedSession();
				let leased = false;
				try {
					const { rpc } = session;
					const capabilities = await rpc.request('capabilities');
					if (capabilities.kind !== 'capabilities' || typeof capabilities.hasVendorUi !== 'boolean') {
						throw new Error('The native instrument returned invalid vendor interface capabilities.');
					}
					if (!capabilities.hasVendorUi) return null;
					const windowHandleId = await bridge.authorizeVendorWindow(session.instance.instanceId);
					if (!windowHandleId) return null;
					target.assertCurrent();
					const opened = await rpc.request('open-vendor-ui', { windowHandleId });
					if (opened.kind === 'vendor-ui' && opened.status === 'refused') return null;
					if (opened.kind !== 'vendor-ui' || opened.status !== 'opened') throw new Error('The native instrument returned an invalid window response.');
					leased = true;
					let closingWindow: Promise<void> | undefined;
					return { close: (save: boolean) => closingWindow ??= finish(save) };

					async function finish(save: boolean): Promise<void> {
						try {
							const result = await rpc.request('close-vendor-ui', { windowHandleId });
							if (!save) return;
							if (result.kind !== 'vendor-ui' || result.status !== 'closed') throw new Error('The native instrument could not close its window.');
							await target.publish({ ...exactInstrument, state: encode((await rpc.request('save-state')).bytes) });
						} finally { await session.close(); }
					}
				} finally { if (!leased) await session.close(); }
			},
		};

		async function withSession<T>(run: (rpc: InstrumentRpc, encode: Runtime['encode'], decode: Runtime['decode']) => Promise<T>): Promise<T> {
			const { session, encode, decode } = await openSavedSession();
			try { return await run(session.rpc, encode, decode); }
			finally { await session.close(); }
		}

		async function openSavedSession() {
			target.assertCurrent();
			const { sessions, encode, decode } = await useRuntime();
			const session = await sessions.open(midiNativeInstallationId(exactInstrument), target.sampleRate);
			try {
				target.assertCurrent();
				if (session.instance.format !== exactInstrument.format || session.instance.stablePluginId !== exactInstrument.stablePluginId
					|| session.instance.binarySha256 !== exactInstrument.binarySha256) throw new Error('The native instrument identity changed.');
				if (exactInstrument.state) await session.rpc.request('load-state', { bytes: decode(exactInstrument.state) });
				return { session, encode, decode };
			} catch (error) { await session.close(); throw error; }
		}
	}
	type Runtime = Awaited<ReturnType<typeof loadRuntime>>;
	type InstrumentRpc = Awaited<ReturnType<Runtime['sessions']['open']>>['rpc'];
	async function descriptors(rpc: InstrumentRpc) {
		const values = readNativePluginParameterDescriptors((await rpc.request('parameters')).parameters);
		if (!values) throw new Error('The instrument returned invalid parameter descriptions.');
		return values;
	}

	function trackTarget(trackId: string) {
		const project = controller.project;
		const currentInstrument = () => readMidiTrack(controller.project?.tracks.find(track => track.id === trackId))?.instrument;
		const instrument = currentInstrument();
		if (!project || !instrument || controller.getSnapshot().selectedTrackId !== trackId) throw new Error('Select a MIDI track first.');
		const token = controller.captureProjectGeneration(project.id);
		return { instrument, sampleRate: project.sampleRate, assertCurrent, async publish(next: MidiNativeInstrument) {
			assertCurrent();
			await controller.actions.midi.setInstrument(trackId, next);
		} };
		function assertCurrent(): void {
			controller.assertProjectGeneration(token);
			if (closing || controller.getSnapshot().selectedTrackId !== trackId
				|| controller.project?.sampleRate !== project?.sampleRate || !sameInstrument(currentInstrument(), instrument)) {
				throw new Error('The native MIDI instrument selection changed.');
			}
		}
	}
}

function sameInstrument(current: MidiInstrument | undefined, previous: MidiInstrument | undefined): boolean {
	if (current === previous) return true;
	return typeof current === 'object' && typeof previous === 'object' && current.format === previous.format
		&& current.binarySha256 === previous.binarySha256 && current.stablePluginId === previous.stablePluginId
		&& current.name === previous.name && current.state === previous.state;
}
