/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_host_api.h"

#include <cstdio>

struct soundscaper_pro_audio_session {
	uint32_t channels;
	uint32_t frames;
};

extern "C" {

soundscaper_pro_status soundscaper_pro_audio_enumerate(const char *, char *, size_t, size_t *)
{
	return SOUNDSCAPER_PRO_BACKEND_ABSENT;
}

soundscaper_pro_audio_result soundscaper_pro_audio_open(
	const soundscaper_pro_audio_request *request, soundscaper_pro_audio_session **session)
{
	*session = new soundscaper_pro_audio_session{ request->channel_count, request->period_frames };
	soundscaper_pro_audio_result result{};
	result.status = SOUNDSCAPER_PRO_OK;
	std::snprintf(result.backend, sizeof(result.backend), "%s", request->backend);
	result.sample_rate = request->sample_rate;
	result.period_frames = request->period_frames;
	result.channel_count = request->channel_count;
	result.exclusive = request->exclusive;
	return result;
}

soundscaper_pro_status soundscaper_pro_audio_read(soundscaper_pro_audio_session *session,
	float **planes, uint32_t channels, uint32_t frames)
{
	if (channels != session->channels || frames != session->frames) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	for (uint32_t channel = 0u; channel < channels; ++channel) {
		for (uint32_t frame = 0u; frame < frames; ++frame) planes[channel][frame] = static_cast<float>(channel + frame) / 32.0f;
	}
	return SOUNDSCAPER_PRO_OK;
}

soundscaper_pro_status soundscaper_pro_audio_write(soundscaper_pro_audio_session *session,
	const float *const *planes, uint32_t channels, uint32_t frames)
{
	if (channels != session->channels || frames != session->frames) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	for (uint32_t channel = 0u; channel < channels; ++channel) {
		for (uint32_t frame = 0u; frame < frames; ++frame) {
			if (planes[channel][frame] != static_cast<float>(channel + frame) / 32.0f) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		}
	}
	return SOUNDSCAPER_PRO_OK;
}

void soundscaper_pro_audio_close(soundscaper_pro_audio_session *session) { delete session; }

} // extern "C"
