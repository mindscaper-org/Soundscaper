/* SPDX-License-Identifier: AGPL-3.0-only */

#include "audio_session.h"

#include <dlfcn.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

static unsigned int extra_prepares;
static unsigned int capture_calls;
static unsigned int playback_calls;
static int next_io_error;
static int mono_capture;
static uint32_t surround_capture;
enum { surround_frames = 128u, surround_request = surround_frames + 1u };
static long (*alsa_write)(void *, const void *, unsigned long);
static const void *last_playback_buffer;
static unsigned long next_playback_limit;
static const float *expected_playback_pcm;
static uint32_t expected_playback_channels;
static int playback_pcm_matches;

static float surround_sample(uint32_t channel, uint32_t frame)
{
	if (frame == 0u) return channel % 2u == 0u ? -0.0f : 0.0f;
	return ((float)(channel * 2u + frame) - 64.0f) / 256.0f;
}

static int prepare_again(void *pcm)
{
	(void)pcm;
	extra_prepares += 1u;
	return -ENODEV;
}

static long capture_prefix(void *pcm, void *buffer, unsigned long frames)
{
	(void)pcm;
	capture_calls += 1u;
	if (next_io_error != 0) {
		const int error = next_io_error;
		next_io_error = 0;
		return error;
	}
	if (surround_capture != 0u) {
		if (frames != surround_request) return -EINVAL;
		float *output = buffer;
		for (uint32_t frame = 0u; frame < surround_frames; ++frame) {
			for (uint32_t channel = 0u; channel < surround_capture; ++channel) {
				output[frame * surround_capture + channel] = surround_sample(channel, frame);
			}
		}
		return surround_frames;
	}
	if (frames != 4u) return -EINVAL;
	if (mono_capture) {
		const float samples[] = { -0.0f, 0.75f, -0.5f };
		memcpy(buffer, samples, sizeof(samples));
		return 3;
	}
	const float interleaved[] = { 0.125f, -0.5f, 0.75f, -0.25f, 0.5f, -0.125f };
	memcpy(buffer, interleaved, sizeof(interleaved));
	return 3;
}

static long observe_playback(void *pcm, const void *buffer, unsigned long frames)
{
	playback_calls += 1u;
	last_playback_buffer = buffer;
	if (next_io_error != 0) {
		const int error = next_io_error;
		next_io_error = 0;
		return error;
	}
	if (next_playback_limit != 0u) {
		if (frames > next_playback_limit) frames = next_playback_limit;
		next_playback_limit = 0u;
	}
	if (expected_playback_pcm != NULL) {
		playback_pcm_matches = memcmp(buffer, expected_playback_pcm,
			frames * expected_playback_channels * sizeof(float)) == 0;
	}
	return alsa_write(pcm, buffer, frames);
}

void *__real_dlsym(void *library, const char *symbol);

void *__wrap_dlsym(void *library, const char *symbol)
{
	if (strcmp(symbol, "snd_pcm_writei") == 0) {
		void *address = __real_dlsym(library, symbol);
		if (address == NULL) return NULL;
		_Static_assert(sizeof(address) == sizeof(alsa_write), "dlsym must represent an ALSA function address");
		memcpy(&alsa_write, &address, sizeof(address));
		long (*writei)(void *, const void *, unsigned long) = observe_playback;
		memcpy(&address, &writei, sizeof(address));
		return address;
	}
	if (strcmp(symbol, "snd_pcm_readi") == 0) {
		long (*readi)(void *, void *, unsigned long) = capture_prefix;
		void *address = NULL;
		_Static_assert(sizeof(address) == sizeof(readi), "dlsym must represent an ALSA function address");
		memcpy(&address, &readi, sizeof(address));
		return address;
	}
	if (strcmp(symbol, "snd_pcm_prepare") != 0) return __real_dlsym(library, symbol);
	int (*prepare)(void *) = prepare_again;
	void *address = NULL;
	_Static_assert(sizeof(address) == sizeof(prepare), "dlsym must represent an ALSA function address");
	memcpy(&address, &prepare, sizeof(address));
	return address;
}

