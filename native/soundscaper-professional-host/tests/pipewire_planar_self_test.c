/* SPDX-License-Identifier: AGPL-3.0-only */

#include "audio_ring.h"

#include <stdio.h>
#include <string.h>

#define REQUIRE(condition) do { if (!(condition)) { fprintf(stderr, "PipeWire planar check failed at %d\n", __LINE__); return 1; } } while (0)

static int checkInterleavedPlayback(void)
{
	soundscaper_sample_ring ring;
	REQUIRE(soundscaper_ring_init(&ring, 1u, 3u));
	/* Two samples before the physical and uint32 wraps put both inside a frame. */
	const uint32_t start = UINT32_MAX - 1u;
	atomic_store(&ring.read, start);
	atomic_store(&ring.write, start);
	const float source[] = { -0.0f, 0.125f, -0.5f, 0.25f, -0.0f, 0.75f };
	float destination[] = { -1.0f, -1.0f, -1.0f, -1.0f, -1.0f, -1.0f, -1.0f };
	REQUIRE(soundscaper_ring_push_interleaved(&ring, source, 2u, 3u * sizeof(float)) == 2u);
	REQUIRE(soundscaper_ring_pop(&ring, destination, 2u) == 0u);
	REQUIRE(atomic_load(&ring.read) == start && destination[0] == -1.0f);
	REQUIRE(soundscaper_ring_pop(&ring, destination, 7u) == 6u);
	REQUIRE(memcmp(source, destination, sizeof(source)) == 0 && destination[6] == -1.0f);
	REQUIRE(atomic_load(&ring.read) == 4u && soundscaper_ring_available(&ring) == 0u);
	soundscaper_ring_release(&ring);
	return 0;
}

static int checkMonoPlanarTransfers(void)
{
	soundscaper_sample_ring ring;
	REQUIRE(soundscaper_ring_init(&ring, 1u, 1u));
	const uint32_t start = UINT32_MAX - 1u;
	atomic_store(&ring.read, start);
	atomic_store(&ring.write, start);
	float source[33], output[33];
	const float *sourcePlanes[] = {source};
	float *destination[] = {output};
	for (uint32_t frame = 0u; frame < 33u; ++frame) {
		source[frame] = (float)frame * 0.125f;
		output[frame] = -1.0f;
	}
	source[1] = -0.0f;
	REQUIRE(soundscaper_ring_push_planar(&ring, sourcePlanes, 33u) == 32u);
	REQUIRE(soundscaper_ring_push_planar(&ring, sourcePlanes, 1u) == 0u);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, 33u) == 0u);
	REQUIRE(atomic_load(&ring.read) == start && output[0] == -1.0f);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, 32u) == 32u);
	REQUIRE(memcmp(source, output, 32u * sizeof(float)) == 0 && output[32] == -1.0f);
	REQUIRE(atomic_load(&ring.read) == 30u && soundscaper_ring_available(&ring) == 0u);
	soundscaper_ring_release(&ring);
	return 0;
}

static int checkStereoPlanarTransfers(uint32_t start)
{
	enum { capacityFrames = 32, requestedFrames = capacityFrames + 1 };
	soundscaper_sample_ring ring;
	REQUIRE(soundscaper_ring_init(&ring, 1u, 2u));
	atomic_store(&ring.read, start);
	atomic_store(&ring.write, start);
	float input[requestedFrames + 1], playback[2u * requestedFrames];
	float capture[2u * capacityFrames], output[requestedFrames + 1];
	for (uint32_t frame = 0u; frame < requestedFrames + 1u; ++frame) {
		input[frame] = (float)frame * 0.125f;
		output[frame] = -9.0f;
	}
	input[0] = -0.0f;
	const float *sourcePlanes[] = {input, input + 1u};
	float *destination[] = {output, output + 1u};
	REQUIRE(soundscaper_ring_push_planar(&ring, NULL, 0u) == 0u);
	REQUIRE(soundscaper_ring_pop_planar(&ring, NULL, 0u) == 0u);
	REQUIRE(atomic_load(&ring.write) == start && atomic_load(&ring.read) == start);
	REQUIRE(soundscaper_ring_push_planar(&ring, sourcePlanes, requestedFrames) == capacityFrames);
	REQUIRE(soundscaper_ring_push_planar(&ring, NULL, 1u) == 0u);
	REQUIRE(atomic_load(&ring.write) == start + 2u * capacityFrames);
	playback[2u * capacityFrames] = -9.0f;
	REQUIRE(soundscaper_ring_pop(&ring, playback, 2u * requestedFrames) == 2u * capacityFrames);
	REQUIRE(playback[2u * capacityFrames] == -9.0f);
	for (uint32_t frame = 0u; frame < capacityFrames; ++frame) {
		REQUIRE(memcmp(playback + 2u * frame, input + frame, 2u * sizeof(float)) == 0);
		capture[2u * frame] = input[frame];
		capture[2u * frame + 1u] = -input[frame + 1u];
	}
	REQUIRE(soundscaper_ring_push_interleaved(&ring, capture, capacityFrames, 2u * sizeof(float)) == capacityFrames);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, requestedFrames) == 0u);
	REQUIRE(atomic_load(&ring.read) == start + 2u * capacityFrames);
	for (uint32_t frame = 0u; frame < requestedFrames + 1u; ++frame) REQUIRE(output[frame] == -9.0f);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, capacityFrames) == capacityFrames);
	/* Per-frame writes leave the later left sample on shared plane addresses. */
	REQUIRE(memcmp(output, input, capacityFrames * sizeof(float)) == 0);
	REQUIRE(output[capacityFrames] == capture[2u * capacityFrames - 1u] && output[requestedFrames] == -9.0f);
	REQUIRE(atomic_load(&ring.read) == start + 4u * capacityFrames && soundscaper_ring_available(&ring) == 0u);
	soundscaper_ring_release(&ring);
	return 0;
}

