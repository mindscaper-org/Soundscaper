// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>
#include <cstdint>

namespace soundscaper::tracktion_backend
{
struct NoiseGateParameters
{
	double threshold, floor, release, crossover, crossoverSmoothing;
	std::uint32_t attackFrames, holdFrames, lookaheadFrames, frequencyEnabled, linked;
};

struct NoiseGateEnvelope { double gain, openingGain; std::uint32_t opening, hold; };
struct NoiseGateCrossover { double previous, output; };
struct NoiseGateState
{
	NoiseGateEnvelope envelopes[32];
	NoiseGateCrossover crossovers[32][2];
	double coefficient;
	std::uint32_t position, written, linked;
};

extern "C" void soundscaper_tracktion_reset_noise_gate(NoiseGateState*, const NoiseGateParameters*);
extern "C" void soundscaper_tracktion_noise_gate(NoiseGateState*, const NoiseGateParameters*, float* history,
	float* const* channels, std::size_t width, std::size_t start, std::size_t frames);
}
