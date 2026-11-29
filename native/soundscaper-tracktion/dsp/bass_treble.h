// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>

namespace soundscaper::tracktion_backend
{
struct BassTrebleShelf { double b0, b1, b2, a0, a1, a2; };
struct BassTrebleState
{
	BassTrebleShelf bass, treble;
	double gain;
	float history[32][2][4];
};

extern "C" void soundscaper_tracktion_prepare_bass_treble(BassTrebleState*, double rate, double bass, double treble, double volume);
extern "C" void soundscaper_tracktion_reset_bass_treble(BassTrebleState*);
extern "C" void soundscaper_tracktion_bass_treble(BassTrebleState*, float* const* channels,
	std::size_t width, std::size_t start, std::size_t frames);
}
