/* SPDX-License-Identifier: AGPL-3.0-only */

import { demuxVideoTiming } from '../../../video-timing-demux.ts';
import { probeVideoTiming, type VideoTimingProbePort } from '../../../video-timing-probe.ts';

const BROWSER_VIDEO_CODECS = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);

/** Use exact container timestamps for one identified browser video stream before scanning decoded frames. */
export async function probeImportedVideoTiming(
	file: Blob,
	decoderProbes: readonly VideoTimingProbePort[],
	signal?: AbortSignal,
) {
	let containerTiming: ReturnType<typeof demuxVideoTiming> | undefined;
	const readContainer = () => (containerTiming ??= demuxVideoTiming(file, { signal }));
	const container: VideoTimingProbePort = { id: 'container', probe: readContainer };
	if (decoderProbes.length > 0) {
		const direct = await readContainer().catch(() => null);
		signal?.throwIfAborted();
		// The ISO timing parser can identify a QuickTime timecode track, but
		// the codec-backed probes still own its authored source timecode.
		if (direct?.hasDeclaredPictureTiming && !direct.hasTimecodeTrack) {
			const { videoCodec, codedWidth, codedHeight } = direct.characteristics;
			// The demuxer withholds these facts when more than one picture track is present.
			if (videoCodec && codedWidth && codedHeight && BROWSER_VIDEO_CODECS.has(videoCodec)) {
				const exact = await probeVideoTiming(file, { probes: [container], signal });
				if (exact.decision === 'timing-asset') return exact;
			}
		}
	}
	return probeVideoTiming(file, { probes: [...decoderProbes, container], signal });
}