static int checkSurroundPlayback(uint32_t channels, uint32_t start)
{
	enum { maxChannels = 8, maxFrames = 44 };
	soundscaper_sample_ring ring;
	REQUIRE(soundscaper_ring_init(&ring, 1u, channels));
	const uint32_t frames = ring.capacity / channels;
	REQUIRE(frames + 1u <= maxFrames);
	atomic_store(&ring.read, start);
	atomic_store(&ring.write, start);
	float input[maxChannels][maxFrames], output[maxChannels * maxFrames];
	const float *source[maxChannels];
	for (uint32_t channel = 0u; channel < channels; ++channel) {
		source[channel] = input[channel];
		for (uint32_t frame = 0u; frame <= frames; ++frame) {
			input[channel][frame] = (float)(frame * channels + channel) / 256.0f;
		}
		input[channel][0] = -0.0f;
	}
	// An overlapping pair of input planes still interleaves in channel order.
	source[channels - 1u] = input[0] + 1u;
	REQUIRE(soundscaper_ring_push_planar(&ring, NULL, 0u) == 0u);
	REQUIRE(soundscaper_ring_push_planar(&ring, source, frames + 1u) == frames);
	REQUIRE(soundscaper_ring_push_planar(&ring, NULL, 1u) == 0u);
	const uint32_t samples = frames * channels;
	output[samples] = -1.0f;
	REQUIRE(soundscaper_ring_pop(&ring, output, samples + channels) == samples && output[samples] == -1.0f);
	for (uint32_t frame = 0u; frame < frames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			REQUIRE(memcmp(&output[frame * channels + channel], &source[channel][frame], sizeof(float)) == 0);
		}
	}
	REQUIRE(atomic_load(&ring.write) == start + samples && atomic_load(&ring.read) == start + samples);
	soundscaper_ring_release(&ring);
	return 0;
}

static int checkSurroundCapture(uint32_t channels, uint32_t start)
{
	enum { maxChannels = 8, maxFrames = 44 };
	soundscaper_sample_ring ring;
	REQUIRE(soundscaper_ring_init(&ring, 1u, channels));
	const uint32_t frames = ring.capacity / channels;
	REQUIRE(frames + 1u <= maxFrames);
	atomic_store(&ring.read, start);
	atomic_store(&ring.write, start);
	float input[maxChannels * maxFrames];
	float output[maxChannels][maxFrames], expected[maxChannels][maxFrames];
	float *destination[maxChannels], *expectedPlanes[maxChannels];
	for (uint32_t channel = 0u; channel < maxChannels; ++channel) {
		destination[channel] = output[channel];
		expectedPlanes[channel] = expected[channel];
		for (uint32_t frame = 0u; frame < maxFrames; ++frame) output[channel][frame] = expected[channel][frame] = -1.0f;
	}
	// Frame-major writes matter when the last output overlaps the first output by one frame.
	destination[channels - 1u] = output[0] + 1u;
	expectedPlanes[channels - 1u] = expected[0] + 1u;
	for (uint32_t frame = 0u; frame < frames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			input[frame * channels + channel] = frame == 0u ? -0.0f : (float)(frame * channels + channel) / 256.0f;
		}
	}
	REQUIRE(soundscaper_ring_push_interleaved(&ring, input, frames, channels * sizeof(float)) == frames);
	REQUIRE(soundscaper_ring_pop_planar(&ring, NULL, 0u) == 0u);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, frames + 1u) == 0u);
	REQUIRE(memcmp(output, expected, sizeof(output)) == 0 && atomic_load(&ring.read) == start);
	for (uint32_t frame = 0u; frame < frames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			expectedPlanes[channel][frame] = input[frame * channels + channel];
		}
	}
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, frames) == frames);
	REQUIRE(memcmp(output, expected, sizeof(output)) == 0);
	REQUIRE(atomic_load(&ring.read) == start + frames * channels && soundscaper_ring_available(&ring) == 0u);
	soundscaper_ring_release(&ring);
	return 0;
}

