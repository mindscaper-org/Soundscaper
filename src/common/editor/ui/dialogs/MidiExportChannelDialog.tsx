/* SPDX-License-Identifier: AGPL-3.0-only */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dropdown } from '@soundscaper/design-system/Dropdown';
import { DialogFooter } from '@soundscaper/design-system/Footer';
import { resolveMidiCopy } from '../../../i18n/editor-midi-copy.ts';
import { readMidiClip, readMidiTrack } from '../../midi-model.ts';
import { midiScoreChannels } from '../../midi-track-channels.ts';
import type { MidiExportChannels } from '../../midi-export-channels.ts';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import EditorControlLabel from '../EditorControlLabel.tsx';
import { feedbackFailure, usePresentationFeedback } from '../presentation-feedback.ts';

interface Props {
	readonly project: Readonly<{
		tracks: readonly { id: string; name: string; clipIds?: readonly string[] }[];
		clips: readonly { id: string }[];
	}>;
	readonly copy: Readonly<Record<string, string>>;
	readonly exportFile: (format: 'midi', channels: MidiExportChannels) => Promise<unknown>;
	readonly onClose: () => void;
}

const CHANNELS = Array.from({ length: 16 }, (_, channel) => ({ value: String(channel), label: String(channel + 1) }));

function mappingRows(project: Props['project']) {
	const used = new Set<number>();
	const clips = new Map(project.clips.map(clip => [clip.id, clip]));
	return project.tracks.flatMap<{ id: string; name: string; channel: number | null }>(track => {
		const midi = readMidiTrack(track);
		if (!midi) return [];
		const channels = new Set(track.clipIds?.flatMap(id => {
			const data = readMidiClip(clips.get(id));
			return data ? midiScoreChannels(data.notes, data.interchange?.events) : [];
		}));
		const preferred = midi.channel ?? channels.values().next().value ?? 0;
		const channel = used.has(preferred) ? Number(CHANNELS.find(option => !used.has(Number(option.value)))?.value ?? preferred) : preferred;
		if (channels.size > 1) {
			for (const original of channels) used.add(original);
			return [{ id: track.id, name: track.name, channel: null }];
		}
		used.add(channel);
		return [{ id: track.id, name: track.name, channel }];
	});
}

export default function MidiExportChannelDialog({ project, copy: strings, exportFile, onClose }: Props) {
	const copy = resolveMidiCopy(strings);
	const rows = useMemo(() => mappingRows(project), [project]);
	const [channels, setChannels] = useState<MidiExportChannels>(() => new Map());
	const [error, setError] = usePresentationFeedback(strings);
	const [busy, setBusy] = useState(false);
	const submission = useRef<symbol | null>(null);
	useEffect(() => () => { submission.current = null; }, []);
	const start = () => {
		if (submission.current) return;
		const token = Symbol();
		submission.current = token;
		setError('');
		setBusy(true);
		const map = new Map(rows.flatMap(row => row.channel === null ? [] : [[row.id, channels.get(row.id) ?? row.channel] as const]));
		void (async () => {
			try {
				const result = await exportFile('midi', map);
				if (submission.current === token && !(result && typeof result === 'object' && 'cancelled' in result && result.cancelled)) onClose();
			} catch (cause) {
				if (submission.current === token) setError(feedbackFailure(cause));
			} finally {
				if (submission.current === token) { submission.current = null; setBusy(false); }
			}
		})();
	};
	return <AudioEditorDialogShell title={copy.exportMidiChannels} width={500} onClose={busy ? undefined : onClose}
		closeOnEscape={!busy} closeOnOutside={!busy} footer={<DialogFooter primaryText={copy.confirmExport}
			primaryDisabled={busy || !rows.length} onPrimaryClick={start}
			secondaryText={strings.cancel} secondaryDisabled={busy} onSecondaryClick={onClose} />}>
		{rows.map(row => <label key={row.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBlock: 8 }}>
			<EditorControlLabel>{row.name}</EditorControlLabel>
			{row.channel === null ? <span>{copy.keepOriginalChannels}</span> : <Dropdown
				ariaLabel={copy.exportChannel.replace('{track}', row.name)} width="84px" options={CHANNELS}
				value={String(channels.get(row.id) ?? row.channel)} disabled={busy}
				onChange={value => setChannels(previous => new Map(previous).set(row.id, Number(value)))} />}
		</label>)}
		{error && <p role="alert">{error}</p>}
	</AudioEditorDialogShell>;
}
