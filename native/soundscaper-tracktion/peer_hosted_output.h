// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_reply.h"
#include "peer_request.h"
#include "session.h"

#include <juce_audio_basics/juce_audio_basics.h>
#include <stdexcept>

namespace soundscaper::tracktion_backend::peer_hosted_output
{
constexpr int blockFrames = 128;

inline juce::var read(Session& session, const juce::DynamicObject& request)
{
	peer_request::requireFields(request, {"blocks"});
	const auto blocks = peer_request::boundedInteger(request, "blocks");
	if (blocks < 1 || blocks > 16 || !session.isPlaying() || session.isRecording())
		throw std::invalid_argument("Start Tracktion hosted playback before reading its audio");
	juce::AudioBuffer<float> output(2, blockFrames);
	juce::MidiBuffer midi;
	juce::MemoryBlock samples;
	int frames = 0;
	bool ended = false;
	for (int i = 0; i < blocks && !ended; ++i)
	{
		Session::HostedPlaybackBlock result{};
		midi.clear();
		if (!session.processPlaybackBlock(output, midi, nullptr, &result))
			throw std::invalid_argument("The Tracktion session uses a system audio device");
		if (result.frames != 0)
			for (int channel = 0; channel < 2; ++channel)
				samples.append(output.getReadPointer(channel), blockFrames * sizeof(float));
		frames += result.frames;
		ended = result.endsPlayback;
		session.servicePlaybackEffects();
	}
	return peer_reply::record({{"frames", frames}, {"ended", ended}, {"pcm", juce::Base64::toBase64(samples.getData(), samples.getSize())}});
}
}
