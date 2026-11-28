# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_delay source destination)
	set(directory "modules/tracktion_engine/plugins/effects")
	soundscaper_patch_tracktion_source("${source}" "${destination}" "${directory}/tracktion_Delay.h"
		"91a15d41f1bab72f6c78a6ad0fa2a2e84c3811047a87ce42557d79ec78d87408"
		"    DelayBufferBase delayBuffer;"
		"    DelayBufferBase delayBuffer;\n    int soundscaperDelayFrames = 0;\n    double soundscaperDelayFeedback = 0.0;")
	set(relative "${directory}/tracktion_Delay.cpp")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"3b4c758b298fdfd9d43934cc0db5b72376ca33ef7d05722e4b82503d49a16fa1" code)

	# Converted Soundscaper delays use rounded sample offsets and linear wet/dry
	# gains. Reuse the Tracktion plugin's buffer, reset and feedback processing.
	string(REPLACE [=[    const int lengthInSamples = (int) (lengthMs * info.sampleRate / 1000.0);]=] [=[
    const auto seconds = static_cast<double> (state.getProperty ("soundscaperDelaySeconds", -1.0));
    soundscaperDelayFrames = std::isfinite (seconds) && seconds >= 0.0
        ? std::max (1, static_cast<int> (std::lround (std::min (seconds, 5.0) * info.sampleRate))) : 0;
    const auto feedback = static_cast<double> (state.getProperty ("soundscaperDelayFeedback", 0.0));
    soundscaperDelayFeedback = std::isfinite (feedback) ? std::clamp (feedback, 0.0, 0.95) : 0.0;
    const int lengthInSamples = soundscaperDelayFrames > 0 ? soundscaperDelayFrames
        : (int) (lengthMs * info.sampleRate / 1000.0);]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion Soundscaper delay initialisation patch no longer matches")
	endif()
	set(code "${patched}")

	string(REPLACE [=[    const int lengthInSamples = (int) (lengthMs * sampleRate / 1000.0);]=] [=[
    const int lengthInSamples = soundscaperDelayFrames > 0 ? soundscaperDelayFrames
        : (int) (lengthMs * sampleRate / 1000.0);
    const auto soundscaperMix = static_cast<double> (mixProportion->getCurrentValue());]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion Soundscaper delay length patch no longer matches")
	endif()
	set(code "${patched}")

	string(REPLACE [=[            d[i] = wetDry.gain2 * in + wetDry.gain1 * *b;
            in += *b * feedbackGain;]=] [=[
            if (soundscaperDelayFrames > 0)
            {
                d[i] = static_cast<float> (in * (1.0 - soundscaperMix) + *b * soundscaperMix);
                in = static_cast<float> (in + *b * soundscaperDelayFeedback);
            }
            else
            {
                d[i] = wetDry.gain2 * in + wetDry.gain1 * *b;
                in += *b * feedbackGain;
            }]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion Soundscaper delay mix patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${patched}" @ONLY)
endfunction()