int main(void)
{
	REQUIRE(checkSurroundPlayback(6u, UINT32_MAX - 21u) == 0);
	REQUIRE(checkSurroundPlayback(8u, UINT32_MAX - 7u) == 0);
	REQUIRE(checkSurroundPlayback(8u, UINT32_MAX - 1u) == 0);
	REQUIRE(checkSurroundCapture(6u, UINT32_MAX - 21u) == 0);
	REQUIRE(checkSurroundCapture(8u, UINT32_MAX - 7u) == 0);
	REQUIRE(checkSurroundCapture(8u, UINT32_MAX - 1u) == 0);
	enum { channels = 3, frames = 44, preludeFrames = 41, capacityFrames = 42 };
	soundscaper_sample_ring ring;
	REQUIRE(soundscaper_ring_init(&ring, 1u, channels));
	float interleaved[frames * channels], input[channels][frames], output[channels][frames];
	float *destination[channels] = { output[0], output[1], output[2] };
	const float *source[channels] = { input[0], input[1], input[2] };
	for (uint32_t frame = 0u; frame < frames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			const float sample = (float)(frame * channels + channel);
			interleaved[frame * channels + channel] = input[channel][frame] = sample;
			output[channel][frame] = -1.0f;
		}
	}

	REQUIRE(soundscaper_ring_push(&ring, interleaved, preludeFrames * channels) == preludeFrames * channels);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, preludeFrames) == preludeFrames);
	for (uint32_t frame = 0u; frame < preludeFrames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			REQUIRE(output[channel][frame] == input[channel][frame]);
			output[channel][frame] = -1.0f;
		}
	}

	// Advance from index 123 across the physical wrap, including a split frame.
	REQUIRE(soundscaper_ring_push_planar(&ring, source, frames) == capacityFrames);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, frames) == 0u);
	REQUIRE(soundscaper_ring_available(&ring) == capacityFrames * channels);
	for (uint32_t frame = 0u; frame < frames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) REQUIRE(output[channel][frame] == -1.0f);
	}
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, capacityFrames) == capacityFrames);
	for (uint32_t frame = 0u; frame < capacityFrames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) REQUIRE(output[channel][frame] == input[channel][frame]);
	}
	REQUIRE(soundscaper_ring_available(&ring) == 0u);
	REQUIRE(soundscaper_ring_push_planar(&ring, source, frames) == capacityFrames);
	REQUIRE(soundscaper_ring_pop(&ring, interleaved, frames * channels) == capacityFrames * channels);
	for (uint32_t frame = 0u; frame < capacityFrames; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			REQUIRE(interleaved[frame * channels + channel] == input[channel][frame]);
		}
	}
	soundscaper_ring_release(&ring);

	REQUIRE(soundscaper_ring_init(&ring, 1u, channels));
	REQUIRE(soundscaper_ring_push(&ring, interleaved, preludeFrames * channels) == preludeFrames * channels);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, preludeFrames) == preludeFrames);
	const float padded[][4] = { {0.25f, 0.5f, 0.75f, 7.0f}, {-0.25f, -0.5f, -0.75f, -7.0f} };
	REQUIRE(soundscaper_ring_push_interleaved(&ring, padded, 2u, sizeof(padded[0])) == 2u);
	REQUIRE(soundscaper_ring_push_interleaved(&ring, NULL, 1u, 0u) == 1u);
	REQUIRE(soundscaper_ring_pop_planar(&ring, destination, 3u) == 3u);
	for (uint32_t channel = 0u; channel < channels; ++channel) {
		REQUIRE(output[channel][0] == padded[0][channel] && output[channel][1] == padded[1][channel]);
		REQUIRE(output[channel][2] == 0.0f);
	}
	soundscaper_ring_release(&ring);
	return checkInterleavedPlayback() || checkMonoPlanarTransfers()
		|| checkStereoPlanarTransfers(UINT32_MAX - 1u) || checkStereoPlanarTransfers(UINT32_MAX);
}
