/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_host_api.h"

#include <cstdio>
#include <cstring>

struct soundscaper_pro_audio_session {
	uint32_t channels;
	uint32_t frames;
	bool shortTransfer;
	bool deviceLost;
};

extern "C" {

soundscaper_pro_status soundscaper_pro_audio_enumerate(const char *, char *, size_t, size_t *)
{
	return SOUNDSCAPER_PRO_BACKEND_ABSENT;
}

soundscaper_pro_audio_result soundscaper_pro_audio_open(
	const soundscaper_pro_audio_request *request, soundscaper_pro_audio_session **session)
{
	*session = new soundscaper_pro_audio_session{ request->channel_count, request->period_frames,
		std::strcmp(request->device_handle, "short-transfer") == 0, false };
	soundscaper_pro_audio_result result{};
	result.status = SOUNDSCAPER_PRO_OK;
	std::snprintf(result.backend, sizeof(result.backend), "%s", request->backend);
	result.sample_rate = request->sample_rate;
	result.period_frames = request->period_frames;
	result.channel_count = request->channel_count;
	result.exclusive = request->exclusive;
	return result;
}

soundscaper_pro_audio_transfer_result soundscaper_pro_audio_read_transfer(soundscaper_pro_audio_session *session,
	float **planes, uint32_t channels, uint32_t frames)
{
	if (channels != session->channels || frames != session->frames) return { SOUNDSCAPER_PRO_FORMAT_REFUSED, 0u, 0u, 0u };
	if (session->deviceLost) return { SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE, 0u, 0u, 1u };
	const uint32_t lost = session->shortTransfer ? 1u : 0u;
	const uint32_t captured = frames - lost;
	for (uint32_t channel = 0u; channel < channels; ++channel) {
		for (uint32_t frame = 0u; frame < captured; ++frame) planes[channel][frame] = static_cast<float>(channel + frame) / 32.0f;
	}
	session->deviceLost = session->shortTransfer;
	return { SOUNDSCAPER_PRO_OK, captured, lost, lost };
}

soundscaper_pro_audio_transfer_result soundscaper_pro_audio_write_transfer(soundscaper_pro_audio_session *session,
	const float *const *planes, uint32_t channels, uint32_t frames)
{
	if (channels != session->channels || frames != session->frames) return { SOUNDSCAPER_PRO_FORMAT_REFUSED, 0u, 0u, 0u };
	if (session->deviceLost) return { SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE, 0u, 0u, 1u };
	const uint32_t lost = session->shortTransfer ? 1u : 0u;
	const uint32_t transferred = frames - lost;
	for (uint32_t channel = 0u; channel < channels; ++channel) {
		for (uint32_t frame = 0u; frame < transferred; ++frame) {
			if (planes[channel][frame] != static_cast<float>(channel + frame) / 32.0f) return { SOUNDSCAPER_PRO_FORMAT_REFUSED, 0u, 0u, 0u };
		}
	}
	session->deviceLost = session->shortTransfer;
	return { SOUNDSCAPER_PRO_OK, transferred, lost, lost };
}

void soundscaper_pro_audio_close(soundscaper_pro_audio_session *session) { delete session; }

} // extern "C"
