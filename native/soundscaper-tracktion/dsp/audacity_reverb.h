// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

struct AudacityReverbSettings
{
	double roomSize, preDelay, reverberance, damping, toneLow, toneHigh, wetGainDb, dryGainDb, stereoWidth;
	std::uint32_t wetOnly;
	bool operator==(const AudacityReverbSettings&) const = default;
};

struct AudacityReverbCoefficients { double feedback, damping, wet, dry, direct, cross, highpassPole, lowpassPole; };
struct AudacityReverbRing { std::size_t offset, length, position; };
struct AudacityReverbComb { AudacityReverbRing delay; double lowpass; };
struct AudacityReverbChannel
{
	std::array<AudacityReverbComb, 8> combs;
	std::array<AudacityReverbRing, 4> allpasses;
	AudacityReverbRing preDelay;
	double highpassInput, highpassOutput, lowpassOutput;
	std::size_t age;
};

extern "C" void soundscaper_tracktion_reverb_coefficients(AudacityReverbCoefficients*, double, const AudacityReverbSettings*);
extern "C" std::size_t soundscaper_tracktion_reverb_pre_delay(double milliseconds, double rate);
extern "C" std::size_t soundscaper_tracktion_reverb_layout(AudacityReverbChannel*, std::size_t, double, const AudacityReverbSettings*);
extern "C" void soundscaper_tracktion_reset_reverb(AudacityReverbChannel*, std::size_t);
extern "C" void soundscaper_tracktion_reverb(AudacityReverbChannel*, const AudacityReverbCoefficients*, float*, float* const*,
	std::size_t width, std::size_t start, std::size_t frames);
