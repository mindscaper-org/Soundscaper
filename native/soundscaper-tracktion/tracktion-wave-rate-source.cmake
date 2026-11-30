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
	file(CONFIGURE OUTPUT "${destination}/${wave}" CONTENT "${code}" @ONLY)
endfunction()

function(soundscaper_patch_tracktion_wave_rate_graph source output)
	string(REPLACE [=[    if (clip.canUseProxy())
    {
        assert (role != ClipRole::launcher);]=] [=[    // The physical or hosted device can run below the Edit's clock.
    // Use Tracktion's band-limited reader for plain decimating WAVE clips.
    const bool filterDownsampling = (bool) clip.state.getProperty ("soundscaperFilterDownsampling", false)
        && role != ClipRole::launcher && ! clip.isLooping() && ! clip.getWarpTime() && ! clip.usesTimeStretchedProxy()
        && playFile.getInfo().sampleRate * clip.getSpeedRatio() > params.sampleRate;

    if (clip.canUseProxy() && ! filterDownsampling)
    {
        assert (role != ClipRole::launcher);]=] code "${source}")
	string(REPLACE [=[                                               clip.getResamplingQuality(),
                                               speedFadeDesc, std::move (editTempoPosition),]=] [=[                                               filterDownsampling ? ResamplingQuality::sincMedium : clip.getResamplingQuality(),
                                               speedFadeDesc, std::move (editTempoPosition),]=] configured "${code}")
	if(code STREQUAL source OR configured STREQUAL code)
		message(FATAL_ERROR "Requalify the Tracktion playback-rate graph")
	endif()
	set(${output} "${configured}" PARENT_SCOPE)
endfunction()
