// SPDX-License-Identifier: AGPL-3.0-only

void VolumeAndPanPlugin::setSoundscaperPreview (bool panParameter, std::optional<float> value) noexcept
{
    if (panParameter)
        soundscaperPanPreview.store (value.value_or (2.0f), std::memory_order_relaxed);
    else
        soundscaperVolumePreview.store (value.value_or (-1.0f), std::memory_order_relaxed);
}

void VolumeAndPanPlugin::setSoundscaperPanTargets (float sliderPos, float position)
{
    const auto fader = volumeFaderPositionToGain (sliderPos) * (polarity ? -1.0f : 1.0f);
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