static int test_playback_prepare(void)
{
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

static int test_capture_plane_admission(void)
{
	soundscaper_audio_session *session = NULL;
	soundscaper_audio_granted granted;
	const soundscaper_audio_open_status opened = soundscaper_audio_session_open(SOUNDSCAPER_BACKEND_ALSA,
		"null", SOUNDSCAPER_DEVICE_INPUT, 0u, 48000u, 256u, 2u, &session, &granted);
	if (opened != SOUNDSCAPER_AUDIO_OPEN_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null capture: %s\n", granted.detail);
		return 1;
	}
	const float untouched[] = { -9.0f, -9.0f, -9.0f, -9.0f };
	float left[4] = { -9.0f, -9.0f, -9.0f, -9.0f };
	float right[4] = { -9.0f, -9.0f, -9.0f, -9.0f };
	float *channels[] = { left, NULL };
	uint64_t lost = 1u;
	const soundscaper_audio_io_status invalid = soundscaper_audio_session_read(session, channels, 4u, &lost);
	const int refused_without_consuming = invalid == SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK && capture_calls == 0u
		&& memcmp(left, untouched, sizeof(left)) == 0 && lost == 0u
		&& soundscaper_audio_session_frames(session) == 0u;
	channels[1] = right;
	const soundscaper_audio_io_status valid = soundscaper_audio_session_read(session, channels, 4u, &lost);
	const float expected_left[] = { 0.125f, 0.75f, 0.5f, -9.0f };
	const float expected_right[] = { -0.5f, -0.25f, -0.125f, -9.0f };
	const int exact_prefix = valid == SOUNDSCAPER_AUDIO_IO_RECOVERED && capture_calls == 1u && lost == 1u
		&& soundscaper_audio_session_frames(session) == 3u && soundscaper_audio_session_lost_frames(session) == 1u
		&& memcmp(left, expected_left, sizeof(left)) == 0 && memcmp(right, expected_right, sizeof(right)) == 0;
	float shared[] = { -9.0f, -9.0f, -9.0f, -9.0f, -9.0f };
	float *overlapping[] = { shared, shared + 1u };
	const float expected_shared[] = { 0.125f, -0.5f, -0.25f, -0.125f, -9.0f };
	const soundscaper_audio_io_status overlap = soundscaper_audio_session_read(session, overlapping, 4u, &lost);
	const int exact_overlap = overlap == SOUNDSCAPER_AUDIO_IO_RECOVERED && capture_calls == 2u && lost == 1u
		&& soundscaper_audio_session_frames(session) == 6u && soundscaper_audio_session_lost_frames(session) == 2u
		&& memcmp(shared, expected_shared, sizeof(shared)) == 0;
	soundscaper_audio_session_close(session);
	if (refused_without_consuming && exact_prefix && exact_overlap) return 0;
	fprintf(stderr, "ALSA capture changed request admission or the captured PCM prefix: %u device calls\n",
		capture_calls);
	return 1;
}

static int test_mono_capture(void)
{
	soundscaper_audio_session *session = NULL;
	soundscaper_audio_granted granted;
	const soundscaper_audio_open_status opened = soundscaper_audio_session_open(SOUNDSCAPER_BACKEND_ALSA,
		"null", SOUNDSCAPER_DEVICE_INPUT, 0u, 48000u, 256u, 1u, &session, &granted);
	if (opened != SOUNDSCAPER_AUDIO_OPEN_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null mono capture: %s\n", granted.detail);
		return 1;
	}
	float output[] = { -9.0f, -9.0f, -9.0f, -9.0f };
	float *channels[] = { output };
	const float expected[] = { -0.0f, 0.75f, -0.5f, -9.0f };
	const unsigned int calls = capture_calls;
	uint64_t lost = 0u;
	mono_capture = 1;
	const soundscaper_audio_io_status short_read = soundscaper_audio_session_read(session, channels, 4u, &lost);
	const int prefix = short_read == SOUNDSCAPER_AUDIO_IO_RECOVERED && lost == 1u
		&& memcmp(output, expected, sizeof(output)) == 0;
	next_io_error = -EPIPE;
	const soundscaper_audio_io_status interrupted = soundscaper_audio_session_read(session, channels, 4u, &lost);
	const int recovered = interrupted == SOUNDSCAPER_AUDIO_IO_RECOVERED && lost == 4u
		&& memcmp(output, expected, sizeof(output)) == 0 && capture_calls == calls + 2u
		&& soundscaper_audio_session_frames(session) == 3u && soundscaper_audio_session_lost_frames(session) == 5u;
	mono_capture = 0;
	soundscaper_audio_session_close(session);
	if (prefix && recovered) return 0;
	fprintf(stderr, "ALSA mono capture changed PCM or transfer accounting\n");
	return 1;
}

static int test_surround_capture(uint32_t count)
{
	soundscaper_audio_session *session = NULL;
	soundscaper_audio_granted granted;
	const soundscaper_audio_open_status opened = soundscaper_audio_session_open(SOUNDSCAPER_BACKEND_ALSA,
		"null", SOUNDSCAPER_DEVICE_INPUT, 0u, 48000u, 256u, count, &session, &granted);
	if (opened != SOUNDSCAPER_AUDIO_OPEN_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null surround capture: %s\n", granted.detail);
		return 1;
	}
	float output[8][surround_request];
	float expected[8][surround_request];
	float *planes[8] = { NULL };
	for (uint32_t channel = 0u; channel < count; ++channel) {
		planes[channel] = output[channel];
		for (uint32_t frame = 0u; frame < surround_request; ++frame) {
			output[channel][frame] = -9.0f;
			expected[channel][frame] = frame < surround_frames ? surround_sample(channel, frame) : -9.0f;
		}
	}
	surround_capture = count;
	const unsigned int calls = capture_calls;
	planes[count - 1u] = NULL;
	uint64_t lost = 11u;
	const int denied = soundscaper_audio_session_read(session, planes, surround_request, &lost)
		== SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK && capture_calls == calls && lost == 0u;
	planes[count - 1u] = output[count - 1u];
	const int prefix = soundscaper_audio_session_read(session, planes, surround_request, &lost)
		== SOUNDSCAPER_AUDIO_IO_RECOVERED && lost == 1u
		&& memcmp(output, expected, count * sizeof(output[0])) == 0;

	float shared[surround_request + 7u], expected_shared[surround_request + 7u];
	for (size_t index = 0u; index < sizeof(shared) / sizeof(shared[0]); ++index) {
		shared[index] = expected_shared[index] = -9.0f;
	}
	for (uint32_t channel = 0u; channel < count; ++channel) {
		planes[channel] = shared + channel;
		for (uint32_t frame = 0u; frame < surround_frames; ++frame) {
			expected_shared[channel + frame] = surround_sample(channel, frame);
		}
	}
	const int overlap = soundscaper_audio_session_read(session, planes, surround_request, &lost)
		== SOUNDSCAPER_AUDIO_IO_RECOVERED && lost == 1u
		&& memcmp(shared, expected_shared, sizeof(shared)) == 0;
	const int counts = capture_calls == calls + 2u && soundscaper_audio_session_frames(session) == 2u * surround_frames
		&& soundscaper_audio_session_lost_frames(session) == 2u;
	surround_capture = 0u;
	soundscaper_audio_session_close(session);
	if (denied && prefix && overlap && counts) return 0;
	fprintf(stderr, "ALSA %u-channel capture changed the PCM prefix, overlap order, or transfer counts\n", count);
	return 1;
}

static int test_mono_playback(void)
{
	soundscaper_audio_session *session = NULL;
	soundscaper_audio_granted granted;
	const soundscaper_audio_open_status opened = soundscaper_audio_session_open(SOUNDSCAPER_BACKEND_ALSA,
		"null", SOUNDSCAPER_DEVICE_OUTPUT, 0u, 48000u, 256u, 1u, &session, &granted);
	if (opened != SOUNDSCAPER_AUDIO_OPEN_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null mono playback: %s\n", granted.detail);
		return 1;
	}
	const float mono[] = { 0.125f, -0.5f, 0.75f, -0.25f };
	const float *channels[] = { NULL };
	const unsigned int calls = playback_calls;
	uint64_t lost = 1u;
	const soundscaper_audio_io_status invalid = soundscaper_audio_session_write(session, channels, 4u, &lost);
	const int untouched = invalid == SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK && playback_calls == calls && lost == 0u;
	channels[0] = mono;
	const soundscaper_audio_io_status full = soundscaper_audio_session_write(session, channels, 4u, &lost);
	const int direct = full == SOUNDSCAPER_AUDIO_IO_OK && last_playback_buffer == mono && lost == 0u;
	next_playback_limit = 3u;
	const soundscaper_audio_io_status partial = soundscaper_audio_session_write(session, channels, 4u, &lost);
	const int direct_partial = partial == SOUNDSCAPER_AUDIO_IO_RECOVERED && last_playback_buffer == mono && lost == 1u
		&& playback_calls == calls + 2u && soundscaper_audio_session_frames(session) == 7u
		&& soundscaper_audio_session_lost_frames(session) == 1u;
	soundscaper_audio_session_close(session);
	if (untouched && direct && direct_partial) return 0;
	fprintf(stderr, "ALSA mono playback did not use the supplied PCM for both transfers\n");
	return 1;
}

static int test_interleaved_playback(uint32_t channel_count)
{
	soundscaper_audio_session *session = NULL;
	soundscaper_audio_granted granted;
	const soundscaper_audio_open_status opened = soundscaper_audio_session_open(SOUNDSCAPER_BACKEND_ALSA,
		"null", SOUNDSCAPER_DEVICE_OUTPUT, 0u, 48000u, 256u, channel_count, &session, &granted);
	if (opened != SOUNDSCAPER_AUDIO_OPEN_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null playback with %u channels: %s\n", channel_count, granted.detail);
		return 1;
	}
	const int exact_geometry = granted.sample_rate == 48000u && granted.period_frames == 256u
		&& granted.channel_count == channel_count;
	const float pcm[][4] = {
		{ -0.0f, 0.125f, -0.25f, 0.5f },
		{ 0.0f, -0.5f, 0.75f, -0.125f },
		{ 0.25f, -0.75f, 0.5f, -0.25f },
		{ -0.75f, 0.25f, -0.5f, 0.125f },
		{ 0.375f, -0.125f, -0.0f, 0.625f },
		{ -0.125f, 0.5f, -0.375f, -0.0f },
		{ 0.625f, 0.375f, -0.25f, 0.5f },
		{ -0.375f, -0.625f, 0.125f, 0.25f },
	};
	const float *channels[sizeof(pcm) / sizeof(pcm[0])];
	for (uint32_t channel = 0u; channel < channel_count; ++channel) channels[channel] = pcm[channel];
	const unsigned int calls = playback_calls;
	channels[channel_count - 1u] = NULL;
	uint64_t lost = 1u;
	const soundscaper_audio_io_status invalid = soundscaper_audio_session_write(session, channels, 3u, &lost);
	const int untouched = invalid == SOUNDSCAPER_AUDIO_IO_INVALID_BLOCK && playback_calls == calls && lost == 0u;
	channels[channel_count - 1u] = pcm[channel_count - 1u];

	float expected[sizeof(pcm) / sizeof(pcm[0][0])];
	for (uint32_t channel = 0u; channel < channel_count; ++channel) {
		for (uint32_t frame = 0u; frame < 4u; ++frame) {
			expected[frame * channel_count + channel] = pcm[channel][frame];
		}
	}
	expected_playback_pcm = expected;
	expected_playback_channels = channel_count;
	playback_pcm_matches = 0;
	const soundscaper_audio_io_status full = soundscaper_audio_session_write(session, channels, 3u, &lost);
	const int full_pcm = full == SOUNDSCAPER_AUDIO_IO_OK && playback_pcm_matches && lost == 0u;
	playback_pcm_matches = 0;
	next_playback_limit = 2u;
	const soundscaper_audio_io_status partial = soundscaper_audio_session_write(session, channels, 4u, &lost);
	const int partial_pcm = partial == SOUNDSCAPER_AUDIO_IO_RECOVERED && playback_pcm_matches && lost == 2u
		&& playback_calls == calls + 2u && soundscaper_audio_session_frames(session) == 5u
		&& soundscaper_audio_session_lost_frames(session) == 2u;
	expected_playback_pcm = NULL;
	soundscaper_audio_session_close(session);
	if (exact_geometry && untouched && full_pcm && partial_pcm) return 0;
	fprintf(stderr, "ALSA %u-channel playback changed PCM or transfer accounting\n", channel_count);
	return 1;
}

static soundscaper_audio_io_status transfer(
	soundscaper_audio_session *session, soundscaper_device_direction direction,
	float *left, float *right, uint64_t *lost)
{
	if (direction == SOUNDSCAPER_DEVICE_OUTPUT) {
		const float *channels[] = { left, right };
		return soundscaper_audio_session_write(session, channels, 4u, lost);
	}
	float *channels[] = { left, right };
	return soundscaper_audio_session_read(session, channels, 4u, lost);
}

static int test_terminal_device_loss(soundscaper_device_direction direction)
{
	soundscaper_audio_session *session = NULL;
	soundscaper_audio_granted granted;
	const soundscaper_audio_open_status opened = soundscaper_audio_session_open(SOUNDSCAPER_BACKEND_ALSA,
		"null", direction, 0u, 48000u, 256u, 2u, &session, &granted);
	if (opened != SOUNDSCAPER_AUDIO_OPEN_OK || session == NULL) {
		fprintf(stderr, "Could not open ALSA null for device loss: %s\n", granted.detail);
		return 1;
	}
	float left[4] = { -9.0f, -9.0f, -9.0f, -9.0f };
	float right[4] = { -9.0f, -9.0f, -9.0f, -9.0f };
	const float untouched[] = { -9.0f, -9.0f, -9.0f, -9.0f };
	const unsigned int calls = capture_calls + playback_calls;
	uint64_t lost = 0u;
	next_io_error = -EPIPE;
	const soundscaper_audio_io_status transient = transfer(session, direction, left, right, &lost);
	const int recovered = transient == SOUNDSCAPER_AUDIO_IO_RECOVERED && lost == 4u;
	next_io_error = -ENODEV;
	const soundscaper_audio_io_status disconnected = transfer(session, direction, left, right, &lost);
	const soundscaper_audio_io_status retired = transfer(session, direction, left, right, &lost);
	const int still_retired = retired == SOUNDSCAPER_AUDIO_IO_DEVICE_LOST && lost == 0u
		&& capture_calls + playback_calls == calls + 2u && soundscaper_audio_session_frames(session) == 0u
		&& soundscaper_audio_session_lost_frames(session) == 4u
		&& memcmp(left, untouched, sizeof(left)) == 0 && memcmp(right, untouched, sizeof(right)) == 0;
	soundscaper_audio_session_close(session);
	if (recovered && disconnected == SOUNDSCAPER_AUDIO_IO_DEVICE_LOST && still_retired) return 0;
	fprintf(stderr, "ALSA direction %d device loss statuses %d, %d, %d across %u device calls\n",
		direction, transient, disconnected, retired, capture_calls + playback_calls - calls);
	return 1;
}

int main(void)
{
	void *library = dlopen("libasound.so.2", RTLD_LAZY | RTLD_LOCAL);
	if (library == NULL) library = dlopen("libasound.so", RTLD_LAZY | RTLD_LOCAL);
	if (library == NULL) return 77;
	dlclose(library);
	const int playback = test_playback_prepare();
	const int capture = test_capture_plane_admission();
	const int mono_input = test_mono_capture();
	const int surround_input = test_surround_capture(6u) || test_surround_capture(8u);
	const int mono_output = test_mono_playback();
	const int stereo = test_interleaved_playback(2u);
	const int multichannel = test_interleaved_playback(3u) || test_interleaved_playback(4u)
		|| test_interleaved_playback(7u);
	const int surround = test_interleaved_playback(6u) || test_interleaved_playback(8u);
	const int playback_loss = test_terminal_device_loss(SOUNDSCAPER_DEVICE_OUTPUT);
	const int capture_loss = test_terminal_device_loss(SOUNDSCAPER_DEVICE_INPUT);
	return playback || capture || mono_input || surround_input || mono_output || stereo || multichannel || surround
		|| playback_loss || capture_loss;
}
