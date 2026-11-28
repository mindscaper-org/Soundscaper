// SPDX-License-Identifier: AGPL-3.0-only

void ClickGenerator::prepareSoundscaperClicks()
{
    constexpr std::array<double, 3> frequencies { 1320.0, 1100.0, 880.0 };
    const auto frames = static_cast<int> (std::ceil (sampleRate * 0.04));
    for (size_t accent = 0; accent < frequencies.size(); ++accent)
    {
        auto& click = soundscaperClicks[accent];
        click.setSize (1, frames);
        for (int frame = 0; frame < frames; ++frame)
        {
            const auto seconds = frame / sampleRate;
            const auto gain = seconds <= 0.002 ? 0.0001 * std::pow (1200.0, seconds / 0.002)
                : 0.12 * std::pow (1.0 / 1200.0, std::min (1.0, (seconds - 0.002) / 0.033));
            click.setSample (0, frame, static_cast<float> (gain * std::sin (juce::MathConstants<double>::twoPi * frequencies[accent] * seconds)));
        }
    }
}

void ClickGenerator::processSoundscaperBlock (choc::buffer::ChannelArrayView<float> output,
                                              juce::Range<int64_t> range, double rate)
{
    const auto start = range.getStart();
    const auto end = range.getEnd();
    if (range.isEmpty()) return;
    if (previousClickBlockEnd != start) firstAudibleClickFrame = start;
    previousClickBlockEnd = end;

    // Find any pulse whose click can still ring into this block. Converting
    // each Tracktion beat from its absolute time avoids drift at fractional rates.
    const auto clickFrames = soundscaperClicks.front().getNumSamples();
    const auto earliest = std::max ({ int64_t { 0 }, firstAudibleClickFrame, start - clickFrames + 1 });
    tempoPosition.set (TimePosition::fromSeconds (std::max (int64_t { 0 }, earliest - 1) * rate / sampleRate));
    for (;; tempoPosition.add (1_bd))
    {
        const auto beat = getBeatInfo (sequence, tempoPosition);
        const auto frame = static_cast<int64_t> (std::llround (beat.time.inSeconds() * sampleRate / rate));
        if (frame >= end) break;
        if (frame < earliest) continue;

        const auto numerator = tempoPosition.getTimeSignature().numerator;
        const auto pulse = tempoPosition.getBarsBeats().getWholeBeats();
        const auto accent = beat.isFirstBeatOfBar ? 0 : (numerator > 3 && numerator % 3 == 0 && pulse % 3 == 0 ? 1 : 2);
        const auto* click = soundscaperClicks[accent].getReadPointer (0);
        const auto first = std::max (start, frame);
        const auto last = std::min (end, frame + clickFrames);
        for (choc::buffer::ChannelCount channel = 0; channel < output.getNumChannels(); ++channel)
            for (auto index = first; index < last; ++index)
                output.getSample (channel, static_cast<choc::buffer::FrameCount> (index - start)) += click[index - frame];
    }
}
