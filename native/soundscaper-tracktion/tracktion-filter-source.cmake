# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_filters source destination)
	set(directory "modules/tracktion_engine/plugins/effects")
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/dsp/filter.h"
		"${destination}/${directory}/soundscaper_filter.h" COPYONLY)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-soundscaper-filter.inc"
		"${destination}/${directory}/soundscaper_filter.inc" COPYONLY)
	set(relative "${directory}/tracktion_LowPass.h")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"b892ed72858fa2403405a418a145266564093ebfa4a948052adf9c51f2139ec6" code)
	string(REPLACE "namespace tracktion::inline engine {" [=[namespace tracktion::inline engine {

#include "soundscaper_filter.h"]=] code "${code}")
	string(REPLACE "    void deinitialise() override;" [=[
    void deinitialise() override;
    void setSoundscaperFilterPreview (bool quality, std::optional<float>) noexcept;]=] code "${code}")
	string(REPLACE "return juce::jmin (numInputChannels, 2);" [=[
return juce::jmin (numInputChannels, static_cast<int> (state.getProperty ("soundscaperFilterShape", 0)) > 0
       ? SoundscaperFilterState::maxChannels : 2);]=] code "${code}")
	string(REPLACE "    juce::IIRFilter filter[2];" [=[
    juce::IIRFilter filter[2];
    bool useSoundscaperFilter = false;
    SoundscaperFilterState soundscaperFilter {};
    std::vector<SoundscaperFaderPoint> soundscaperFrequency, soundscaperQuality;
    std::atomic<float> soundscaperFrequencyPreview {-1.0f}, soundscaperQualityPreview {-1.0f};
    bool prepareSoundscaperFilter (double);
    void applySoundscaperFilter (const PluginRenderContext&);]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)

	set(relative "${directory}/tracktion_LowPass.cpp")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"2bfc1250c79a5e55a96ad559cc2d2c3b815602340d6092d9b976e44407d26676" code)
	string(REPLACE "namespace tracktion::inline engine {" [=[namespace tracktion::inline engine {

#include "soundscaper_filter.inc"]=] code "${code}")
	string(REPLACE "    sampleRate = info.sampleRate;" [=[
    sampleRate = info.sampleRate;
    useSoundscaperFilter = prepareSoundscaperFilter (sampleRate);
    if (useSoundscaperFilter)
        return;]=] code "${code}")
	string(REPLACE "        updateFilters();" [=[
        if (useSoundscaperFilter)
        {
            applySoundscaperFilter (fc);
            return;
        }

        updateFilters();]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)
endfunction()
