// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>
#include <cstdint>

namespace soundscaper::tracktion_backend
{
struct FilterBiquad { double b0, b1, b2, a1, a2; };
struct FilterHistory { double x1, x2, y1, y2; };

struct ClassicFilterSettings
{
	double cutoff, ripple, attenuation;
	std::uint32_t family, highpass, order;
	bool operator==(const ClassicFilterSettings&) const = default;
};

struct ClassicFilterState
{
	FilterBiquad coefficients[5];
	FilterHistory history[32][5];
	std::uint32_t sections;
};

struct FilterModulationClock { double step, correction; std::uint64_t frames; };

struct PhaserSettings
{
	double frequency, phase, depth, wet, feedback, output;
	std::uint32_t stages;
	bool operator==(const PhaserSettings&) const = default;
};
struct PhaserChannel { double delay[24], feedback; };

struct PhaserState
{
	FilterModulationClock clock;
	double phase, depth, wet, feedback, output, gain[2];
	PhaserChannel channels[32];
	std::uint32_t stages;
};

struct WahwahSettings
{
	double frequency, phase, depth, resonance, offset, output;
	bool operator==(const WahwahSettings&) const = default;
};
struct WahwahSection { FilterBiquad coefficients; double a0; };

struct WahwahState
{
	FilterModulationClock clock;
	double phase, depth, resonance, offset, output;
	WahwahSection sections[2];
	FilterHistory channels[32];
};

extern "C" {
	void soundscaper_tracktion_prepare_classic_filter(ClassicFilterState*, double, const ClassicFilterSettings*);
	void soundscaper_tracktion_reset_classic_filter(ClassicFilterState*);
	void soundscaper_tracktion_classic_filter(ClassicFilterState*, float* const*, std::size_t, std::size_t, std::size_t);
	void soundscaper_tracktion_prepare_phaser(PhaserState*, double, const PhaserSettings*);
	void soundscaper_tracktion_reset_phaser(PhaserState*);
	void soundscaper_tracktion_phaser(PhaserState*, float* const*, std::size_t, std::size_t, std::size_t);
	void soundscaper_tracktion_prepare_wahwah(WahwahState*, double, const WahwahSettings*);
	void soundscaper_tracktion_reset_wahwah(WahwahState*);
	void soundscaper_tracktion_wahwah(WahwahState*, float* const*, std::size_t, std::size_t, std::size_t);
}
}
