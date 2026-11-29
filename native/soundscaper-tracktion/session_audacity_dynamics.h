// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "dsp/audacity_dynamics.h"
#include "session_dynamics_meter.h"
#include "session_rack_settings.h"

#include <limits>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct LookaheadDynamicsInsert
{
	struct Settings
	{
		DynamicsParameters parameters;
		double lookaheadMs;
		bool truePeak;
		bool operator==(const Settings&) const = default;
	};
	struct State
	{
		AudacityDynamicsState dsp;
		std::unique_ptr<DynamicsOversampler> oversampler;
		std::vector<float> audio;
		std::vector<double> envelope;
		std::vector<float> scratch;
		RackDynamicsMeter meter;
		std::size_t delay;
		double rate;
	};

	static constexpr const char* channelField = "soundscaperFilterChannels";

	static bool compatible(const Settings& a, const Settings& b)
	{
		return a.lookaheadMs == b.lookaheadMs && a.truePeak == b.truePeak;
	}

	static std::size_t delay(double rate, const Settings& settings)
	{
		return static_cast<std::size_t>(settings.lookaheadMs * (rate * (settings.truePeak ? truePeakFactor : 1)) / 1000);
	}

	static double latency(double rate, const Settings& settings)
	{
		const auto frames = delay(rate, settings);
		return (settings.truePeak ? frames / truePeakFactor + truePeakFilterDelay : frames) / rate;
	}

	static void allocate(State& state, double rate, int width, const Settings& settings)
	{
		state.rate = rate;
		state.delay = delay(rate, settings);
		state.audio.resize(static_cast<std::size_t>(width) * state.delay);
		const auto block = dynamicsBlockSize * (settings.truePeak ? truePeakFactor : 1);
		state.envelope.resize(state.delay + block);
		state.scratch.resize(settings.truePeak ? block * static_cast<std::size_t>(width) : 0);
		if (settings.truePeak)
		{
			state.oversampler = std::make_unique<DynamicsOversampler>();
			soundscaper_tracktion_prepare_true_peak(state.oversampler.get());
		}
		else state.oversampler.reset();
	}

	static void prepare(State* state, double rate, const Settings* settings)
	{
		soundscaper_tracktion_prepare_dynamics(&state->dsp, rate * (settings->truePeak ? truePeakFactor : 1), &settings->parameters);
	}

	static void reset(State* state)
	{
		soundscaper_tracktion_reset_dynamics(&state->dsp);
		std::fill_n(state->envelope.begin(), state->delay, 0.0);
		if (state->oversampler) soundscaper_tracktion_reset_true_peak(state->oversampler.get());
		state->meter.reset();
	}

	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		auto* peaks = state->meter.begin();
		soundscaper_tracktion_process_dynamics(&state->dsp, channels, width, start, frames,
			state->audio.data(), state->envelope.data(), state->delay, state->oversampler.get(), state->scratch.data(), peaks);
		if (peaks) state->meter.finish(frames, state->rate);
	}
};

struct AudacityCompressorInsert : LookaheadDynamicsInsert
{
	static constexpr const char* xmlType = "soundscaperAudacityCompressor";
	static constexpr const char* effectType = "audacity-compressor";
	static constexpr const char* name = "Compressor";
	static constexpr int fields = 7;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return {
			{ rackSetting(value, "thresholdDb", -60, 0), rackSetting(value, "makeupGainDb", -30, 30),
				rackSetting(value, "kneeWidthDb", 0, 30), rackSetting(value, "ratio", 1, 100),
				rackSetting(value, "attackMs", 0, 200), rackSetting(value, "releaseMs", 0, 1000) },
			rackSetting(value, "lookaheadMs", 0, 1000),
			false,
		};
	}

	static juce::var analysis(State& state) { return state.meter.read(effectType); }
};

struct AudacityLimiterInsert : LookaheadDynamicsInsert
{
	static constexpr const char* xmlType = "soundscaperAudacityLimiter";
	static constexpr const char* effectType = "audacity-limiter";
	static constexpr const char* name = "Limiter";
	static constexpr int fields = 6;

	template <typename Source>
	static Settings read(const Source& value)
	{
		const auto threshold = rackSetting(value, "thresholdDb", -30, 0);
		const auto makeupTarget = rackSetting(value, "makeupTargetDb", -30, 0);
		const auto truePeak = rackSetting(value, "limitTruePeaks", 0, 1);
		if (truePeak != 0 && truePeak != 1) throw std::invalid_argument("The Tracktion true peak setting is invalid");
		return {
			{ threshold, makeupTarget - threshold, rackSetting(value, "kneeWidthDb", 0, 10),
				std::numeric_limits<double>::infinity(), 0, rackSetting(value, "releaseMs", 0, 1000) },
			rackSetting(value, "lookaheadMs", 0, 50),
			truePeak != 0,
		};
	}

	static juce::var analysis(State& state) { return state.meter.read(effectType); }
};
}
