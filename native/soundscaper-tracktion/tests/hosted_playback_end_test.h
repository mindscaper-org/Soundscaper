// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_test_support.h"

#include <chrono>
#include <cmath>
#include <thread>

namespace soundscaper::tracktion_backend::test
{
inline void verifyHostedAutomation(const juce::File& root)
{
	const auto source = root.getChildFile("hosted-automation.wav");
	writeFixture(source, 24'576);
	Session session(root.getChildFile("hosted-automation-project"), root.getChildFile("hosted-automation-state"), OpenMode::create, 48000);
	const auto track = readProjectSnapshot(session).tracks.front().id;
	session.insertAudio(0, track, source, 0, 0, std::nullopt);
	session.preparePlayback(128);
	const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
	while (!session.playbackReady() && std::chrono::steady_clock::now() < deadline)
		std::this_thread::sleep_for(std::chrono::milliseconds(10));
	require(session.playbackReady(), "hosted automation primes its media");
	juce::AudioBuffer<float> block(2, 128);
	juce::MidiBuffer midi;
	session.play(4096);
	require(session.processPlaybackBlock(block, midi), "prepare the existing hosted graph");
	session.stop();
	session.setAutomationPoint(1, track, TrackParameter::gainDb, std::nullopt, {0, 0.0f, 1.0f});
	session.setAutomationPoint(2, track, TrackParameter::gainDb, std::nullopt, {8192, -12.0f, 0.0f});
	session.play(0);
	for (int index = 0; index < 128; ++index)
	{
		require(session.processPlaybackBlock(block, midi), "hosted device processes the automation curve");
		if (index == 32) require(std::abs(block.getSample(0, 0) - 0.375f) < 0.001f, "hosted playback holds gain before the change");
		if (index == 96) require(std::abs(block.getSample(0, 0) - 0.0942f) < 0.001f, "hosted playback follows the edited gain curve");
	}
	session.stop();
	const auto copy = session.duplicateTrack(3, track);
	session.render(4, root.getChildFile("automation-before-undo.wav"), 0, 24'576);
	require(session.undo(4) && readProjectSnapshot(session).tracks.size() == 1, "export leaves duplicate track as the last undo action");
	session.render(5, root.getChildFile("automation-before-redo.wav"), 0, 24'576);
	require(session.redo(5) && readProjectSnapshot(session).tracks.at(1).id == copy, "export preserves the redo of the duplicate track");
}

inline void verifyHostedPlaybackEnd(const juce::File& root)
{
	constexpr int frames = 12'037;
	constexpr int blockFrames = 128;
	constexpr int afterStartupFade = 64;
	const auto source = root.getChildFile("hosted-end.wav");
	writeFixture(source, frames);
	Session session(root.getChildFile("hosted-end-project"), root.getChildFile("hosted-end-state"), OpenMode::create, 48'000);
	const auto track = readProjectSnapshot(session).tracks.front().id;
	session.insertAudio(0, track, source, 0, 0, std::nullopt);
	session.preparePlayback(blockFrames);
	const auto readyBy = std::chrono::steady_clock::now() + std::chrono::seconds(5);
	while (!session.playbackReady() && std::chrono::steady_clock::now() < readyBy)
		std::this_thread::sleep_for(std::chrono::milliseconds(10));
	require(session.playbackReady(), "hosted playback end fixture maps its source");
	juce::AudioBuffer<float> audio(2, blockFrames);
	juce::MidiBuffer midi;
	const auto next = [&]
	{
		Session::HostedPlaybackBlock block{};
		require(session.processPlaybackBlock(audio, midi, nullptr, &block), "hosted playback supplies a block");
		return block;
	};

	session.play(0);
	int consumed = 0;
	bool ended = false;
	for (auto block = 0; block <= frames / blockFrames; ++block)
	{
		const auto result = next();
		for (auto index = 0; index < result.frames; ++index)
		{
			if (consumed + index < afterStartupFade) continue;
			const auto value = consumed + index < 311 ? 0.125f : 0.375f;
			if (std::abs(audio.getSample(0, index) - value) >= 1.0f / 32768
			    || std::abs(audio.getSample(1, index) + value / 2) >= 1.0f / 32768)
				throw std::runtime_error("Hosted playback sample " + std::to_string(consumed + index) + " has left "
				                         + std::to_string(audio.getSample(0, index)) + " instead of " + std::to_string(value));
		}
		consumed += result.frames;
		if (result.endsPlayback)
		{
			require(result.frames == frames % blockFrames, "hosted playback emits the final partial callback");
			require(audio.getMagnitude(result.frames, blockFrames - result.frames) == 0.0f, "the final callback clears its unused samples");
			ended = true;
			break;
		}
	}
	require(ended && consumed == frames && session.isPlaying(), "the native transport stays active while the host drains its final audio");
	const auto afterTail = next();
	require(afterTail.endsPlayback && afterTail.frames == 0, "the producer can never append a second tail");
	session.completeHostedPlayback();
	require(!session.isPlaying() && session.playbackPosition() == frames, "completion stops at the exact clip end");

	session.play(frames);
	const auto restarted = next();
	require(!restarted.endsPlayback && std::abs(audio.getSample(0, afterStartupFade) - 0.125f) < 1.0f / 32768,
	        "playing again at EOF restarts from zero");
	session.seek(frames - 25);
	const auto shortRun = next();
	require(shortRun.endsPlayback && shortRun.frames == 25, "active seek uses the new graph clock for EOF");
	session.seek(0);
	session.completeHostedPlayback();
	require(session.isPlaying() && !next().endsPlayback, "an active seek supersedes a pending completion");

	session.insertAudio(1, track, source, frames, 0, 128);
	session.seek(frames - 25);
	require(!next().endsPlayback, "a timeline extension before the terminal block extends playback");
	const auto extended = next();
	require(extended.endsPlayback && extended.frames == 25, "the active run has the updated clip boundary");
	session.insertAudio(2, track, source, frames + 128, 0, 128);
	session.completeHostedPlayback();
	require(!session.isPlaying() && session.playbackPosition() == frames + 128,
	        "a timeline edit during output drain keeps the tail that the existing run already produced");
	session.play(session.playbackPosition());
	const auto appended = next();
	require(appended.endsPlayback && appended.frames == blockFrames, "the next play starts from the prior endpoint in the extended timeline");
	session.completeHostedPlayback();

	session.setLoop(true, 0, frames + 512);
	session.play(0);
	for (auto block = 0; block < frames / blockFrames + 8; ++block)
		require(!next().endsPlayback, "an explicit loop includes silence beyond clip end without finishing");
	session.completeHostedPlayback();
	require(session.isPlaying(), "an explicit loop ignores hosted completion");
	session.stop();

	constexpr int selectionStart = 1025, selectionEnd = 2043;
	session.setLoop(true, 800, 1000);
	session.play(selectionStart, false, selectionEnd);
	consumed = 0;
	ended = false;
	for (auto block = 0; block <= (selectionEnd - selectionStart) / blockFrames; ++block)
	{
		const auto result = next();
		for (auto index = 0; index < result.frames; ++index)
			if (consumed + index >= afterStartupFade)
				require(std::abs(audio.getSample(0, index) - 0.375f) < 0.001f, "the selection plays audio from its start");
		consumed += result.frames;
		if (result.endsPlayback)
		{
			require(audio.getMagnitude(result.frames, blockFrames - result.frames) == 0.0f, "samples beyond the selection are silent");
			ended = true;
			break;
		}
	}
	require(ended && consumed == selectionEnd - selectionStart, "selection playback emits exactly the selected frames");
	session.completeHostedPlayback();
	require(!session.isPlaying() && session.playbackPosition() == selectionEnd, "selection playback stops on its right edge");
	require(session.hasShortPlaybackLoop(), "selection playback preserves an existing short loop");

	constexpr int spectralEnd = 7'001;
	session.play(selectionStart, false, spectralEnd, PlaybackBand{1'000.25, 4'000.5});
	consumed = 0;
	while (true)
	{
		const auto result = next();
		require(result.frames > 0, "spectral playback supplies audio until its selection boundary");
		if (consumed >= 2048)
			require(audio.getMagnitude(0, blockFrames) < 0.001f, "spectral playback rejects a steady out-of-band signal");
		consumed += result.frames;
		if (result.endsPlayback) break;
		require(consumed < spectralEnd - selectionStart, "spectral playback must finish at the selection boundary");
	}
	session.completeHostedPlayback();
	require(consumed == spectralEnd - selectionStart && session.playbackPosition() == spectralEnd,
	        "spectral playback uses the same exclusive selection end");
	require(session.hasShortPlaybackLoop() && session.revision() == 3, "audition does not change the loop or Edit history");
	session.setLoop(false, 0, frames);
	session.play(selectionStart);
	next();
	require(std::abs(audio.getSample(0, afterStartupFade) - 0.375f) < 0.001f, "ordinary playback restores full-band output");
}

inline void verifyAudioClipEnd(const juce::File& root)
{
	const auto directory = root.getChildFile("audio-end-project");
	const auto preferences = root.getChildFile("audio-end-state");
	const auto source = root.getChildFile("hosted-end.wav");
	ClipId longClip;
	{
		Session session(directory, preferences, OpenMode::create, 48'000);
		const auto track = readProjectSnapshot(session).tracks.front().id;
		require(session.mixEnd() == 0, "an empty Edit has no audio duration");
		longClip = session.insertAudio(0, track, source, 0, 0, 10'000);
		session.insertAudio(1, track, source, 2'000, 0, 128);
		require(session.mixEnd() == 10'000, "a long overlapping clip sets audio duration even when it starts earlier");
		session.save(2);
	}
	const auto file = directory.getChildFile("project.tracktionedit");
	auto xml = juce::XmlDocument::parse(file);
	require(xml != nullptr, "read the saved audio duration fixture");
	auto* markers = xml->getChildByName("MARKERTRACK");
	require(markers != nullptr, "the saved Edit contains a marker track");
	auto* marker = markers->createNewChildElement("MARKERCLIP");
	marker->setAttribute("id", "8000");
	marker->setAttribute("name", "Later marker");
	marker->setAttribute("start", 2.0);
	marker->setAttribute("length", 1.0);
	require(xml->writeTo(file), "write the marker after the final audio clip");

	Session session(directory, preferences, OpenMode::open, 0);
	const auto track = readProjectSnapshot(session).tracks.front().id;
	require(session.mixEnd() == 10'000 && session.mixEnd() == 10'000, "reopened audio duration excludes the late marker");
	session.moveClip(0, longClip, track, 500);
	require(session.mixEnd() == 10'500, "moving the longest clip extends audio duration");
	session.trim(1, longClip, 500, 2'000);
	require(session.mixEnd() == 2'128, "trimming the longest clip updates which clip ends last");
	require(session.undo(2) && session.mixEnd() == 10'500, "Undo restores the previous audio duration");
	require(session.redo(3) && session.mixEnd() == 2'128, "Redo restores the trimmed audio duration");
	session.deleteClip(4, readProjectSnapshot(session).tracks.front().clips.back().id);
	require(session.mixEnd() == 2'000, "deleting the last clip shortens audio duration");
}
}
