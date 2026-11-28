// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"

#include <stdexcept>

#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
#include "pipewire_device.h"
#endif

namespace soundscaper::tracktion_backend
{
LiveInput::LiveInput(int channels)
	: channelCount(channels), samples(static_cast<size_t>(queue.getTotalSize() * channels))
{
}

void LiveInput::acceptInputBuffer(choc::buffer::ChannelArrayView<float> input)
{
	if (!collecting.load(std::memory_order_relaxed) || overflowed.load(std::memory_order_relaxed)) return;
	const auto frames = static_cast<int>(input.getNumFrames());
	if (input.getNumChannels() != static_cast<unsigned int>(channelCount) || frames > queue.getFreeSpace())
	{
		overflowed.store(true, std::memory_order_release);
		return;
	}
	auto writing = queue.write(frames);
	int source = 0;
	const auto copy = [&](int start, int count)
	{
		for (auto frame = start; frame < start + count; ++frame, ++source)
			for (auto channel = 0; channel < channelCount; ++channel)
				samples[static_cast<size_t>(frame * channelCount + channel)] = input.getSample(channel, source);
	};
	copy(writing.startIndex1, writing.blockSize1);
	copy(writing.startIndex2, writing.blockSize2);
}

LiveInputBlock LiveInput::read(int frames, bool deviceLost)
{
	if (frames < 1 || frames > 8192 / channelCount)
		throw std::invalid_argument("The Tracktion input packet is out of range");
	collecting.store(!deviceLost, std::memory_order_relaxed);
	if (queue.getNumReady() < frames)
		return {readFrame, deviceLost || overflowed.load(std::memory_order_acquire), {}};
	LiveInputBlock result{readFrame, false, std::vector<float>(static_cast<size_t>(frames * channelCount))};
	auto reading = queue.read(frames);
	std::copy_n(samples.data() + reading.startIndex1 * channelCount, reading.blockSize1 * channelCount, result.samples.data());
	std::copy_n(samples.data() + reading.startIndex2 * channelCount, reading.blockSize2 * channelCount,
		result.samples.data() + reading.blockSize1 * channelCount);
	readFrame += frames;
	return result;
}

int Session::openLiveInput(int channelCount)
{
	auto& s = *state;
	s.requireNoRecording();
	if (s.liveInput || s.playback || isPlaying() || channelCount < 1 || channelCount > 32)
		throw std::invalid_argument("Tracktion requires a free native input and 1 to 32 channels");
	s.openInputOnly(channelCount, true);
	auto& devices = s.engine.getDeviceManager();
	const auto actualChannels = devices.deviceManager.getAudioDeviceSetup().inputChannels.countNumberOfSetBits();
	for (auto* wave : devices.getWaveInputDevices())
	{
		if (wave->getChannels().getNumChannels() != actualChannels) continue;
		wave->setEnabled(true);
		wave->setInputGainDb(0.0f);
		wave->setMonitorMode(te::InputDevice::MonitorMode::off);
		devices.dispatchPendingUpdates();
		s.edit->getTransport().ensureContextAllocated();
		for (auto* instance : s.edit->getAllInputDevices())
			if (&instance->getInputDevice() == wave)
			{
				s.liveInput = std::make_unique<LiveInput>(actualChannels);
				instance->addConsumer(s.liveInput.get());
				return actualChannels;
			}
	}
	throw std::invalid_argument("Tracktion could not bind the selected live input channels");
}

LiveInputBlock Session::readLiveInput(int frames)
{
	auto& s = *state;
	if (!s.liveInput) throw std::invalid_argument("Tracktion did not open a live input");
	auto* device = s.engine.getDeviceManager().deviceManager.getCurrentAudioDevice();
	auto lost = device == nullptr || !device->isPlaying();
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
	lost = lost || pipeWireCapture(device) == PipeWireRoute::interrupted;
#endif
	return s.liveInput->read(frames, lost);
}
}
