/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_host_api.h"

#include <dlfcn.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

enum { CAPTURE = 0, PLAYBACK = 1, CHANNELS = 2, PERIOD = 256 };

static long next_transfer;
static long (*alsa_read)(void *, void *, unsigned long);
static long (*alsa_write)(void *, const void *, unsigned long);

static long read_alsa(void *pcm, void *buffer, unsigned long frames)
{
	const long forced = next_transfer;
	next_transfer = 0;
	if (forced <= 0) return forced < 0 ? forced : alsa_read(pcm, buffer, frames);
	if (forced != 3 || frames < 3u) return -EINVAL;
	const float interleaved[] = { 0.125f, -0.5f, 0.75f, -0.25f, 0.5f, -0.125f };
	memcpy(buffer, interleaved, sizeof(interleaved));
	return forced;
}

static long write_alsa(void *pcm, const void *buffer, unsigned long frames)
{
	const long forced = next_transfer;
	next_transfer = 0;
	if (forced < 0) return forced;
	if (forced > 0 && (unsigned long)forced < frames) frames = (unsigned long)forced;
	return alsa_write(pcm, buffer, frames);
}

void *__real_dlsym(void *library, const char *symbol);

void *__wrap_dlsym(void *library, const char *symbol)
{
	void *address = __real_dlsym(library, symbol);
	if (address == NULL) return NULL;
	if (strcmp(symbol, "snd_pcm_readi") == 0) {
		long (*readi)(void *, void *, unsigned long) = read_alsa;
		_Static_assert(sizeof(address) == sizeof(readi), "dlsym must represent an ALSA function address");
		memcpy(&alsa_read, &address, sizeof(address));
		memcpy(&address, &readi, sizeof(address));
	} else if (strcmp(symbol, "snd_pcm_writei") == 0) {
		long (*writei)(void *, const void *, unsigned long) = write_alsa;
		_Static_assert(sizeof(address) == sizeof(writei), "dlsym must represent an ALSA function address");
		memcpy(&alsa_write, &address, sizeof(address));
		memcpy(&address, &writei, sizeof(address));
	}
	return address;
}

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

static soundscaper_pro_audio_transfer_result transfer_detail(soundscaper_pro_audio_session *session,
	uint32_t direction, float samples[CHANNELS + 1][PERIOD], uint32_t frames)
{
	if (direction == CAPTURE) {
		float *planes[] = { samples[0], samples[1] };
		return soundscaper_pro_audio_read_transfer(session, planes, CHANNELS, frames);
	}
	const float *planes[] = { samples[0], samples[1] };
	return soundscaper_pro_audio_write_transfer(session, planes, CHANNELS, frames);
}

static int matches(soundscaper_pro_audio_transfer_result result, soundscaper_pro_status status,
	uint32_t frames, uint64_t lost, uint64_t total)
{
	return result.status == status && result.frames_transferred == frames
		&& result.lost_frames == lost && result.total_lost_frames == total;
}

static int exercise_transfer_detail(soundscaper_pro_audio_session *session, uint32_t direction)
{
	float samples[CHANNELS + 1][PERIOD] = { { -9.0f, -9.0f, -9.0f, -9.0f }, { -9.0f, -9.0f, -9.0f, -9.0f } };
	next_transfer = 3;
	const soundscaper_pro_audio_transfer_result partial = transfer_detail(session, direction, samples, 4u);
	const float left[] = { 0.125f, 0.75f, 0.5f, -9.0f };
	const float right[] = { -0.5f, -0.25f, -0.125f, -9.0f };
	const int prefix = direction != CAPTURE
		|| (memcmp(samples[0], left, sizeof(left)) == 0 && memcmp(samples[1], right, sizeof(right)) == 0);
	next_transfer = -EPIPE;
	const soundscaper_pro_audio_transfer_result recovered = transfer_detail(session, direction, samples, 4u);
	const soundscaper_pro_audio_transfer_result full = transfer_detail(session, direction, samples, 4u);
	next_transfer = 3;
	const soundscaper_pro_status legacy = transfer(session, direction, samples, CHANNELS, 4u);
	next_transfer = -ENODEV;
	const soundscaper_pro_audio_transfer_result lost = transfer_detail(session, direction, samples, 4u);
	next_transfer = 3;
	const soundscaper_pro_audio_transfer_result retired = transfer_detail(session, direction, samples, 4u);
	const int inactive = next_transfer == 3;
	next_transfer = 0;
	if (matches(partial, SOUNDSCAPER_PRO_OK, 3u, 1u, 1u) && prefix
		&& matches(recovered, SOUNDSCAPER_PRO_OK, 0u, 4u, 5u) && matches(full, SOUNDSCAPER_PRO_OK, 4u, 0u, 5u)
		&& legacy == SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE && matches(lost, SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE, 0u, 0u, 6u)
		&& matches(retired, SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE, 0u, 0u, 6u) && inactive) return 1;
	fprintf(stderr, "ALSA %s transfer details short=%d/%u recovered=%d/%u full=%d/%u lost=%d/%u prefix=%d retired=%d\n",
		direction == CAPTURE ? "capture" : "playback", partial.status, partial.frames_transferred, recovered.status,
		recovered.frames_transferred, full.status, full.frames_transferred, lost.status, lost.frames_transferred, prefix, inactive);
	return 0;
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
	const int transfers = exercise_transfer_detail(session, direction);
	soundscaper_pro_audio_close(session);
	if (narrow == SOUNDSCAPER_PRO_FORMAT_REFUSED && wide == SOUNDSCAPER_PRO_FORMAT_REFUSED && untouched
		&& full == SOUNDSCAPER_PRO_OK && partial == SOUNDSCAPER_PRO_OK && empty == SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE) return transfers;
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
