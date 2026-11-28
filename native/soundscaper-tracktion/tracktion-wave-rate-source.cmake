# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_patch_tracktion_wave_rate source destination)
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
	file(CONFIGURE OUTPUT "${destination}/${wave}" CONTENT "${patched}" @ONLY)
endfunction()
