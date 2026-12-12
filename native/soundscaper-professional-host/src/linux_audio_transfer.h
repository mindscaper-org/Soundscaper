/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_PRO_LINUX_AUDIO_TRANSFER_H
#define SOUNDSCAPER_PRO_LINUX_AUDIO_TRANSFER_H

#include "professional_host_api.h"

extern "C" {
#include "../../soundscaper-helper-addon/src/audio_device.h"
}

namespace soundscaper {

inline soundscaper_pro_status linuxAudioOpenStatus(soundscaper_audio_open_status status)
{
	switch (status) {
	case SOUNDSCAPER_AUDIO_OPEN_OK: return SOUNDSCAPER_PRO_OK;
	case SOUNDSCAPER_AUDIO_OPEN_BACKEND_UNAVAILABLE: return SOUNDSCAPER_PRO_BACKEND_ABSENT;
	case SOUNDSCAPER_AUDIO_OPEN_DEVICE_UNAVAILABLE: return SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE;
	case SOUNDSCAPER_AUDIO_OPEN_FORMAT_REFUSED: return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	case SOUNDSCAPER_AUDIO_OPEN_MODE_REFUSED: return SOUNDSCAPER_PRO_MODE_REFUSED;
	default: return SOUNDSCAPER_PRO_UNSUPPORTED;
	}
}

template <typename Planes, typename Transfer>
soundscaper_pro_audio_transfer_result transferLinuxAudio(soundscaper_audio_stream *stream,
	Planes planes, uint32_t channels, uint32_t frames, uint64_t &totalLost, Transfer transfer)
{
	if (channels != soundscaper_audio_stream_channel_count(stream)) {
		return { SOUNDSCAPER_PRO_FORMAT_REFUSED, 0u, 0u, totalLost };
	}
	uint64_t lost = 0u;
	const auto status = transfer(stream, planes, frames, &lost);
	if (status == SOUNDSCAPER_AUDIO_IO_RECOVERED) {
		totalLost += lost;
		return { SOUNDSCAPER_PRO_OK, frames - static_cast<uint32_t>(lost), lost, totalLost };
	}
	if (status == SOUNDSCAPER_AUDIO_IO_OK) return { SOUNDSCAPER_PRO_OK, frames, 0u, totalLost };
	return { SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE, 0u, 0u, totalLost };
}

} // namespace soundscaper

#endif
