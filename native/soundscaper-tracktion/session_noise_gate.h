// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "dsp/noise_gate.h"
#include "session_rack_settings.h"

#include <vector>

namespace soundscaper::tracktion_backend
{
class NoiseGate
{
public:
	explicit NoiseGate(const juce::ValueTree& state) { restore(state); }

	void restore(const juce::ValueTree& state)
	{
		const auto values = readSettings(state);
		lookahead = values.lookahead;
		settings.store(values);
	}

	void update(const juce::DynamicObject& request)
	{
		if (request.getProperties().size() != 8) throw std::invalid_argument("The Tracktion Noise Gate settings are malformed");
		const auto next = readSettings(request);
		if (next.lookahead != lookahead)
			throw std::invalid_argument("Changing Noise Gate lookahead requires a new playback graph");
		settings.store(next);
	}

	void initialise(double sampleRate, int width)
	{
		rate = sampleRate;
		parameters = {};
		configure(settings.initialise());
		history.resize(static_cast<size_t>(width) * parameters.lookaheadFrames);
		reset();
	}

	// Tracktion checks clip plug-ins for latency before initialising them.
	double latency() const { return std::ceil(lookahead * rate) / rate; }
	void reset() { soundscaper_tracktion_reset_noise_gate(&processor, &parameters); }

	void process(juce::AudioBuffer<float>& buffer, int width, int start, int frames)
	{
		if (const auto update = settings.take()) configure(*update);
		soundscaper_tracktion_noise_gate(&processor, &parameters, history.data(), buffer.getArrayOfWritePointers(),
			static_cast<size_t>(width), static_cast<size_t>(start), static_cast<size_t>(frames));
	}

private:
	struct Settings
	{
		double threshold = -40, attack = .01, lookahead = .01, hold = .05, release = .1, rangeDb = -24, gateFrequency = 0;
		bool linked = true;
		bool operator==(const Settings&) const = default;
	};

	template <typename Source>
	static Settings readSettings(const Source& source)
	{
		const auto linked = rackSetting(source, "stereoLink", 0, 1);
		if (linked != 0 && linked != 1) throw std::invalid_argument("The Tracktion Noise Gate linking mode is invalid");
		return { rackSetting(source, "threshold", -96, -6), rackSetting(source, "attack", .001, 1),
			rackSetting(source, "lookahead", 0, 1), rackSetting(source, "hold", 0, 2), rackSetting(source, "release", .01, 4),
			rackSetting(source, "rangeDb", -100, 0), rackSetting(source, "gateFrequency", 0, 10'000), linked != 0 };
	}

	void configure(const Settings& values)
	{
		const auto gain = [](double db) { return std::pow(10.0, db / 20.0); };
		const auto crossover = [&](double frequency)
		{
			const auto cutoff = frequency < rate / 2 ? frequency : rate * .45;
			const auto tangent = std::tan(juce::MathConstants<double>::pi * cutoff / rate);
			return tangent / (1 + tangent);
		};
		const auto filter = values.gateFrequency > 0 ? crossover(values.gateFrequency)
			: parameters.crossover > 0 ? parameters.crossover : crossover(1000);
		parameters = { gain(values.threshold), values.rangeDb <= -96 ? 0.0 : gain(values.rangeDb),
			std::exp(-1 / (values.release * rate)), filter, 1.0 - std::exp(-1 / (.005 * rate)),
			static_cast<std::uint32_t>(std::ceil(values.attack * rate)), static_cast<std::uint32_t>(std::lround(values.hold * rate)),
			static_cast<std::uint32_t>(std::ceil(values.lookahead * rate)), values.gateFrequency > 0 ? 1u : 0u, values.linked ? 1u : 0u };
	}

	RackSettingsMailbox<Settings> settings;
	NoiseGateState processor {};
	NoiseGateParameters parameters {};
	std::vector<float> history;
	double rate = 48000, lookahead = 0;
};
}
