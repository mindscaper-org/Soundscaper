// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_pitch_guide.h"
#include "session_staffpad_pitch_stream.h"

namespace soundscaper::tracktion_backend
{
extern "C" double soundscaper_tracktion_detect_pitch(const float*, std::size_t, std::size_t, std::size_t, double, std::size_t, std::size_t);
extern "C" double soundscaper_tracktion_pitch_scale(double midi, int root, std::size_t scale);

struct AutoTuneGeometry
{
	std::size_t stride, lag, analysis, delay, latency, hop;
	StaffPadPitchStream::Geometry stream;

	static AutoTuneGeometry at(double rate)
	{
		const auto stride = static_cast<std::size_t>(std::max(1.0, std::floor(rate / 8000)));
		const auto lag = static_cast<std::size_t>(std::ceil(rate / static_cast<double>(stride) / 65));
		const auto analysis = 2 * lag * stride;
		const auto fft = 1 << (11 + static_cast<int>(std::floor(std::log2(rate / 44100) + .5)));
		constexpr auto feed = 128;
		const auto delivery = fft / 2 + feed + 1;
		const auto latency = analysis / 2 + static_cast<std::size_t>(fft - fft / 4 + 3 + delivery + 1);
		return { stride, lag, analysis, analysis / 2, latency, static_cast<std::size_t>(std::round(rate / 100)),
			{ fft, delivery, 1, feed, static_cast<int>(rate) } };
	}
};

struct AutoTuneInsert
{
	struct Settings
	{
		std::shared_ptr<const PitchGuide> guide;
		double amount, retune, mix;
		int key;
		std::size_t scale;
		bool operator==(const Settings&) const = default;
	};
	struct State
	{
		std::shared_ptr<const PitchGuide> guide;
		AutoTuneGeometry geometry;
		std::unique_ptr<StaffPadPitchStream> stream;
		std::vector<float> history;
		std::array<bool, 32> audible;
		std::size_t width, capacity, cursor, written, untilAnalysis;
		double correction, ratio, mix, amount, smoothing;
		int key;
		std::size_t scale;
	};

	static constexpr const char* xmlType = "soundscaperAutoTune";
	static constexpr const char* effectType = "auto-tune";
	static constexpr const char* name = "Automatic pitch correction";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 5;

	static Settings read(const juce::ValueTree& source) { return controls(source, PitchGuide::read(source)); }
	static Settings read(const juce::DynamicObject& source, const Settings& authored) { return controls(source, authored.guide); }
	static bool compatible(const Settings& before, const Settings& after) { return before.guide == after.guide; }
	static double latency(double rate, const Settings&) { return static_cast<double>(AutoTuneGeometry::at(rate).latency) / rate; }

	static void allocate(State& state, double rate, int width, const Settings& values)
	{
		if (!std::isfinite(rate) || rate < 8000 || rate > 192000)
			throw std::invalid_argument("Invalid Automatic pitch correction sample rate");
		state.guide = values.guide;
		state.geometry = AutoTuneGeometry::at(rate);
		state.width = static_cast<std::size_t>(width);
		state.capacity = state.geometry.latency + 1;
		state.stream = std::make_unique<StaffPadPitchStream>(state.geometry.stream, state.width);
		state.history.resize(state.width * state.capacity);
	}

	static void prepare(State* state, double rate, const Settings* values)
	{
		state->amount = values->amount / 100;
		state->mix = values->amount == 0 ? 0 : values->mix / 100;
		state->key = values->key;
		state->scale = values->scale;
		state->smoothing = values->retune == 0 ? 1
			: -std::expm1(-static_cast<double>(state->geometry.hop) / (rate * values->retune / 1000));
	}

	static void reset(State* state)
	{
		if (state->stream) state->stream->reset();
		state->audible.fill(false);
		state->cursor = 0;
		state->written = 0;
		state->untilAnalysis = state->geometry.analysis;
		state->correction = 0;
		state->ratio = 1;
	}

	static void processOnInputTimeline(State* state, float* const* planes, std::size_t width, std::size_t start, std::size_t frames,
		double seconds, double rate)
	{
		std::array<float, 32> source {}, shifted {};
		const auto delay = state->geometry.delay;
		const auto capacity = state->capacity;
		for (std::size_t offset = 0; offset < frames; ++offset)
		{
			const auto frame = start + offset;
			const auto phase = state->cursor;
			const auto held = (phase + capacity - delay) % capacity;
			const auto next = phase + 1 == capacity ? 0 : phase + 1;
			for (std::size_t channel = 0; channel < state->width; ++channel)
			{
				const auto value = channel < width ? planes[channel][frame] : 0.f;
				auto* history = state->history.data() + channel * capacity;
				history[phase] = std::isfinite(value) ? value : 0.f;
				state->audible[channel] = state->audible[channel] || history[phase] != 0.f;
				source[channel] = state->written >= delay ? history[held] : 0.f;
			}
			if (--state->untilAnalysis == 0)
				detect(*state, rate, seconds + (static_cast<double>(offset) - static_cast<double>(delay)) / rate);
			state->stream->processFrame(source.data(), shifted.data(), state->ratio);
			for (std::size_t channel = 0; channel < width; ++channel)
			{
				const auto dry = state->written >= state->geometry.latency ? state->history[channel * capacity + next] : 0.f;
				planes[channel][frame] = state->audible[channel]
					? static_cast<float>(dry * (1 - state->mix) + shifted[channel] * state->mix) : 0.f;
			}
			state->cursor = next;
			++state->written;
		}
	}

private:
	static void detect(State& state, double rate, double seconds)
	{
		const auto frequency = soundscaper_tracktion_detect_pitch(state.history.data(), state.width,
			state.capacity, state.cursor, rate, state.geometry.stride, state.geometry.lag);
		std::optional<double> target;
		if (frequency > 0)
		{
			const auto midi = 69 + 12 * std::log2(frequency / 440);
			const auto note = state.guide ? state.guide->nearest(seconds, midi)
				: std::optional { soundscaper_tracktion_pitch_scale(midi, state.key, state.scale) };
			if (note) target = std::clamp((*note - midi) * state.amount, -12.0, 12.0);
		}
		state.correction = target ? state.correction + state.smoothing * (*target - state.correction) : 0;
		state.ratio = std::exp2(state.correction / 12);
		state.untilAnalysis = state.geometry.hop;
	}

	template <typename Source>
	static Settings controls(const Source& source, std::shared_ptr<const PitchGuide> guide)
	{
		const auto key = rackSetting(source, "key", 0, 11), scale = rackSetting(source, "scale", 0, 2);
		if (std::trunc(key) != key || std::trunc(scale) != scale) throw std::invalid_argument("Invalid pitch correction key or scale");
		return { std::move(guide), rackSetting(source, "amount", 0, 100), rackSetting(source, "retune", 0, 500),
			rackSetting(source, "mix", 0, 100), static_cast<int>(key), static_cast<std::size_t>(scale) };
	}
};
}
