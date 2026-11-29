// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>
#include <cstdint>

namespace soundscaper::tracktion_backend
{
struct BitcrusherSettings
{
	double hold, wet, smoothing;
	std::uint32_t bits, dither, interpolation;
};

struct BitcrusherChannel
{
	double held, previous, earlier, smooth, ditherHistory;
	double errors[5];
	std::uint32_t random;
};

struct BitcrusherState
{
	BitcrusherChannel channels[32];
	double phase;
	std::uint32_t age, primed;
};

extern "C" void soundscaper_tracktion_reset_bitcrusher(BitcrusherState*);
extern "C" void soundscaper_tracktion_process_bitcrusher(BitcrusherState*, const BitcrusherSettings*,
	float* const*, std::size_t width, std::size_t start, std::size_t frames);
}
