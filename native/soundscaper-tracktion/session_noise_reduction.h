// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_noise_clock.h"
#include "session_rack_settings.h"

#include <array>
#include <bit>
#include <cmath>
#include <memory>
#include <vector>

namespace soundscaper::tracktion_backend
{
constexpr std::size_t noiseBins = 1025;
struct NoiseComplex { double real, imaginary; };
using NoiseSpectrum = std::array<NoiseComplex, noiseBins>;
using NoisePowers = std::array<float, noiseBins>;

struct NoiseGeometry
{
	std::array<double, 2048> analysis;
	std::array<double, 512> normalization;
	std::array<NoiseComplex, 1024> roots;
	std::size_t lookahead, latency;
};

struct NoiseSettings
{
	std::array<double, noiseBins> thresholds;
	std::array<float, 18> attack;
	std::array<float, 78> release;
	std::size_t smoothing;
};

struct NoisePlane
{
	std::array<float, 16384> input;
	std::array<float, 8192> output;
	std::array<double, 2048> overlap;
	std::array<NoisePowers, 5> powers;
	std::array<std::uint32_t, noiseBins> open;
	std::array<std::size_t, noiseBins> previous;
	std::size_t written;
};

extern "C" void soundscaper_tracktion_prepare_noise_geometry(NoiseGeometry*, double);
extern "C" void soundscaper_tracktion_prepare_noise_settings(NoiseSettings*, const NoisePowers*, double, double, double, std::size_t);
extern "C" void soundscaper_tracktion_reset_noise(NoisePlane*);
extern "C" void soundscaper_tracktion_noise(NoisePlane*, NoiseSpectrum*, const NoiseGeometry*, const NoiseSettings*, float*, std::size_t, bool);

struct NoiseProfile
{
	double rate;
	NoisePowers powers;
};

inline std::shared_ptr<const NoiseProfile> readNoiseProfile(const juce::ValueTree& source)
{
	const auto rate = rackSetting(source, "soundscaperNoiseProfileRate", 8'000, 384'000);
	const auto encoded = source.getProperty("soundscaperNoiseProfile").toString();
	juce::MemoryOutputStream bytes;
	if (encoded.length() != 5468 || !juce::Base64::convertFromBase64(bytes, encoded) || bytes.getDataSize() != noiseBins * sizeof(float))
		throw std::invalid_argument("The Noise Reduction spectrum is invalid");
	const auto* data = static_cast<const std::byte*>(bytes.getData());
	auto profile = std::make_shared<NoiseProfile>();
	profile->rate = rate;
	for (std::size_t bin = 0; bin < noiseBins; ++bin)
	{
		const auto power = std::bit_cast<float>(juce::ByteOrder::littleEndianInt(data + bin * sizeof(float)));
		if (!std::isfinite(power) || power < 0.f) throw std::invalid_argument("The Noise Reduction profile contains an invalid power");
		profile->powers[bin] = power;
	}
	return profile;
}

struct NoiseReductionInsert
{
	struct Settings
	{
		std::shared_ptr<const NoiseProfile> profile;
		double reduction, sensitivity;
		std::size_t smoothing;
		bool residue;
		bool operator==(const Settings&) const = default;
	};

	struct State
	{
		NoiseGeometry geometry;
		NoiseSettings parameters;
		std::vector<NoisePlane> planes;
		std::vector<NoiseSpectrum> spectra;
		NoiseProfileClock clock;
		bool residue;
	};

	static constexpr const char* xmlType = "soundscaperNoiseReduction";
	static constexpr const char* effectType = "audacity-noise-reduction";
	static constexpr const char* name = "Noise Reduction";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 4;

	static Settings read(const juce::ValueTree& source) { return controls(source, readNoiseProfile(source)); }
	static Settings read(const juce::DynamicObject& source, const Settings& authored) { return controls(source, authored.profile); }
	static bool compatible(const Settings& before, const Settings& after) { return before.profile == after.profile; }

	static double latency(double rate, const Settings& settings)
	{
		const auto profileRate = settings.profile->rate;
		return static_cast<double>(noiseClockGeometry(rate, profileRate, profileLatency(profileRate)).latency) / rate;
	}

	static void allocate(State& state, double rate, int width, const Settings& settings)
	{
		const auto profileRate = settings.profile->rate;
		soundscaper_tracktion_prepare_noise_geometry(&state.geometry, profileRate);
		state.planes.resize(static_cast<std::size_t>(width));
		state.spectra.resize(static_cast<std::size_t>(width) * (state.geometry.lookahead + 3));
		state.clock.prepare(rate, profileRate, state.geometry.latency, static_cast<std::size_t>(width));
	}

	static void prepare(State* state, double, const Settings* value)
	{
		soundscaper_tracktion_prepare_noise_settings(&state->parameters, &value->profile->powers,
			value->profile->rate, value->reduction, value->sensitivity, value->smoothing);
		state->residue = value->residue;
	}

	static void reset(State* state)
	{
		for (auto& plane : state->planes) soundscaper_tracktion_reset_noise(&plane);
		state->clock.reset();
	}

	static void process(State* state, float* const* planes, std::size_t width, std::size_t start, std::size_t frames)
	{
		const auto reduce = [state](std::size_t channel, float* samples, std::size_t count, bool residue)
		{
			const auto spectrum = state->spectra.data() + channel * (state->geometry.lookahead + 3);
			soundscaper_tracktion_noise(&state->planes[channel], spectrum, &state->geometry, &state->parameters, samples, count, residue);
		};
		if (state->clock.active()) state->clock.process(planes, width, start, frames, state->residue, reduce);
		else for (std::size_t channel = 0; channel < width; ++channel) reduce(channel, planes[channel] + start, frames, state->residue);
	}

private:
	template <typename Source>
	static Settings controls(const Source& source, std::shared_ptr<const NoiseProfile> profile)
	{
		const auto smoothing = rackSetting(source, "frequencySmoothingBands", 0, 12);
		const auto output = rackSetting(source, "output", 0, 1);
		if (std::trunc(smoothing) != smoothing || std::trunc(output) != output)
			throw std::invalid_argument("The Noise Reduction settings are invalid");
		return { std::move(profile), rackSetting(source, "reductionDb", 0, 48), rackSetting(source, "sensitivity", .01, 24),
			static_cast<std::size_t>(smoothing), output == 1 };
	}

	static std::size_t profileLatency(double rate)
	{
		return 4096 + 2048 + (3 + static_cast<std::size_t>(.02 * rate / 512)) * 512 - 1;
	}
};
}
