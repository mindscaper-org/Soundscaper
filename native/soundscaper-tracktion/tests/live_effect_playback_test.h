// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_test_support.h"

#include <chrono>
#include <thread>

namespace soundscaper::tracktion_backend::test
{
class PlaybackGainHost : public OfflineEffectHost
{
public:
	const OfflineEffectIdentity identity{"clap", "org.soundscaper.fixture.playback-gain", std::string(64, 'a'), std::string(64, 'b')};
	int calls = 0;
	bool failed = false;

	std::unique_ptr<OfflineEffectInstance> openStereo(const OfflineEffectIdentity& incoming, int rate, int frames) override
	{
		require(incoming == identity && rate == 48000 && frames == 128, "live playback opens the exact isolated effect at the device rate");
		return std::make_unique<Processor>(*this);
	}

private:
	struct Processor : OfflineEffectInstance
	{
		explicit Processor(PlaybackGainHost& owner) : host(owner) {}
		int latencyFrames() const override { return 0; }
		bool process(std::span<float> left, std::span<float> right) override
		{
			++host.calls;
			for (auto& sample : left) sample *= 2.0f;
			for (auto& sample : right) sample *= 2.0f;
			return !host.failed;
		}
		PlaybackGainHost& host;
	};
};

inline void verifyLiveEffectPlayback(const juce::File& root)
{
	const auto project = root.getChildFile("live-effect-project");
	const auto runtime = root.getChildFile("live-effect-runtime");
	const auto source = root.getChildFile("live-effect-source.wav");
	writeFixture(source, 24'576);
	PlaybackGainHost host;
	{
		Session session(project, runtime, OpenMode::create, 48000);
		const auto track = readProjectSnapshot(session).tracks.front().id;
		session.insertAudio(0, track, source, 0, 0, std::nullopt);
		session.insertOfflineEffect(1, track, host.identity);
		session.save(2);
	}
	Session session(project, runtime, OpenMode::open, 0);
	session.preparePlayback(128);
	const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
	while (!session.playbackReady() && std::chrono::steady_clock::now() < deadline)
		std::this_thread::sleep_for(std::chrono::milliseconds(10));
	require(session.playbackReady(), "live effect playback primes the source media");
	bool rejected = false;
	try { session.play(0); }
	catch (const std::invalid_argument&) { rejected = true; }
	require(rejected, "live playback requires an admitted effect binding");
	require(session.preparePlaybackEffects(host), "prepare the hosted graph with its isolated effect");
	session.play(4096);
	juce::AudioBuffer<float> block(2, 128);
	juce::MidiBuffer midi;
	for (int index = 0; index < 16; ++index)
	{
		const auto calls = host.calls;
		require(session.processPlaybackBlock(block, midi), "live graph processes its device block");
		require(host.calls == calls, "the graph callback does not call the isolated process");
		session.servicePlaybackEffects();
	}
	require(host.calls >= 15 && std::abs(block.getSample(0, 64) - 0.75f) < 0.0001f,
		"the app hears the buffered effect returned to the Tracktion graph");
	session.seek(0);
	int framesFromStart = 0;
	for (int index = 0; index < 16; ++index)
	{
		require(session.processPlaybackBlock(block, midi), "live graph resumes at the new position");
		if (index < 4) require(block.getMagnitude(0, 128) < 0.0001f, "the new position drops wet PCM queued before the seek");
		for (int frame = 0; frame < block.getNumSamples(); ++frame)
			if (std::abs(block.getSample(0, frame) - 0.25f) < 0.0001f) ++framesFromStart;
		session.servicePlaybackEffects();
	}
	require(framesFromStart >= 128, "the live effect renders the source at the sought position");
	host.failed = true;
	require(session.processPlaybackBlock(block, midi), "the graph enqueues input before the host refusal");
	rejected = false;
	try { session.servicePlaybackEffects(); }
	catch (const std::invalid_argument&) { rejected = true; }
	require(rejected && !session.isPlaying(), "host loss stops Tracktion playback");
}
}
