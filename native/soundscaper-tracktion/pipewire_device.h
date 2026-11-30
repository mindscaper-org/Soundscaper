// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace juce { class AudioDeviceManager; class AudioIODevice; }

namespace soundscaper::tracktion_backend
{
enum class PipeWireRoute { inactive, active, interrupted };

/** Let Tracktion attach its playback context to the stopped device clock. */
class ScopedPipeWireOutputClock final
{
public:
	explicit ScopedPipeWireOutputClock(juce::AudioDeviceManager&);
	~ScopedPipeWireOutputClock();
	ScopedPipeWireOutputClock(const ScopedPipeWireOutputClock&) = delete;
	ScopedPipeWireOutputClock& operator=(const ScopedPipeWireOutputClock&) = delete;

private:
	juce::AudioDeviceManager& manager;
};

PipeWireRoute pipeWireCapture(juce::AudioIODevice*);
PipeWireRoute pipeWireOutput(juce::AudioIODevice*);
void setPipeWirePlaybackActive(juce::AudioIODevice*, bool);
bool quiescePipeWireCapture(juce::AudioIODevice*);
}
