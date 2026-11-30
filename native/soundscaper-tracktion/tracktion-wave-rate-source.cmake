# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_patch_tracktion_wave_rate source destination)
	set(graph "modules/tracktion_engine/playback/graph")
	set(header "${graph}/tracktion_WaveNode.h")
	soundscaper_read_tracktion_source("${source}" "${header}"
		"4766445459a6005b5a04500374f3ad64912be46bf8ec2901afd98647642cd579" code)
	string(REPLACE "    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (WaveNode)"
		[=[    struct SoundscaperWarpPoint { double time, sourceFrame; };
    std::vector<SoundscaperWarpPoint> soundscaperWarp;
    int64_t soundscaperWarpSourceLength = 0;
    bool soundscaperBandLimitedWarp = false;
    bool soundscaperClipLoop = false;
    bool soundscaperLoopProxy = false;
    void processSoundscaperWarp (ProcessContext&, juce::Range<int64_t>);
    void processSoundscaperLoop (ProcessContext&, juce::Range<int64_t>, double step);

public:
    void setSoundscaperWarp (const juce::ValueTree&);

private:
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (WaveNode)]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${header}" CONTENT "${code}" @ONLY)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-varispeed-warp.inc"
		"${destination}/${graph}/soundscaper_varispeed_warp.inc" COPYONLY)
	set(wave "modules/tracktion_engine/playback/graph/tracktion_WaveNode.cpp")
	soundscaper_read_tracktion_source("${source}" "${wave}"
		"1b92d35da33ca2495f3a2627f4a985c54c651285370e63f036491de953cdd980" code)
	string(REPLACE [=[
    auto ratio = numFileSamples / (double) numFrames;

    if (ratio <= 0.0)
        return;
]=] [=[
    auto ratio = numFileSamples / (double) numFrames;

    if (ratio <= 0.0)
        return;

    // At unity clip speed an integer advance lands on an exact source sample.
    // A stateful interpolator otherwise uses a different phase after priming.
    const bool integerDownsample = originalSpeedRatio == 1.0 && ratio > 1.0
        && ratio == std::floor (ratio) && audioFileSampleRate == outputSampleRate * ratio;
]=] configured "${code}")
	if(configured STREQUAL code)
		message(FATAL_ERROR "Requalify the Tracktion wave rate calculation")
	endif()
	string(REPLACE [=[
            if (std::exchange (state.resamplerNeedsPriming, false))
            {
                float discarded[resamplerLatency];
                state.resampler.process (1.0, src, discarded, resamplerLatency);
            }

            state.resampler.processAdding (ratio, src + resamplerLatency, dest, (int) numFrames, gains[channel & 1]);
]=] [=[
            if (integerDownsample)
            {
                if (! state.resamplerNeedsPriming)
                {
                    state.resampler.reset();
                    state.resamplerNeedsPriming = true;
                }

                const auto stride = (size_t) ratio;
                const auto gain = gains[channel & 1];
                for (uint32_t frame = 0; frame < numFrames; ++frame)
                    dest[frame] += src[frame * stride] * gain;
            }
            else
            {
                if (std::exchange (state.resamplerNeedsPriming, false))
                {
                    float discarded[resamplerLatency];
                    state.resampler.process (1.0, src, discarded, resamplerLatency);
                }

                state.resampler.processAdding (ratio, src + resamplerLatency, dest, (int) numFrames, gains[channel & 1]);
            }
]=] patched "${configured}")
	if(patched STREQUAL configured)
		message(FATAL_ERROR "Requalify the Tracktion wave resampling loop")
	endif()
	string(REPLACE "void WaveNode::processSection (ProcessContext& pc, juce::Range<int64_t> timelineRange)"
		"#include \"soundscaper_varispeed_warp.inc\"\n\nvoid WaveNode::processSection (ProcessContext& pc, juce::Range<int64_t> timelineRange)"
		code "${patched}")
	string(REPLACE "    const auto fileStart       = editTimeToFileSample (sectionEditTime.getStart());"
		[=[    if (! soundscaperWarp.empty())
    {
        processSoundscaperWarp (pc, timelineRange);
        return;
    }

    if (soundscaperClipLoop && ! loopSection.isEmpty())
    {
        const auto step = originalSpeedRatio * audioFileSampleRate / outputSampleRate;
        if (soundscaperLoopProxy || step != 1.0 || loopSection.getLength().inSeconds() * audioFileSampleRate < 1.5)
        {
            processSoundscaperLoop (pc, timelineRange, step);
            return;
        }
    }

    const auto fileStart       = editTimeToFileSample (sectionEditTime.getStart());]=] code "${code}")
	string(REPLACE [=[        choc::buffer::copy (destBuffer, interleavedOutputScratchBuffer.getStart (numFramesToDo));
        readPosition += numFramesToDo;]=] [=[        choc::buffer::copy (destBuffer, interleavedOutputScratchBuffer.getStart (numFramesToDo));
        // Keep the seek cursor in clip time so continuous playback can retain the filter history.
        readPosition += numFramesToDo * speedRatio;]=] configured "${code}")
	if(configured STREQUAL code)
		message(FATAL_ERROR "Requalify the Tracktion sinc resampler cursor")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${wave}" CONTENT "${configured}" @ONLY)
endfunction()

function(soundscaper_patch_tracktion_wave_rate_graph source output)
	string(REPLACE [=[    if (clip.canUseProxy())
    {
        assert (role != ClipRole::launcher);]=] [=[    // The physical or hosted device can run below the Edit's clock.
    // Use Tracktion's band-limited reader for plain decimating WAVE clips.
    const bool canFilterDownsampling = (bool) clip.state.getProperty ("soundscaperFilterDownsampling", false)
        && role != ClipRole::launcher && ! clip.getWarpTime() && ! clip.usesTimeStretchedProxy();
    const auto fileRate = canFilterDownsampling ? playFile.getInfo().sampleRate : 0.0;
    const bool filterDownsampling = fileRate * clip.getSpeedRatio() > params.sampleRate
        && (! clip.isLooping() || fileRate > params.sampleRate);

    if (clip.canUseProxy() && ! filterDownsampling)
    {
        assert (role != ClipRole::launcher);]=] code "${source}")
	string(REPLACE [=[            node = makeNode<WaveNodeRealTime> (playFile,
                                               toTime (clipTimeRangeToUse, clip.edit.tempoSequence),
                                               clip.getPosition().getOffset(),
                                               clip.getLoopRange(),]=] [=[            const auto loopRange = clip.getLoopRange();
            // The realtime reader scales a loop around its origin. The authored
            // loop start is on the clip clock and needs converting to the file clock too.
            const auto originShift = TimeDuration::fromSeconds (loopRange.getStart().inSeconds() * (clip.getSpeedRatio() - 1.0));
            node = makeNode<WaveNodeRealTime> (playFile,
                                               toTime (clipTimeRangeToUse, clip.edit.tempoSequence),
                                               clip.getPosition().getOffset(),
                                               filterDownsampling ? loopRange + originShift : loopRange,]=] withLoop "${code}")
	string(REPLACE [=[                                               clip.getResamplingQuality(),
                                               speedFadeDesc, std::move (editTempoPosition),]=] [=[                                               filterDownsampling ? ResamplingQuality::sincMedium : clip.getResamplingQuality(),
                                               speedFadeDesc, std::move (editTempoPosition),]=] configured "${withLoop}")
	if(code STREQUAL source OR withLoop STREQUAL code OR configured STREQUAL withLoop)
		message(FATAL_ERROR "Requalify the Tracktion playback-rate graph")
	endif()
	set(${output} "${configured}" PARENT_SCOPE)
endfunction()
