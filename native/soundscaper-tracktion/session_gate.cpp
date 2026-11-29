// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"
#include "dsp/gate.h"
#include "session_noise_gate.h"

#include <algorithm>
#include <cmath>

namespace soundscaper::tracktion_backend
{
namespace
{
class GatePlugin final : public te::Plugin
{
public:
	static constexpr const char* xmlTypeName = "soundscaperGate";

	explicit GatePlugin(te::PluginCreationInfo info) : Plugin(info)
	{
		if (static_cast<bool>(state["soundscaperNoiseGate"]))
		{
			noiseGate = std::make_unique<NoiseGate>(state);
			return;
		}
		auto* undo = getUndoManager();
		threshold.referTo(state, "threshold", undo, -50.0);
		rangeDb.referTo(state, "rangeDb", undo, -80.0);
		attack.referTo(state, "attack", undo, 0.005);
		release.referTo(state, "release", undo, 0.1);
		hold.referTo(state, "hold", undo, 0.05);
	}
	~GatePlugin() override { notifyListenersOfDeletion(); }

	juce::String getName() const override { return noiseGate ? "Noise Gate" : "Gate"; }
	juce::String getPluginType() override { return xmlTypeName; }
	juce::String getSelectableDescription() override { return getName(); }
	BusLayout getBusses() const override
	{
		const auto programme = te::ChannelConfiguration::discreteChannels(programmeWidth());
		return BusLayout::singleInOut(programme, programme);
	}
	int getNumOutputChannelsGivenInputs(int numInputs) override { return std::min(numInputs, programmeWidth()); }
	bool canSidechain() override { return noiseGate == nullptr; }
	double getLatencySeconds() override { return noiseGate ? noiseGate->latency() : 0.0; }

	void initialise(const te::PluginInitialisationInfo& info) override
	{
		programmeChannels = programmeWidth();
		if (noiseGate)
		{
			noiseGate->initialise(info.sampleRate, programmeChannels);
			return;
		}
		const auto coefficient = [rate = info.sampleRate](double seconds) { return seconds > 0.0 ? std::exp(-1.0 / (seconds * rate)) : 0.0; };
		const auto gain = [](double db) { return std::pow(10.0, db / 20.0); };
		parameters = {
			gain(bounded(threshold, -50.0, -100.0, 0.0)),
			gain(bounded(rangeDb, -80.0, -100.0, 0.0)),
			coefficient(bounded(attack, 0.005, 0.0, 1.0)),
			coefficient(bounded(release, 0.1, 0.01, 3.0)),
			static_cast<std::uint32_t>(std::lround(bounded(hold, 0.05, 0.0, 2.0) * info.sampleRate)),
		};
		gate = {parameters.closedGain, 0};
		keyed = getSidechainSourceID().isValid();
	}
	void deinitialise() override {}
	void reset() override { if (noiseGate) noiseGate->reset(); }

	void applyToBuffer(const te::PluginRenderContext& context) override
	{
		auto* buffer = context.destBuffer;
		if (!buffer || buffer->getNumChannels() == 0 || context.bufferNumSamples <= 0) return;
		const auto channels = buffer->getArrayOfWritePointers();
		const auto programme = std::min(buffer->getNumChannels(), programmeChannels);
		if (noiseGate)
		{
			if (context.isPlaying) noiseGate->process(*buffer, programme, context.bufferStartSample, context.bufferNumSamples);
			return;
		}
		const auto* detector = keyed ? channels + programme : channels;
		const auto detectorChannels = keyed ? buffer->getNumChannels() - programme : programme;
		soundscaper_tracktion_process_gate(&gate, &parameters, channels, static_cast<std::size_t>(programme),
			detector, static_cast<std::size_t>(detectorChannels), static_cast<std::size_t>(context.bufferStartSample),
			static_cast<std::size_t>(context.bufferNumSamples));
	}

	void restorePluginStateFromValueTree(const juce::ValueTree& value) override
	{
		if (noiseGate)
		{
			noiseGate->restore(value);
			return;
		}
		te::copyPropertiesToCachedValues(value, threshold, rangeDb, attack, release, hold);
	}

	bool setNoiseGateSettings(const juce::DynamicObject& settings)
	{
		if (!noiseGate) return false;
		noiseGate->update(settings);
		return true;
	}

private:
	int programmeWidth() const
	{
		return std::clamp(static_cast<int>(state.getProperty("soundscaperGateProgrammeChannels", 2)), 1, 32);
	}

	static double bounded(double value, double fallback, double minimum, double maximum)
	{
		return std::isfinite(value) ? std::clamp(value, minimum, maximum) : fallback;
	}

	juce::CachedValue<double> threshold, rangeDb, attack, release, hold;
	GateParameters parameters;
	GateState gate;
	std::unique_ptr<NoiseGate> noiseGate;
	int programmeChannels = 2;
	bool keyed = false;
};
}

void registerGatePlugin(te::Engine& engine)
{
	engine.getPluginManager().createBuiltInType<GatePlugin>();
}

bool updateNoiseGatePlugin(te::Plugin& plugin, const juce::DynamicObject& settings)
{
	auto* gate = dynamic_cast<GatePlugin*>(&plugin);
	return gate && gate->setNoiseGateSettings(settings);
}
}
