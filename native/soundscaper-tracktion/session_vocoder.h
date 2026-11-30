// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_rack_settings.h"

#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>

namespace soundscaper::tracktion_backend
{
struct VocoderSettings
{
	std::size_t bands;
	double distance, carrier, noise, radar, radarFrequency, outputGain;
	bool keepVoice;
	bool operator==(const VocoderSettings&) const = default;
};

static constexpr std::size_t vocoderMaximumBands = 240;

struct VocoderBank
{
	using Filter = std::array<double, 5>;
	struct Band
	{
		Filter filter;
		std::array<Filter, 4> envelope;
		double rotationReal, rotationImaginary;
	};
	std::array<Band, vocoderMaximumBands> coefficients;
	std::size_t bandCount;
	double carrierGain, noiseGain, pulseGain, outputGain, pulseIncrement;
	bool keepVoice;
};

struct VocoderStream
{
	using FilterHistory = std::array<double, 2>;
	struct BandHistory
	{
		FilterHistory analysis, carrier, synthesis;
		std::array<FilterHistory, 4> envelope;
		double real, imaginary;
	};
	std::array<BandHistory, vocoderMaximumBands> history;
	double peak, pulsePhase;
	std::uint32_t noise;
};

extern "C" void soundscaper_tracktion_prepare_vocoder(VocoderBank*, double, const VocoderSettings*);
extern "C" void soundscaper_tracktion_reset_vocoder(VocoderStream*);
extern "C" void soundscaper_tracktion_vocoder(VocoderStream*, const VocoderBank*, float* const*,
	std::size_t, std::size_t, std::size_t);

struct VocoderInsert
{
	using Settings = VocoderSettings;
	struct State
	{
		VocoderStream stream {};
		std::unique_ptr<VocoderBank> active, pending;
		juce::SpinLock publication;
		std::atomic<bool> awaitingBank { false };
	};

	static constexpr const char* xmlType = "soundscaperVocoder";
	static constexpr const char* effectType = "vocoder";
	static constexpr const char* name = "Vocoder";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 8;

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto bands = rackSetting(source, "bands", 10, vocoderMaximumBands);
		const auto mode = rackSetting(source, "outputMode", 0, 1);
		if (std::trunc(bands) != bands || std::trunc(mode) != mode) throw std::invalid_argument("Invalid Vocoder band count or output mode");
		return { static_cast<std::size_t>(bands), rackSetting(source, "distance", 1, 120), rackSetting(source, "carrierLevel", 0, 100),
			rackSetting(source, "noiseLevel", 0, 100), rackSetting(source, "radarLevel", 0, 100), rackSetting(source, "radarFrequency", 1, 100),
			rackSetting(source, "outputGain", -24, 24), mode == 0 };
	}
	static bool compatible(const Settings&, const Settings&) { return true; }

	static void prepare(State* state, double rate, const Settings* values)
	{
		state->active = design(rate, *values);
		const juce::SpinLock::ScopedLockType hold(state->publication);
		state->awaitingBank.store(false, std::memory_order_release);
	}

	static void publish(State& state, double rate, const Settings& values)
	{
		auto replacement = design(rate, values);
		const juce::SpinLock::ScopedLockType hold(state.publication);
		state.pending = std::move(replacement);
		state.awaitingBank.store(true, std::memory_order_release);
	}

	static void applyPending(State& state)
	{
		if (!state.awaitingBank.load(std::memory_order_acquire)) return;
		const juce::SpinLock::ScopedTryLockType hold(state.publication);
		if (!hold.isLocked()) return;
		const auto changedBands = state.active->bandCount != state.pending->bandCount;
		state.active.swap(state.pending);
		state.awaitingBank.store(false, std::memory_order_relaxed);
		if (changedBands) reset(&state);
	}

	static void reset(State* state) { soundscaper_tracktion_reset_vocoder(&state->stream); }
	static void process(State* state, float* const* planes, std::size_t width, std::size_t start, std::size_t frames)
	{
		soundscaper_tracktion_vocoder(&state->stream, state->active.get(), planes, width, start, frames);
	}

private:
	static std::unique_ptr<VocoderBank> design(double rate, const Settings& values)
	{
		auto bank = std::make_unique<VocoderBank>();
		soundscaper_tracktion_prepare_vocoder(bank.get(), rate, &values);
		return bank;
	}
};
}
