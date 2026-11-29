# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_delay source destination)
	set(directory "modules/tracktion_engine/plugins/effects")
	set(header "${directory}/tracktion_Delay.h")
	soundscaper_read_tracktion_source("${source}" "${header}"
		"91a15d41f1bab72f6c78a6ad0fa2a2e84c3811047a87ce42557d79ec78d87408" code)
	string(REPLACE "return juce::jmin (numInputChannels, 2);" "return juce::jmin (numInputChannels, soundscaperDelayChannels());" code "${code}")
	string(REPLACE "    void reset() override;" [=[
    void reset() override;
    bool setSoundscaperEchoDecay (double value)
    {
        if (! static_cast<bool> (state.getProperty ("soundscaperEcho", false)))
            return false;
        state.setProperty ("soundscaperDelayFeedback", value, nullptr);
        soundscaperEchoDecay.store (value, std::memory_order_relaxed);
        return true;
    }]=] code "${code}")
	string(REPLACE "    DelayBufferBase delayBuffer;" [=[
    DelayBufferBase delayBuffer;
    juce::AudioBuffer<float> soundscaperExtraDelay;
    int soundscaperDelayFrames = 0;
    double soundscaperDelayFeedback = 0.0;
    bool soundscaperEcho = false;
    int soundscaperEchoFramesWritten = 0;
    std::atomic<double> soundscaperEchoDecay { 0.0 };

    int soundscaperDelayChannels() const
    {
        return state.hasProperty ("soundscaperDelaySeconds")
            ? std::clamp (static_cast<int> (state.getProperty ("soundscaperDelayChannels", 2)), 2, 32) : 2;
    }]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${header}" CONTENT "${code}" @ONLY)
	set(relative "${directory}/tracktion_Delay.cpp")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"3b4c758b298fdfd9d43934cc0db5b72376ca33ef7d05722e4b82503d49a16fa1" code)

	# Converted Soundscaper delays use rounded sample offsets and linear wet/dry
	# gains. Reuse the Tracktion plugin's buffer, reset and feedback processing.
	string(REPLACE [=[    const int lengthInSamples = (int) (lengthMs * info.sampleRate / 1000.0);]=] [=[
    const auto seconds = static_cast<double> (state.getProperty ("soundscaperDelaySeconds", -1.0));
    soundscaperEcho = state.getProperty ("soundscaperEcho", false);
    soundscaperEchoFramesWritten = 0;
    soundscaperDelayFrames = std::isfinite (seconds) && seconds >= 0.0
        ? std::max (1, soundscaperEcho ? static_cast<int> (std::min (seconds, 10.0) * info.sampleRate)
            : static_cast<int> (std::lround (std::min (seconds, 5.0) * info.sampleRate))) : 0;
    const auto feedback = static_cast<double> (state.getProperty ("soundscaperDelayFeedback", 0.0));
    soundscaperDelayFeedback = std::isfinite (feedback) ? std::clamp (feedback, 0.0, soundscaperEcho ? 0.999 : 0.95) : 0.0;
    soundscaperEchoDecay.store (soundscaperDelayFeedback, std::memory_order_relaxed);
    const int lengthInSamples = soundscaperDelayFrames > 0 ? soundscaperDelayFrames
        : (int) (lengthMs * info.sampleRate / 1000.0);]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion Soundscaper delay initialisation patch no longer matches")
	endif()
	set(code "${patched}")
	string(REPLACE [=[
    delayBuffer.ensureMaxBufferSize (lengthInSamples);
    delayBuffer.clearBuffer();
]=] [=[
    delayBuffer.ensureMaxBufferSize (lengthInSamples);
    delayBuffer.clearBuffer();
    const auto extra = soundscaperDelayFrames > 0 ? soundscaperDelayChannels() - 2 : 0;
    soundscaperExtraDelay.setSize (extra, extra > 0 ? lengthInSamples : 0);
    soundscaperExtraDelay.clear();
]=] code "${code}")
	string(REPLACE "    delayBuffer.releaseBuffer();" "    delayBuffer.releaseBuffer();\n    soundscaperExtraDelay.setSize (0, 0);" code "${code}")
	string(REPLACE [=[void DelayPlugin::reset()
{
    delayBuffer.clearBuffer();
]=] [=[void DelayPlugin::reset()
{
    if (soundscaperEcho)
    {
        // Samples from a previous run remain invalid until overwritten.
        soundscaperEchoFramesWritten = 0;
        return;
    }
    delayBuffer.clearBuffer();
    soundscaperExtraDelay.clear();
]=] code "${code}")

	string(REPLACE [=[    const int lengthInSamples = (int) (lengthMs * sampleRate / 1000.0);]=] [=[
    const int lengthInSamples = soundscaperDelayFrames > 0 ? soundscaperDelayFrames
        : (int) (lengthMs * sampleRate / 1000.0);
    const auto soundscaperMix = static_cast<double> (mixProportion->getCurrentValue());]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion Soundscaper delay length patch no longer matches")
	endif()
	set(code "${patched}")
	string(REPLACE [=[
    clearChannels (*fc.destBuffer, 2, -1, fc.bufferStartSample, fc.bufferNumSamples);

    for (int chan = std::min (2, fc.destBuffer->getNumChannels()); --chan >= 0;)
    {
        float* const d = fc.destBuffer->getWritePointer (chan, fc.bufferStartSample);
        float* const buf = (float*) delayBuffer.buffers[chan].getData();
]=] [=[
    const auto supportedChannels = 2 + soundscaperExtraDelay.getNumChannels();
    const auto echoDecay = soundscaperEcho ? soundscaperEchoDecay.load (std::memory_order_relaxed) : 0.0;
    clearChannels (*fc.destBuffer, supportedChannels, -1, fc.bufferStartSample, fc.bufferNumSamples);

    for (int chan = std::min (supportedChannels, fc.destBuffer->getNumChannels()); --chan >= 0;)
    {
        float* const d = fc.destBuffer->getWritePointer (chan, fc.bufferStartSample);
        float* const buf = chan < 2 ? static_cast<float*> (delayBuffer.buffers[chan].getData())
                                   : soundscaperExtraDelay.getWritePointer (chan - 2);
]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion multichannel delay patch no longer matches")
	endif()
	set(code "${patched}")

	string(REPLACE [=[            d[i] = wetDry.gain2 * in + wetDry.gain1 * *b;
            in += *b * feedbackGain;]=] [=[
            if (soundscaperEcho)
            {
                const auto delayed = soundscaperEchoFramesWritten + i < lengthInSamples ? 0.0f : *b;
                in = static_cast<float> (in + delayed * echoDecay);
                d[i] = in;
            }
            else if (soundscaperDelayFrames > 0)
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
	string(REPLACE [=[
    delayBuffer.bufferPos = (delayBuffer.bufferPos + fc.bufferNumSamples) % lengthInSamples;
]=] [=[
    delayBuffer.bufferPos = (delayBuffer.bufferPos + fc.bufferNumSamples) % lengthInSamples;
    if (soundscaperEcho)
        soundscaperEchoFramesWritten = std::min (lengthInSamples, soundscaperEchoFramesWritten + fc.bufferNumSamples);
]=] patched "${patched}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${patched}" @ONLY)
endfunction()
