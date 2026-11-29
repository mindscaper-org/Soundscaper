// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_dynamics_meter.h"
#include "session_rack_settings.h"

namespace soundscaper::tracktion_backend
{
struct DeesserInsert
{
	using Settings = DeesserSettings;
	using State = DeesserState;
	static constexpr const char* xmlType = "soundscaperDeesser";
	static constexpr const char* effectType = "deesser";
	static constexpr const char* name = "De-esser";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 5;
	static constexpr auto prepare = soundscaper_tracktion_prepare_deesser;
	static constexpr auto reset = soundscaper_tracktion_reset_deesser;
	static constexpr auto process = soundscaper_tracktion_deesser;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return { rackSetting(value, "frequency", 1000, 16'000), rackSetting(value, "threshold", -60, 0),
			rackSetting(value, "reduction", 0, 24), rackSetting(value, "attack", .0001, .1), rackSetting(value, "release", .01, 1) };
	}
	static bool compatible(const Settings&, const Settings&) { return true; }
};

struct MultibandInsert
{
	using Settings = MultibandSettings;
	struct State { MultibandState dsp; RackDynamicsMeter meter; double rate; };
	static constexpr const char* xmlType = "soundscaperMultibandCompressor";
	static constexpr const char* effectType = "multiband-compressor";
	static constexpr const char* name = "Multiband Compressor";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 13;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return {
			rackSetting(value, "lowCrossover", 40, 2000), rackSetting(value, "highCrossover", 2500, 16'000),
			rackSetting(value, "attack", .0001, .1), rackSetting(value, "release", .01, 1),
			{
				{ rackSetting(value, "lowThreshold", -60, 0), rackSetting(value, "lowRatio", 1, 20), rackSetting(value, "lowGain", -12, 12) },
				{ rackSetting(value, "midThreshold", -60, 0), rackSetting(value, "midRatio", 1, 20), rackSetting(value, "midGain", -12, 12) },
				{ rackSetting(value, "highThreshold", -60, 0), rackSetting(value, "highRatio", 1, 20), rackSetting(value, "highGain", -12, 12) },
			},
		};
	}
	static bool compatible(const Settings&, const Settings&) { return true; }
	static void prepare(State* state, double rate, const Settings* settings)
	{
		state->rate = rate;
		soundscaper_tracktion_prepare_multiband(&state->dsp, rate, settings);
	}
	static void reset(State* state)
	{
		soundscaper_tracktion_reset_multiband(&state->dsp);
		state->meter.reset();
	}
	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		auto* peaks = state->meter.begin();
		soundscaper_tracktion_multiband(&state->dsp, channels, width, start, frames, peaks);
		if (peaks) state->meter.finish(frames, state->rate);
	}
	static juce::var analysis(State& state) { return state.meter.read(effectType); }
};
}
