# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_transport source destination)
	set(playback "modules/tracktion_engine/playback")
	soundscaper_patch_tracktion_source("${source}" "${destination}" "${playback}/tracktion_TransportControl.h"
		"cefb2d47961b0e2e36151415f552af0d5b88827bbf5c3813d4d1374ac4c8b0ec"
		"    juce::CachedValue<bool> snapToTimecode, looping;"
		[=[    juce::CachedValue<bool> snapToTimecode, looping;
    std::atomic<double> soundscaperSelectionEndSeconds { -1.0 };
    std::atomic<double> soundscaperMetronomeRate { 0.0 };
    std::atomic<bool> soundscaperMetronomeEnabled { false };
    std::atomic<float> soundscaperListeningGain { 1.0f };]=])
	soundscaper_prepare_tracktion_selection_output("${source}" "${destination}" "${playback}/graph/tracktion_PlayHeadPositionNode.h")
	set(transport "${playback}/tracktion_TransportControl.cpp")
	soundscaper_read_tracktion_source("${source}" "${transport}"
		"07f46651b67377e32bd962204c27e3f1fe57e819f21cde4e65e1f884d35eb6c0" code)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-transport-loop.inc"
		"${destination}/${playback}/soundscaper_transport_loop.inc" COPYONLY)
	string(REPLACE "namespace tracktion::inline engine {"
		"#include \"soundscaper_transport_loop.inc\"\n\nnamespace tracktion::inline engine {" code "${code}")

	# Preserve an explicitly chosen recording start sample even within the first 5 ms.
	string(REPLACE [=[
                else
                {
                    if (abs (transportState->startTime) < 0.005s)
                        transportState->startTime = 0s;
                }
]=] "" code "${code}")

	# The application admits short-loop playback only on explicit request.
	# Use the effective loop state for the graph without rewriting the Edit's marks.
	string(REPLACE [=[
        if (looping)
        {
            const auto cursorPos = position.get();]=] [=[
        const auto loopPlayback = soundscaperPlaybackLoops (*this);
        if (loopPlayback)
        {
            const auto cursorPos = position.get();]=] code "${code}")
	string(REPLACE [=[
            if (transportState->endTime < transportState->startTime + 0.01s)
            {
                engine.getUIBehaviour().showWarningMessage (TRANS("Can't play in loop mode unless the in/out markers are further apart"));
                return;
            }
]=] "" code "${code}")
	string(REPLACE "playHeadWrapper->play ({ transportState->startTime, transportState->endTime }, looping);"
		"playHeadWrapper->play ({ transportState->startTime, transportState->endTime }, loopPlayback);" code "${code}")
	string(REPLACE "        if (looping)\n        {\n            auto lr = getLoopRange();"
		"        if (soundscaperPlaybackLoops (*this))\n        {\n            auto lr = getLoopRange();" code "${code}")
	string(REPLACE "    if (isPlaying() && looping)"
		"    if (isPlaying() && soundscaperPlaybackLoops (*this))" code "${code}")
	string(REPLACE "        if (! looping || isPlaying())"
		"        if (! soundscaperPlaybackLoops (*this) || isPlaying())" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${transport}" CONTENT "${code}" @ONLY)
endfunction()

function(soundscaper_prepare_tracktion_selection_output source destination node)
	soundscaper_read_tracktion_source("${source}" "${node}"
		"33bfe55182e46d6bd25ca9d43b72ff670988b5410869b289f41e822a7bc88d33" code)
	string(REPLACE "std::atomic<double>& playHeadTimeToUpdate)"
		"std::atomic<double>& playHeadTimeToUpdate, const TransportControl& transportToUse)" code "${code}")
	string(REPLACE "playHeadTime (playHeadTimeToUpdate)"
		"playHeadTime (playHeadTimeToUpdate), transport (transportToUse)" code "${code}")
	string(REPLACE "AllocateAudioBuffer::no" "AllocateAudioBuffer::yes" code "${code}")
	string(REPLACE "    std::atomic<double>& playHeadTime;"
		"    std::atomic<double>& playHeadTime;\n    const TransportControl& transport;" code "${code}")
	string(REPLACE "        setAudioOutput (input.get(), sourceBuffers.audio);" [=[        auto output = pc.buffers.audio;
        const auto frames = output.getNumFrames();
        auto retained = frames;
        const auto seconds = transport.soundscaperSelectionEndSeconds.load (std::memory_order_relaxed);
        if (seconds >= 0.0 && getPlayHead().isPlaying())
        {
            const auto end = tracktion::graph::timeToSample (seconds, getSampleRate());
            const auto first = getPlayHead().referenceSamplePositionToTimelinePosition (pc.referenceSampleRange.getStart())
                             - latencyNumSamples;
            retained = static_cast<choc::buffer::FrameCount> (std::clamp<int64_t> (end - first, 0, frames));
        }
        const auto gain = transport.soundscaperListeningGain.load (std::memory_order_relaxed);
        if (gain == 1.0f && retained == frames)
            setAudioOutput (input.get(), sourceBuffers.audio);
        else if (gain == 0.0f)
            output.clear();
        else
        {
            auto audible = output.getFrameRange ({ 0, retained });
            copy (audible, sourceBuffers.audio.getFrameRange ({ 0, retained }));
            if (gain != 1.0f) applyGain (audible, gain);
            output.getFrameRange ({ retained, frames }).clear();
        }]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${node}" CONTENT "${code}" @ONLY)
endfunction()
