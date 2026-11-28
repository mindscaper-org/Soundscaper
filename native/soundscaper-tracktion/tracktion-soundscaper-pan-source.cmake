# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_pan source destination)
	set(directory "modules/tracktion_engine/plugins/internal")
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-soundscaper-pan.inc"
		"${destination}/${directory}/soundscaper_pan.inc" COPYONLY)
	set(relative "${directory}/tracktion_VolumeAndPan.h")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"e733f0b64716a5b09f819c88e7af1f92b92bf4560b22e90b7337db25425377c8" code)
	string(REPLACE "return numInputs;" "return soundscaperPanChannels == 1 ? std::max (2, numInputs) : numInputs;" code "${code}")
	string(REPLACE "    void setSmoothedValueTargets (TimePosition, bool);" [=[
    const int soundscaperPanChannels;
    juce::SmoothedValue<float> rightIntoLeft, leftIntoRight;
    void setSoundscaperPanTargets (float);
    void applySoundscaperPan (juce::AudioBuffer<float>&, int, int);
    void setSmoothedValueTargets (TimePosition, bool);]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)

	set(relative "${directory}/tracktion_VolumeAndPan.cpp")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"447d2fe4a02d3663bb068a1f13b5a375df856f4f5a95422174f52afdb9751844" code)
	string(REPLACE "      isMasterVolume (isMasterVolumeNode)" [=[
      isMasterVolume (isMasterVolumeNode),
      soundscaperPanChannels (static_cast<int> (state.getProperty ("soundscaperPanChannels", 0)))]=] code "${code}")
	string(REPLACE "    smoothedGain.reset (info.sampleRate, smoothingRampTimeSeconds);" [=[
    smoothedGain.reset (info.sampleRate, smoothingRampTimeSeconds);
    rightIntoLeft.reset (info.sampleRate, smoothingRampTimeSeconds);
    leftIntoRight.reset (info.sampleRate, smoothingRampTimeSeconds);]=] code "${code}")
	string(REPLACE "void VolumeAndPanPlugin::setSmoothedValueTargets" [=[
#include "soundscaper_pan.inc"

void VolumeAndPanPlugin::setSmoothedValueTargets]=] code "${code}")
	string(REPLACE "    auto sliderPos = getSliderPos() + getVCAPosDelta (time);" [=[
    auto sliderPos = getSliderPos() + getVCAPosDelta (time);
    if (soundscaperPanChannels == 1 || soundscaperPanChannels == 2)
    {
        setSoundscaperPanTargets (sliderPos);
        return;
    }]=] code "${code}")
	string(REPLACE [=[
            smoothedGainL.applyGain (buffer->getWritePointer (0, fc.bufferStartSample), fc.bufferNumSamples);

            if (numChansIn > 1)]=] [=[
            if (numChansIn >= 2 && (soundscaperPanChannels == 1 || soundscaperPanChannels == 2))
                applySoundscaperPan (*buffer, fc.bufferStartSample, fc.bufferNumSamples);
            else
            {
                smoothedGainL.applyGain (buffer->getWritePointer (0, fc.bufferStartSample), fc.bufferNumSamples);

                if (numChansIn > 1)]=] code "${code}")
	string(REPLACE [=[
        }

        if (applyToMidi && fc.bufferForMidiMessages != nullptr)]=] [=[
            }
        }

        if (applyToMidi && fc.bufferForMidiMessages != nullptr)]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)
endfunction()
