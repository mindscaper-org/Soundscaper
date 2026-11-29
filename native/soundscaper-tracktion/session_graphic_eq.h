// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_rack_settings.h"

#include <array>
#include <cmath>
#include <cstddef>
#include <memory>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct FirComplex { double real, imaginary; };
static constexpr std::size_t firPartition = 128;
using FirSpectrum = std::array<FirComplex, firPartition + 1>;
using FirRoots = std::array<FirComplex, firPartition>;

struct FirPlane
{
	std::array<double, firPartition> input, overlap;
	std::array<float, firPartition * 2> queue;
};

struct FirStream
{
	std::size_t fill, historyIndex, historySize, discard, queueIndex, queueSize;
	bool started;
};

using GraphicEqBands = std::array<double, 31>;
struct GraphicEqDesign
{
	std::array<FirComplex, 16'384> spectrum;
	std::array<FirComplex, 8'192> roots;
};

extern "C" void soundscaper_tracktion_fir_roots(FirRoots*);
extern "C" void soundscaper_tracktion_graphic_eq_kernel(FirSpectrum*, decltype(GraphicEqDesign::spectrum)*,
	decltype(GraphicEqDesign::roots)*, double, std::size_t, const GraphicEqBands*, std::size_t);
extern "C" void soundscaper_tracktion_reset_fir(FirStream*, FirPlane*, std::size_t, std::size_t);
extern "C" void soundscaper_tracktion_process_fir(FirStream*, FirPlane*, FirSpectrum*, const FirSpectrum*,
	std::size_t, const FirRoots*, float* const*, std::size_t, std::size_t, std::size_t);

struct GraphicEqInsert
{
	struct Settings
	{
		std::size_t filterLength = 8191, interpolation = 0;
		GraphicEqBands bands {};
		bool operator==(const Settings&) const = default;
	};
	struct State
	{
		FirRoots roots;
		std::vector<FirPlane> planes;
		std::vector<FirSpectrum> history, active, pending;
		FirStream stream {};
		std::size_t filterLength = 0;
		juce::SpinLock publication;
		std::atomic<bool> awaitingKernel { false };
	};

	static constexpr const char* xmlType = "soundscaperGraphicEq";
	static constexpr const char* effectType = "audacity-graphic-eq";
	static constexpr const char* name = "Graphic EQ";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 33;

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto length = rackSetting(source, "filterLength", 21, 8191);
		const auto interpolation = rackSetting(source, "interpolation", 0, 2);
		if (!source.hasProperty("interpolation") || length != std::trunc(length)
			|| static_cast<std::size_t>(length) % 2 == 0 || interpolation != std::trunc(interpolation))
			throw std::invalid_argument("Invalid Graphic EQ geometry");
		Settings result { static_cast<std::size_t>(length), static_cast<std::size_t>(interpolation), {} };
		for (std::size_t index = 0; index < result.bands.size(); ++index)
		{
			const char field[] { 'b', 'a', 'n', 'd', static_cast<char>('0' + index / 10), static_cast<char>('0' + index % 10), '\0' };
			if (!source.hasProperty(field)) throw std::invalid_argument("Graphic EQ band is missing");
			result.bands[index] = rackSetting(source, field, -20, 20);
		}
		return result;
	}

	static bool compatible(const Settings& a, const Settings& b) { return a.filterLength == b.filterLength; }
	static double latency(double rate, const Settings& settings)
	{
		const auto center = (settings.filterLength - 1) / 2;
		const auto delay = ((center + firPartition - 1) / firPartition + 1) * firPartition - 1;
		return static_cast<double>(delay) / rate;
	}

	static void allocate(State& state, double, int width, const Settings& settings)
	{
		state.planes.resize(static_cast<std::size_t>(width));
		state.history.resize(state.planes.size() * partitions(settings));
		soundscaper_tracktion_fir_roots(&state.roots);
	}

	static void prepare(State* state, double rate, const Settings* values)
	{
		state->active = design(rate, *values);
		state->filterLength = values->filterLength;
		const juce::SpinLock::ScopedLockType hold(state->publication);
		state->awaitingKernel.store(false, std::memory_order_release);
	}

	static void publish(State& state, double rate, const Settings& values)
	{
		auto replacement = design(rate, values);
		const juce::SpinLock::ScopedLockType hold(state.publication);
		state.pending = std::move(replacement);
		state.awaitingKernel.store(true, std::memory_order_release);
	}

	static void applyPending(State& state)
	{
		if (!state.awaitingKernel.load(std::memory_order_acquire)) return;
		const juce::SpinLock::ScopedTryLockType hold(state.publication);
		if (!hold.isLocked()) return;
		// The control thread collects the retired coefficients on its next publish.
		state.active.swap(state.pending);
		state.awaitingKernel.store(false, std::memory_order_relaxed);
	}

	static void reset(State* state)
	{
		if (!state->planes.empty()) soundscaper_tracktion_reset_fir(&state->stream, state->planes.data(), state->planes.size(), state->filterLength);
	}

	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		soundscaper_tracktion_process_fir(&state->stream, state->planes.data(), state->history.data(), state->active.data(),
			state->active.size(), &state->roots, channels, width, start, frames);
	}

private:
	static std::size_t partitions(const Settings& settings) { return (settings.filterLength + firPartition - 1) / firPartition; }
	static std::vector<FirSpectrum> design(double rate, const Settings& settings)
	{
		const auto workspace = std::make_unique<GraphicEqDesign>();
		std::vector<FirSpectrum> response(partitions(settings));
		soundscaper_tracktion_graphic_eq_kernel(response.data(), &workspace->spectrum, &workspace->roots,
			rate, settings.filterLength, &settings.bands, settings.interpolation);
		return response;
	}
};
}
