// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_render.h"

#include <juce_audio_basics/juce_audio_basics.h>
#include <emscripten.h>

namespace soundscaper::tracktion_backend
{
class BrowserPcmRender final : public Session::RenderPcmSink
{
public:
	explicit BrowserPcmRender(int id) : commandId(id) {}

	bool begin(int channels, double sampleRate, Frame frames) override
	{
		if (packetFrames != 0 || channels < 2 || channels > 32 || frames <= 0 || frames > peer_request::maxJsInteger)
			return false;
		packetFrames = MAIN_THREAD_EM_ASM_INT({
			return Module['tracktionBeginPcmStream']($0, $1, $2, $3);
		}, commandId, channels, sampleRate, static_cast<double>(frames));
		if (packetFrames <= 0 || packetFrames > 65536) return false;
		expectedFrames = frames;
		packet.setSize(channels, packetFrames);
		return true;
	}

	bool write(Frame offset, const juce::AudioBuffer<float>& source, int start, int frames) override
	{
		if (offset != written || packetFrames <= 0 || frames <= 0 || frames > expectedFrames - written
		    || start < 0 || frames > source.getNumSamples() - start || source.getNumChannels() != packet.getNumChannels())
			return false;
		for (int copied = 0; copied < frames;)
		{
			const auto count = std::min(packetFrames - pending, frames - copied);
			for (int channel = 0; channel < packet.getNumChannels(); ++channel)
				packet.copyFrom(channel, pending, source, channel, start + copied, count);
			pending += count;
			copied += count;
			if (pending == packetFrames && !publish()) return false;
		}
		written += frames;
		return true;
	}

	bool finish() { return expectedFrames > 0 && written == expectedFrames && (pending == 0 || publish()); }

private:
	bool publish()
	{
		const auto accepted = MAIN_THREAD_EM_ASM_INT({
			return Module['tracktionWritePcmStream'](HEAPU8, $0, $1, $2);
		}, commandId, packet.getArrayOfReadPointers(), pending);
		pending = 0;
		return accepted != 0;
	}

	const int commandId;
	juce::AudioBuffer<float> packet;
	Frame expectedFrames = 0, written = 0;
	int packetFrames = 0, pending = 0;
};

inline void renderBrowserPcm(Session& session, const juce::DynamicObject& request, int commandId)
{
	const auto [start, end, format, clipInput, playbackRate] = peer_render::read(request, "renderPcmStream", session);
	const auto revision = peer_request::boundedInteger(request, "revision");
	BrowserPcmRender sink(commandId);
	session.render(revision, {}, start, end, nullptr, nullptr, format, clipInput, playbackRate, {}, &sink);
	if (!sink.finish()) throw std::invalid_argument("Tracktion did not produce the complete PCM stream");
}
}
