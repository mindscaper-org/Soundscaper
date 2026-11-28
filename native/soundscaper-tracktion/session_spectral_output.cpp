// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"

#include <tracktion_graph/tracktion_graph.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <numbers>
#include <stdexcept>

namespace soundscaper::tracktion_backend
{
namespace
{
using namespace tracktion::graph;
using Coefficients = juce::dsp::IIR::Coefficients<double>;
using Filter = juce::dsp::IIR::Filter<double>;

std::vector<Coefficients::Ptr> makeSections(PlaybackBand band, double sampleRate)
{
	const auto nyquist = sampleRate / 2.0;
	if (band.minimumFrequency > 0 && band.maximumFrequency < nyquist
	    && band.maximumFrequency - band.minimumFrequency < band.minimumFrequency / 2.0)
	{
		// Prewarp both edges. Two unity-peak sections reach -3 dB at the selection boundaries.
		const auto lower = std::tan(std::numbers::pi * band.minimumFrequency / sampleRate);
		const auto upper = std::tan(std::numbers::pi * band.maximumFrequency / sampleRate);
		const auto center = std::sqrt(lower) * std::sqrt(upper);
		const auto frequency = sampleRate * std::atan(center) / std::numbers::pi;
		const auto quality = std::sqrt(std::sqrt(2.0) - 1.0) * center / (upper - lower);
		const auto section = Coefficients::makeBandPass(sampleRate, frequency, quality);
		return {section, section};
	}
	// A fourth-order Butterworth cutoff attenuates the outside of broad selections.
	std::vector<Coefficients::Ptr> sections;
	for (const auto quality : {0.541196100146197, 1.306562964876377})
		if (band.minimumFrequency > 0) sections.push_back(Coefficients::makeHighPass(sampleRate, band.minimumFrequency, quality));
	for (const auto quality : {0.541196100146197, 1.306562964876377})
		if (band.maximumFrequency < nyquist) sections.push_back(Coefficients::makeLowPass(sampleRate, band.maximumFrequency, quality));
	return sections;
}

class SpectralOutputNode final : public Node
{
public:
	SpectralOutputNode(std::unique_ptr<Node> source, PlaybackBand range)
		: input(std::move(source)), band(range)
	{
		setOptimisations({ClearBuffers::no, AllocateAudioBuffer::yes});
	}

	NodeProperties getNodeProperties() override
	{
		auto properties = input->getNodeProperties();
		properties.nodeID = 0;
		return properties;
	}

	std::vector<Node*> getDirectInputNodes() override { return {input.get()}; }
	bool isReadyToProcess() override { return input->hasProcessed(); }

	void prepareToPlay(const PlaybackInitialisationInfo& info) override
	{
		const auto nyquist = info.sampleRate / 2.0;
		const auto resolution = info.sampleRate * std::numeric_limits<double>::epsilon();
		silent = std::min(nyquist, band.maximumFrequency) - band.minimumFrequency <= resolution;
		if (silent) return;
		const auto sections = makeSections({band.minimumFrequency <= resolution ? 0.0 : band.minimumFrequency,
			band.maximumFrequency >= nyquist - resolution ? nyquist : band.maximumFrequency}, info.sampleRate);
		sectionCount = sections.size();
		channels.resize(static_cast<size_t>(getNodeProperties().numberOfChannels));
		for (auto& filters : channels)
			for (size_t index = 0; index < sectionCount; ++index)
			{
				filters[index].coefficients = sections[index];
				filters[index].reset();
			}
	}

	void process(ProcessContext& context) override
	{
		const auto source = input->getProcessedOutput();
		context.buffers.midi.copyFrom(source.midi);
		auto output = context.buffers.audio;
		if (silent) { output.clear(); return; }
		if (!sectionCount) { setAudioOutput(input.get(), source.audio); return; }
		copy(output, source.audio);
		for (choc::buffer::ChannelCount index = 0; index < output.getNumChannels(); ++index)
		{
			auto channel = output.getChannel(index);
			for (size_t section = 0; section < sectionCount; ++section)
			{
				auto& filter = channels[index][section];
				for (choc::buffer::FrameCount frame = 0; frame < output.getNumFrames(); ++frame)
				{
					auto& sample = channel.getSample(0, frame);
					sample = static_cast<float>(filter.processSample(sample));
				}
				filter.snapToZero();
			}
		}
	}

private:
	std::unique_ptr<Node> input;
	const PlaybackBand band;
	std::vector<std::array<Filter, 4>> channels;
	size_t sectionCount = 0;
	bool silent = false;
};
}

void Session::State::setPlaybackBand(std::optional<PlaybackBand> band)
{
	if (!band && !hasPlaybackBand) return;
	if (band && (!std::isfinite(band->minimumFrequency) || !std::isfinite(band->maximumFrequency)
	    || band->minimumFrequency < 0 || band->maximumFrequency <= band->minimumFrequency
	    || band->maximumFrequency > 96'000))
		throw std::invalid_argument("The Tracktion playback frequency range is invalid");
	auto& transport = edit->getTransport();
	if (band) transport.ensureContextAllocated();
	if (auto* context = transport.getCurrentPlaybackContext())
	{
		if (band)
			context->setInsertOptionalLastStageNodeForDeviceCallback([range = *band](
				te::OutputDevice& device, const te::CreateNodeParams&, std::unique_ptr<tracktion::graph::Node> input)
				-> std::unique_ptr<tracktion::graph::Node>
			{
				if (!input || device.isMidi() || !input->getNodeProperties().hasAudio) return input;
				return std::make_unique<SpectralOutputNode>(std::move(input), range);
			});
		else
			context->setInsertOptionalLastStageNodeForDeviceCallback({});
		context->reallocate();
	}
	hasPlaybackBand = band.has_value();
}
}
