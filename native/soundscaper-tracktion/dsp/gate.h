// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>
#include <cstdint>

namespace soundscaper::tracktion_backend
{
struct GateParameters
{
	double threshold = 0.0;
	double closedGain = 0.0;
	double attack = 0.0;
	double release = 0.0;
	std::uint32_t holdFrames = 0;
};

struct GateState
{
	double envelope = 0.0;
	std::uint32_t holdRemaining = 0;
};

extern "C" void soundscaper_tracktion_process_gate(GateState*, const GateParameters*, float* left, float* right,
	const float* detectorLeft, const float* detectorRight, std::size_t frames);
}
