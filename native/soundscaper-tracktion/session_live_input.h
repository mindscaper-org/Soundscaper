// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace soundscaper::tracktion_backend
{
class LiveInput final : public tracktion::engine::InputDeviceInstance::Consumer
{
public:
	explicit LiveInput(int channelCount);
	void acceptInputBuffer(choc::buffer::ChannelArrayView<float>) override;
	LiveInputBlock read(int frames, bool deviceLost);
	const int channelCount;

private:
	juce::AbstractFifo queue {16'385};
	std::vector<float> samples;
	std::atomic_bool collecting {false};
	std::atomic_bool overflowed {false};
	Frame readFrame = 0;
};
}
