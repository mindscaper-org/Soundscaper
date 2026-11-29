// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_rack_settings.h"

#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct HumRemovalSettings
{
	double frequency, harmonics, bandwidth, reduction;
	bool operator==(const HumRemovalSettings&) const = default;
};

struct HumRemovalState
{
	static constexpr std::size_t maxHarmonics = 32;
	static constexpr std::size_t bankCount = 3;
	struct Bank { double coefficients[maxHarmonics][5]; std::size_t sections; };
	using History = std::array<std::array<double, 2>, maxHarmonics>;

	Bank banks[bankCount];
	HumRemovalSettings settings;
	double rate;
	std::size_t active, incoming, queued, fadeFrame, fadeFrames;
};

extern "C" void soundscaper_tracktion_prepare_hum_removal(
	HumRemovalState*, HumRemovalState::History*, std::size_t, double, const HumRemovalSettings*);
extern "C" void soundscaper_tracktion_reset_hum_removal(HumRemovalState*, HumRemovalState::History*, std::size_t);
extern "C" void soundscaper_tracktion_hum_removal(HumRemovalState*, HumRemovalState::History*, std::size_t,
	float* const*, std::size_t, std::size_t, std::size_t);

struct HumRemovalInsert
{
	using Settings = HumRemovalSettings;
	struct State
	{
		HumRemovalState dsp {};
		std::vector<HumRemovalState::History> histories;
		std::size_t width = 0;
	};

	static constexpr const char* xmlType = "soundscaperHumRemoval";
	static constexpr const char* effectType = "hum-removal";
	static constexpr const char* name = "Hum removal";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 4;

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto harmonics = rackSetting(source, "harmonics", 1, HumRemovalState::maxHarmonics);
		if (harmonics != std::trunc(harmonics)) throw std::invalid_argument("Hum removal requires a whole number of harmonics");
		return { rackSetting(source, "frequency", 20, 400), harmonics,
			rackSetting(source, "bandwidth", .5, 20), rackSetting(source, "reduction", 0, 60) };
	}
	static bool compatible(const Settings&, const Settings&) { return true; }

	static void allocate(State& state, double, int width, const Settings&)
	{
		state.width = static_cast<std::size_t>(width);
		state.histories.resize(HumRemovalState::bankCount * state.width);
		state.dsp.fadeFrames = 0;
	}
	static void prepare(State* state, double rate, const Settings* settings)
	{
		soundscaper_tracktion_prepare_hum_removal(&state->dsp, state->histories.data(), state->width, rate, settings);
	}
	static void reset(State* state)
	{
		soundscaper_tracktion_reset_hum_removal(&state->dsp, state->histories.data(), state->width);
	}
	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		soundscaper_tracktion_hum_removal(&state->dsp, state->histories.data(), state->width, channels, width, start, frames);
	}
};
}
