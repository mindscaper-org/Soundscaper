/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_host_api.h"

#include <dlfcn.h>
#include <stdio.h>
#include <string.h>

enum { CAPTURE = 0, PLAYBACK = 1, CHANNELS = 2, PERIOD = 256 };

static soundscaper_pro_status transfer(soundscaper_pro_audio_session *session, uint32_t direction,
	float samples[CHANNELS + 1][PERIOD], uint32_t channels, uint32_t frames)
{
	if (direction == CAPTURE) {
		float *planes[] = { samples[0], samples[1], samples[2] };
		return soundscaper_pro_audio_read(session, planes, channels, frames);
	}
	const float *planes[] = { samples[0], samples[1], samples[2] };
	return soundscaper_pro_audio_write(session, planes, channels, frames);
}

static int exercise(uint32_t direction)
{
	const char *name = direction == CAPTURE ? "capture" : "playback";
	const soundscaper_pro_audio_request request = { "alsa", "null", direction, 0u, 48000u, PERIOD, CHANNELS };
	soundscaper_pro_audio_session *session = NULL;
	const soundscaper_pro_audio_result opened = soundscaper_pro_audio_open(&request, &session);
	if (opened.status != SOUNDSCAPER_PRO_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null %s. %s\n", name, opened.detail);
		return 0;
	}

	const float original[CHANNELS + 1][PERIOD] = { { 0.125f }, { -0.5f }, { 0.75f } };
	float samples[CHANNELS + 1][PERIOD];
	memcpy(samples, original, sizeof(samples));
	// Provide valid buffers for every claimed channel to isolate the count checks.
	const soundscaper_pro_status narrow = transfer(session, direction, samples, CHANNELS - 1u, PERIOD);
	const soundscaper_pro_status wide = transfer(session, direction, samples, CHANNELS + 1u, PERIOD);
	const int untouched = memcmp(samples, original, sizeof(samples)) == 0;
	const soundscaper_pro_status full = transfer(session, direction, samples, CHANNELS, PERIOD);
	const soundscaper_pro_status partial = transfer(session, direction, samples, CHANNELS, PERIOD / 2u);
	const soundscaper_pro_status empty = transfer(session, direction, samples, CHANNELS, 0u);
	soundscaper_pro_audio_close(session);
	if (narrow == SOUNDSCAPER_PRO_FORMAT_REFUSED && wide == SOUNDSCAPER_PRO_FORMAT_REFUSED && untouched
		&& full == SOUNDSCAPER_PRO_OK && partial == SOUNDSCAPER_PRO_OK && empty == SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE) return 1;
	fprintf(stderr, "ALSA null %s checks narrow=%d wide=%d untouched=%d full=%d partial=%d empty=%d\n",
		name, narrow, wide, untouched, full, partial, empty);
	return 0;
}

int main(void)
{
	void *library = dlopen("libasound.so.2", RTLD_LAZY | RTLD_LOCAL);
	if (library == NULL) library = dlopen("libasound.so", RTLD_LAZY | RTLD_LOCAL);
	if (library == NULL) return 77;
	dlclose(library);
	const int capture = exercise(CAPTURE);
	const int playback = exercise(PLAYBACK);
	return capture && playback ? 0 : 1;
}
