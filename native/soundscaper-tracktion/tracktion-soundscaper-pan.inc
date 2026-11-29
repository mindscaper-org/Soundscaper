// SPDX-License-Identifier: AGPL-3.0-only

#include "soundscaper_curve.inc"

void VolumeAndPanPlugin::readSoundscaperAutomation()
{
    const auto vcaGain = static_cast<float> (state.getProperty ("soundscaperVcaGain", 1.0));
    if (std::isfinite (vcaGain) && vcaGain >= 0.0f)
        soundscaperVcaGain = vcaGain;
    soundscaperGainCurve = readSoundscaperFaderCurve (state.getChildWithName ("SOUNDSCAPERGAIN"), 0.0, 4.0);
    soundscaperPanCurve = readSoundscaperFaderCurve (state.getChildWithName ("SOUNDSCAPERPAN"), -1.0, 1.0);
    soundscaperMuteCurve = readSoundscaperFaderCurve (state.getChildWithName ("SOUNDSCAPERMUTE"), 0.0, 1.0);
}

bool VolumeAndPanPlugin::applySoundscaperAutomation (const PluginRenderContext& fc)
{
    const auto discrete = soundscaperPanChannels > 2;
    if ((soundscaperGainCurve.empty() && soundscaperPanCurve.empty() && soundscaperMuteCurve.empty())
        || (! discrete && fc.destBuffer->getNumChannels() != 2))
        return false;

    const auto previewVolume = soundscaperVolumePreview.load (std::memory_order_relaxed);
    const auto previewPan = soundscaperPanPreview.load (std::memory_order_relaxed);
    const auto vca = getVCAPosDelta (fc.editTime.getStart());
    const SoundscaperFaderBlock settings {
        fc.editTime.getStart().inSeconds(), 1.0 / soundscaperFaderRate,
        volumeFaderPositionToGain (getSliderPos() + vca), getPan(),
        previewVolume < 0.0f ? -1.0f : volumeFaderPositionToGain (previewVolume + vca), previewPan,
        polarity ? -soundscaperVcaGain : soundscaperVcaGain, static_cast<uint32_t> (soundscaperFaderRate * smoothingRampTimeSeconds),
        soundscaperPanChannels == 1 ? 1u : 0u
    };
    if (discrete)
    {
        soundscaper_tracktion_automate_discrete_fader (fc.destBuffer->getArrayOfWritePointers(),
            size_t (fc.destBuffer->getNumChannels()), size_t (fc.bufferStartSample), size_t (fc.bufferNumSamples),
            soundscaperGainCurve.data(), soundscaperGainCurve.size(), soundscaperMuteCurve.data(), soundscaperMuteCurve.size(),
            &soundscaperGainRamp, &settings);
        return true;
    }
    soundscaper_tracktion_automate_fader (fc.destBuffer->getWritePointer (0, fc.bufferStartSample),
        fc.destBuffer->getWritePointer (1, fc.bufferStartSample), size_t (fc.bufferNumSamples),
        soundscaperGainCurve.data(), soundscaperGainCurve.size(), soundscaperPanCurve.data(), soundscaperPanCurve.size(),
        soundscaperMuteCurve.data(), soundscaperMuteCurve.size(),
        &soundscaperGainRamp, &soundscaperPanRamp, &settings);
    return true;
}

void VolumeAndPanPlugin::setSoundscaperPreview (bool panParameter, std::optional<float> value) noexcept
{
    if (panParameter)
        soundscaperPanPreview.store (value.value_or (2.0f), std::memory_order_relaxed);
    else
        soundscaperVolumePreview.store (value.value_or (-1.0f), std::memory_order_relaxed);
}

void VolumeAndPanPlugin::setSoundscaperPanTargets (float sliderPos, float position)
{
    const auto fader = volumeFaderPositionToGain (sliderPos) * (polarity ? -soundscaperVcaGain : soundscaperVcaGain);
    if (soundscaperPanChannels > 2)
    {
        smoothedGain.setTargetValue (fader);
        return;
    }
    const auto halfPi = juce::MathConstants<double>::halfPi;
    if (soundscaperPanChannels == 1)
    {
        const auto angle = (1.0 + position) * 0.5 * halfPi;
        smoothedGainL.setTargetValue (fader * static_cast<float> (std::cos (angle)));
        smoothedGainR.setTargetValue (fader * static_cast<float> (std::sin (angle)));
        return;
    }

    const auto angle = std::abs (position) * halfPi;
    const auto retained = fader * static_cast<float> (std::cos (angle));
    const auto crossed = fader * static_cast<float> (std::sin (angle));
    smoothedGainL.setTargetValue (position > 0.0f ? retained : fader);
    smoothedGainR.setTargetValue (position < 0.0f ? retained : fader);
    rightIntoLeft.setTargetValue (position < 0.0f ? crossed : 0.0f);
    leftIntoRight.setTargetValue (position > 0.0f ? crossed : 0.0f);
}

void VolumeAndPanPlugin::applySoundscaperPan (juce::AudioBuffer<float>& buffer, int start, int count)
{
    if (soundscaperPanChannels > 2)
    {
        const auto before = smoothedGain;
        for (int channel = 0; channel < buffer.getNumChannels(); ++channel)
        {
            smoothedGain = before;
            smoothedGain.applyGain (buffer.getWritePointer (channel, start), count);
        }
        return;
    }
    auto* left = buffer.getWritePointer (0, start);
    auto* right = buffer.getWritePointer (1, start);
    const auto mono = soundscaperPanChannels == 1;
    if (! mono && rightIntoLeft.getCurrentValue() == 0.0f && rightIntoLeft.getTargetValue() == 0.0f
        && leftIntoRight.getCurrentValue() == 0.0f && leftIntoRight.getTargetValue() == 0.0f)
    {
        smoothedGainL.applyGain (left, count);
        smoothedGainR.applyGain (right, count);
        return;
    }

    for (int frame = 0; frame < count; ++frame)
    {
        const auto l = left[frame];
        const auto r = mono ? l : right[frame];
        left[frame] = l * smoothedGainL.getNextValue() + r * rightIntoLeft.getNextValue();
        right[frame] = r * smoothedGainR.getNextValue() + l * leftIntoRight.getNextValue();
    }
}
