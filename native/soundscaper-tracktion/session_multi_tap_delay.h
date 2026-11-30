// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_staffpad_pitch_stream.h"
#include "session_rack_settings.h"

#include <array>

namespace soundscaper::tracktion_backend
{
struct DelayPitchGeometry
{
	StaffPadPitchStream::Geometry stream;

	static DelayPitchGeometry at(double rate, double shift)
	{
		const auto fft = 1 << (12 + static_cast<int>(std::floor(std::log2(rate / 44100.0) + .5)));
		const auto ratio = std::pow(2.0, shift / 12.0);
		const auto delivery = static_cast<int>(std::ceil(fft / 4.0 * std::max(1.0, 1.0 / ratio))) + StaffPadPitchStream::maximumBlock + 1;
		return { { fft, delivery, ratio } };
	}

	std::size_t latency() const
	{
		const auto pitch = static_cast<float>(stream.ratio);
		const auto coefficient = pitch < 1.f ? 1.f / 3.f : 2.f / 3.f;
		const auto nativeDelay = static_cast<int>(static_cast<float>(stream.fft - stream.fft / 4 + 3) * (pitch * coefficient + (1.f - coefficient)));
		return static_cast<std::size_t>(stream.delivery + nativeDelay);
	}
};

struct MultiTapDelaySettings
{
	double time, echoGain, pitchShift, mix;
	std::size_t echoes, delayType;
	bool operator==(const MultiTapDelaySettings&) const = default;
};

struct MultiTapDelayTaps
{
	static constexpr std::size_t maximumEchoes = 30;
	std::array<std::size_t, maximumEchoes> offsets;
	std::array<double, maximumEchoes> gains;
	std::size_t count, latency;
	double mix;
};

struct MultiTapDelayHistory { std::size_t head, written; };

extern "C" void soundscaper_tracktion_prepare_delay_taps(MultiTapDelayTaps*, double, const MultiTapDelaySettings*, std::size_t);
extern "C" void soundscaper_tracktion_delay_taps(MultiTapDelayHistory*, const MultiTapDelayTaps*, float*, std::size_t,
	float* const*, std::size_t, const float*, std::size_t, std::size_t, std::size_t);

struct MultiTapDelayInsert
{
	using Settings = MultiTapDelaySettings;
	struct State
	{
		MultiTapDelayHistory stream {};
		MultiTapDelayTaps taps {};
		std::vector<float> rings, pitched;
		std::vector<StaffPadPitchStream> stages;
		std::size_t capacity = 0, stageLatency = 0;
	};

	static constexpr const char* xmlType = "soundscaperMultiTapDelay";
	static constexpr const char* effectType = "multi-tap-delay";
	static constexpr const char* name = "Delay";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 6;

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto echoes = rackSetting(source, "echoes", 1, MultiTapDelayTaps::maximumEchoes);
		const auto mode = rackSetting(source, "delayType", 0, 2);
		if (std::trunc(echoes) != echoes || std::trunc(mode) != mode) throw std::invalid_argument("Invalid Delay tap count or type");
		return { rackSetting(source, "time", 0, 5), rackSetting(source, "echoGain", -30, 1), rackSetting(source, "pitchShift", -2, 2),
			rackSetting(source, "mix", 0, 1), static_cast<std::size_t>(echoes), static_cast<std::size_t>(mode) };
	}

	static bool compatible(const Settings& before, const Settings& after, double rate)
	{
		if (pitched(before) != pitched(after)) return false;
		if (pitched(before) && (before.echoes != after.echoes || before.pitchShift != after.pitchShift)) return false;
		return minimumCapacity(after, rate) <= minimumCapacity(before, rate);
	}

	static double latency(double rate, const Settings& values)
	{
		return pitched(values) ? static_cast<double>(DelayPitchGeometry::at(rate, values.pitchShift).latency() * values.echoes) / rate : 0.0;
	}

	static void allocate(State& state, double rate, int width, const Settings& values)
	{
		const auto channels = static_cast<std::size_t>(width);
		const auto count = pitched(values) ? values.echoes : 0;
		const auto planeCount = channels * (count + 1);
		constexpr std::size_t maximumBytes = 64 * 1024 * 1024;
		const auto maximum = maximumBytes / (planeCount * sizeof(float));
		const auto required = minimumCapacity(values, rate);
		if (required > maximum) throw std::invalid_argument("The Delay configuration exceeds its 64 MiB ring limit");
		state.capacity = std::min(maximum, std::bit_ceil(required));
		state.stageLatency = 0;
		state.stages.clear();
		if (count != 0)
		{
			if (rate < 8000 || rate > 192000) throw std::invalid_argument("Invalid StaffPad Delay sample rate");
			const auto geometry = DelayPitchGeometry::at(rate, values.pitchShift);
			const auto fft = static_cast<std::size_t>(geometry.stream.fft);
			const auto estimated = count * ((channels / 2) * (128 * fft + 65536) + (channels % 2) * (96 * fft + 65536));
			if (estimated > 48 * 1024 * 1024) throw std::invalid_argument("The StaffPad Delay configuration exceeds its native memory limit");
			state.stageLatency = geometry.latency();
			state.stages.reserve(count);
			for (std::size_t echo = 0; echo < count; ++echo) state.stages.emplace_back(geometry.stream, channels);
		}
		state.rings.resize(planeCount * state.capacity);
		state.pitched.resize(channels * count * pitchQuantum);
	}

	static void prepare(State* state, double rate, const Settings* values)
	{
		soundscaper_tracktion_prepare_delay_taps(&state->taps, rate, values, state->stageLatency);
	}
	static void reset(State* state)
	{
		state->stream = {};
		for (auto& stage : state->stages) stage.reset();
	}

	static void process(State* state, float* const* planes, std::size_t width, std::size_t start, std::size_t frames)
	{
		if (state->stages.empty())
		{
			soundscaper_tracktion_delay_taps(&state->stream, &state->taps, state->rings.data(), state->capacity,
				planes, width, nullptr, 0, start, frames);
			return;
		}
		std::array<const float*, 32> source;
		std::array<float*, 32> target;
		for (std::size_t offset = 0; offset < frames; offset += pitchQuantum)
		{
			const auto count = std::min(pitchQuantum, frames - offset);
			for (std::size_t channel = 0; channel < width; ++channel) source[channel] = planes[channel] + start + offset;
			for (std::size_t echo = 0; echo < state->stages.size(); ++echo)
			{
				for (std::size_t channel = 0; channel < width; ++channel)
					target[channel] = state->pitched.data() + (echo * width + channel) * pitchQuantum;
				state->stages[echo].process(source.data(), target.data(), width, count, echo == 0);
				std::copy_n(target.data(), width, source.data());
			}
			soundscaper_tracktion_delay_taps(&state->stream, &state->taps, state->rings.data(), state->capacity,
				planes, width, state->pitched.data(), pitchQuantum, start + offset, count);
		}
	}

private:
	static constexpr std::size_t pitchQuantum = 128;
	static bool pitched(const Settings& values) { return values.pitchShift != 0 && values.mix != 0; }
	static std::size_t minimumCapacity(const Settings& values, double rate)
	{
		const auto echoes = static_cast<double>(values.echoes);
		const auto intervals = values.delayType == 0 ? echoes : (echoes + 1) / 2;
		const auto delay = pitched(values) ? DelayPitchGeometry::at(rate, values.pitchShift).latency() * values.echoes : 0;
		return static_cast<std::size_t>(std::ceil(values.time * intervals * rate)) + delay + 2;
	}
};
}
