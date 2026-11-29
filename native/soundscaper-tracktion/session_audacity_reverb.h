// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "dsp/audacity_reverb.h"
#include "session_rack_settings.h"

#include <vector>

namespace soundscaper::tracktion_backend
{
struct AudacityReverbInsert
{
	using Settings = AudacityReverbSettings;
	struct State
	{
		AudacityReverbCoefficients coefficients {};
		std::vector<AudacityReverbChannel> channels;
		std::vector<float> history;
	};

	static constexpr const char* xmlType = "soundscaperAudacityReverb";
	static constexpr const char* effectType = "audacity-reverb";
	static constexpr const char* name = "Reverb (Audacity)";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 10;

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto wetOnly = rackSetting(source, "wetOnly", 0, 1);
		if (wetOnly != 0 && wetOnly != 1) throw std::invalid_argument("Wet Only must be a boolean");
		return { rackSetting(source, "roomSize", 0, 100), rackSetting(source, "preDelay", 0, 200),
			rackSetting(source, "reverberance", 0, 100), rackSetting(source, "damping", 0, 100),
			rackSetting(source, "toneLow", 0, 100), rackSetting(source, "toneHigh", 0, 100),
			rackSetting(source, "wetGainDb", -60, 12), rackSetting(source, "dryGainDb", -60, 12),
			rackSetting(source, "stereoWidth", 0, 100), static_cast<std::uint32_t>(wetOnly) };
	}

	static bool compatible(const Settings& a, const Settings& b, double rate)
	{
		return soundscaper_tracktion_reverb_pre_delay(a.preDelay, rate) == soundscaper_tracktion_reverb_pre_delay(b.preDelay, rate);
	}

	static void allocate(State& state, double rate, int width, const Settings& values)
	{
		state.channels.resize(static_cast<std::size_t>(width));
		state.history.resize(soundscaper_tracktion_reverb_layout(state.channels.data(), state.channels.size(), rate, &values));
	}

	static void prepare(State* state, double rate, const Settings* values)
	{
		soundscaper_tracktion_reverb_coefficients(&state->coefficients, rate, values);
	}

	static void reset(State* state)
	{
		if (!state->channels.empty()) soundscaper_tracktion_reset_reverb(state->channels.data(), state->channels.size());
	}

	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		soundscaper_tracktion_reverb(state->channels.data(), &state->coefficients, state->history.data(), channels, width, start, frames);
	}
};
}
