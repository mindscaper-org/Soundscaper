/* SPDX-License-Identifier: AGPL-3.0-only */

#include "audio_session.h"

#include <dlfcn.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

static unsigned int extra_prepares;

static int prepare_again(void *pcm)
{
	(void)pcm;
	extra_prepares += 1u;
	return -ENODEV;
}

void *__real_dlsym(void *library, const char *symbol);

void *__wrap_dlsym(void *library, const char *symbol)
{
	if (strcmp(symbol, "snd_pcm_prepare") != 0) return __real_dlsym(library, symbol);
	int (*prepare)(void *) = prepare_again;
	void *address = NULL;
	_Static_assert(sizeof(address) == sizeof(prepare), "dlsym must represent an ALSA function address");
	memcpy(&address, &prepare, sizeof(address));
	return address;
}

int main(void)
{
	void *library = dlopen("libasound.so.2", RTLD_LAZY | RTLD_LOCAL);
	if (library == NULL) library = dlopen("libasound.so", RTLD_LAZY | RTLD_LOCAL);
	if (library == NULL) return 77;
	dlclose(library);

	soundscaper_audio_session *session = NULL;
	soundscaper_audio_granted granted;
	const soundscaper_audio_open_status opened = soundscaper_audio_session_open(SOUNDSCAPER_BACKEND_ALSA,
		"null", SOUNDSCAPER_DEVICE_OUTPUT, 0u, 48000u, 256u, 2u, &session, &granted);
	if (opened != SOUNDSCAPER_AUDIO_OPEN_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null playback: %s\n", granted.detail);
		return 1;
	}
	const float samples[256] = { 0.125f, -0.5f };
	const float *channels[] = { samples, samples };
	const soundscaper_audio_io_status transfer = soundscaper_audio_session_write(session, channels, 256u, NULL);
	const uint64_t frames = soundscaper_audio_session_frames(session);
	soundscaper_audio_session_close(session);
	if (extra_prepares == 0u && transfer == SOUNDSCAPER_AUDIO_IO_OK && frames == 256u) return 0;
	fprintf(stderr, "ALSA null playback used %u explicit prepares, transfer status %d, and %llu transferred frames\n",
		extra_prepares, transfer, (unsigned long long)frames);
	return 1;
}
