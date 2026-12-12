/* SPDX-License-Identifier: AGPL-3.0-only */

#include "audio_ring.h"

#include <stdio.h>

#define REQUIRE(condition) do { if (!(condition)) { fprintf(stderr, "PipeWire planar check failed at %d\n", __LINE__); return 1; } } while (0)

int main(void)
{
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
	return 0;
}
