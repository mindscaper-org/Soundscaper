// SPDX-License-Identifier: AGPL-3.0-only

namespace
{
std::vector<SoundscaperFaderPoint> readSoundscaperFaderCurve (const juce::ValueTree& node, double minimum, double maximum)
{
    const auto count = node.getNumChildren();
    if (count < 1 || count > 16384)
        return {};

    std::vector<SoundscaperFaderPoint> points;
    points.reserve (size_t (count));
    for (const auto& child : node)
    {
        const auto time = static_cast<double> (child.getProperty ("time", -1.0));
        const auto value = static_cast<double> (child.getProperty ("value", std::numeric_limits<double>::quiet_NaN()));
        if (! (time >= 0.0 && time <= 48.0 * 3600.0 && value >= minimum && value <= maximum)
            || (! points.empty() && time < points.back().time))
            return {};
        points.push_back ({ time, static_cast<float> (value), static_cast<bool> (child["linear"]) ? 1u : 0u });
    }
    return points;
}
}

void VolumeAndPanPlugin::readSoundscaperAutomation()
{
    soundscaperGainCurve = readSoundscaperFaderCurve (state.getChildWithName ("SOUNDSCAPERGAIN"), 0.0, 4.0);
    soundscaperPanCurve = readSoundscaperFaderCurve (state.getChildWithName ("SOUNDSCAPERPAN"), -1.0, 1.0);
}

bool VolumeAndPanPlugin::applySoundscaperAutomation (const PluginRenderContext& fc)
{
    if ((soundscaperGainCurve.empty() && soundscaperPanCurve.empty()) || fc.destBuffer->getNumChannels() != 2)
        return false;

    const auto previewVolume = soundscaperVolumePreview.load (std::memory_order_relaxed);
    const auto previewPan = soundscaperPanPreview.load (std::memory_order_relaxed);
    const auto vca = getVCAPosDelta (fc.editTime.getStart());
    const SoundscaperFaderBlock settings {
        fc.editTime.getStart().inSeconds(), 1.0 / soundscaperFaderRate,
        volumeFaderPositionToGain (getSliderPos() + vca), getPan(),
        previewVolume < 0.0f ? -1.0f : volumeFaderPositionToGain (previewVolume + vca), previewPan,
        polarity ? -1.0f : 1.0f, static_cast<uint32_t> (soundscaperFaderRate * smoothingRampTimeSeconds),
        soundscaperPanChannels == 1 ? 1u : 0u
    };
    soundscaper_tracktion_automate_fader (fc.destBuffer->getWritePointer (0, fc.bufferStartSample),
        fc.destBuffer->getWritePointer (1, fc.bufferStartSample), size_t (fc.bufferNumSamples),
        soundscaperGainCurve.data(), soundscaperGainCurve.size(), soundscaperPanCurve.data(), soundscaperPanCurve.size(),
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
