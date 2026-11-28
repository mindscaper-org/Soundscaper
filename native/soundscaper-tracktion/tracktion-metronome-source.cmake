# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_metronome source destination)
	set(node "modules/tracktion_engine/playback/graph/tracktion_ClickNode")
	soundscaper_patch_tracktion_source("${source}" "${destination}" "${node}.h"
		"cfca43d540e922c63be15bddb94fc1f9db1cc5c9f199bd3bc96dde86ae030613"
		"    void processBlock (choc::buffer::ChannelArrayView<float>*, MidiMessageArray*, TimeRange);\n\nprivate:" [=[    void processBlock (choc::buffer::ChannelArrayView<float>*, MidiMessageArray*, TimeRange);
    void processSoundscaperBlock (choc::buffer::ChannelArrayView<float>, juce::Range<int64_t>, double rate);
    void resetSoundscaperClicks() noexcept { previousClickBlockEnd.reset(); }

private:
    std::array<juce::AudioBuffer<float>, 3> soundscaperClicks;
    std::optional<int64_t> previousClickBlockEnd;
    int64_t firstAudibleClickFrame = 0;
    void prepareSoundscaperClicks();
]=])
	soundscaper_read_tracktion_source("${source}" "${node}.cpp"
		"487e4ef7c67ab8ee3dd5d6dcd27266087306bd4c5adf735b74cceab3e08a7921" code)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-metronome.inc"
		"${destination}/modules/tracktion_engine/playback/graph/soundscaper_metronome.inc" COPYONLY)
	string(REPLACE "void ClickGenerator::processBlock ("
		"#include \"soundscaper_metronome.inc\"\n\nvoid ClickGenerator::processBlock (" code "${code}")
	string(REPLACE "    tempoPosition.set (startTime);"
		"    if (! midi) prepareSoundscaperClicks();\n    tempoPosition.set (startTime);" code "${code}")
	string(REPLACE [=[    if (playHead.isUserDragging() || ! playHead.isPlaying())
        return;

    const auto splitTimelinePosition = referenceSampleRangeToSplitTimelineRange (playHead, pc.referenceSampleRange);]=] [=[    if (playHead.isUserDragging() || ! playHead.isPlaying())
    {
        clickGenerator.resetSoundscaperClicks();
        return;
    }

    const auto splitTimelinePosition = referenceSampleRangeToSplitTimelineRange (playHead, pc.referenceSampleRange);
    const auto& transport = edit.getTransport();
    const auto rate = transport.soundscaperMetronomeRate.load (std::memory_order_acquire);
    if (! generateMidi && rate > 0.0)
    {
        if (transport.soundscaperMetronomeEnabled.load (std::memory_order_relaxed))
        {
            const auto firstLength = static_cast<choc::buffer::FrameCount> (splitTimelinePosition.timelineRange1.getLength());
            clickGenerator.processSoundscaperBlock (pc.buffers.audio.getFrameRange ({ 0, firstLength }),
                                                    splitTimelinePosition.timelineRange1, rate);
            if (splitTimelinePosition.isSplit)
                clickGenerator.processSoundscaperBlock (pc.buffers.audio.getFrameRange ({ firstLength, pc.buffers.audio.getNumFrames() }),
                                                        splitTimelinePosition.timelineRange2, rate);
        }
        else
            clickGenerator.resetSoundscaperClicks();
        return;
    }]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${node}.cpp" CONTENT "${code}" @ONLY)
endfunction()
