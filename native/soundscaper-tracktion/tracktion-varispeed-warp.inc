// SPDX-License-Identifier: AGPL-3.0-only

extern "C" void soundscaper_tracktion_resample_warp (float* destination, const float* source, size_t sourceLength,
                                                    size_t frames, double phase, double step, float gain);
extern "C" void soundscaper_tracktion_resample_warp_sinc (float* destination, const float* source, size_t sourceLength,
                                                         size_t frames, double phase, double step, float gain,
                                                         const float* coefficients, size_t coefficientCount, double increment, size_t radius);
extern "C" void soundscaper_tracktion_resample_period (float* destination, const float* source, size_t sourceLength,
                                                      size_t frames, double phase, double step, float gain);

void WaveNode::setSoundscaperWarp (const juce::ValueTree& state)
{
    soundscaperClipLoop = static_cast<bool> (state.getProperty ("soundscaperClipLoop", false));
    soundscaperLoopProxy = state.hasProperty ("soundscaperLoopProxyRate");
    const auto map = state.getChildWithName ("SOUNDSCAPERWARP");
    if (map.getNumChildren() < 2)
        return;

    const auto length = audioFile.getInfo().lengthInSamples;
    std::vector<SoundscaperWarpPoint> points;
    points.reserve ((size_t) map.getNumChildren());
    for (const auto& child : map)
    {
        const auto time = static_cast<double> (child.getProperty ("time", -1.0));
        const auto sourceFrame = static_cast<double> (child.getProperty ("sourceFrame", -1.0));
        if (! std::isfinite (time) || ! (sourceFrame >= 0.0 && sourceFrame <= double (length))
            || (points.empty() ? time != 0.0 : (time <= points.back().time || sourceFrame <= points.back().sourceFrame)))
            return;
        points.push_back ({ time, sourceFrame });
    }
    soundscaperWarp = std::move (points);
    soundscaperWarpSourceLength = length;
    soundscaperBandLimitedWarp = static_cast<bool> (map.getProperty ("bandLimited", false));
}

void WaveNode::processSoundscaperLoop (ProcessContext& pc, juce::Range<int64_t> timeline, double step)
{
    const auto loopStart = toSamples (loopSection.getStart(), audioFileSampleRate);
    const auto period = toSamples (loopSection.getEnd(), audioFileSampleRate) - loopStart;
    if (soundscaperLoopProxy)
        step = double (period) * originalSpeedRatio / (loopSection.getLength().inSeconds() * outputSampleRate);
    if (period <= 0 || ! std::isfinite (step) || step <= 0.0)
        return;

    const auto range = timeline.getIntersectionWith (editPositionInSamples);
    const auto output = pc.buffers.audio;
    const auto channels = output.getNumChannels();
    float left = clipLevel.getGainIncludingMute(), right = left;
    if (channels == 2)
        clipLevel.getLeftAndRightGains (left, right);
    const auto dragGain = getPlayHead().isUserDragging() ? 0.4f : 1.0f;
    const auto startPhase = offset.inSeconds() * outputSampleRate * step;
    // Each read must fit the cached reader's 48k frame window.
    constexpr int maxReadFrames = 47999;
    const auto bounded = std::max (1.0, std::floor ((maxReadFrames - 2) / step));
    if (period == 1)
        reader->setLoopRange ({});

    for (auto frame = range.getStart(); frame < range.getEnd();)
    {
        auto phase = std::fmod (startPhase + double (frame - editPositionInSamples.getStart()) * step, double (period));
        if (phase < 0.0)
            phase += double (period);
        const auto first = static_cast<int64_t> (phase);
        const auto fraction = phase - double (first);
        const auto count = static_cast<int> (std::min (double (range.getEnd() - frame), bounded));
        const auto demand = static_cast<int> (std::floor (fraction + (count - 1) * step)) + 2;
        const auto wholePeriod = demand >= period;
        const auto inputCount = static_cast<int> (std::min (int64_t (demand), period));
        AudioScratchBuffer input (int (channels), inputCount);
        reader->setReadPosition (period == 1 ? loopStart : wholePeriod ? 0 : first);
        if (reader->readSamples (inputCount, input.buffer, destChannels, 0, sourceChannels, isOfflineRender ? 5000 : 3))
        {
            const auto resample = wholePeriod ? soundscaper_tracktion_resample_period : soundscaper_tracktion_resample_warp;
            for (choc::buffer::ChannelCount channel = 0; channel < channels; ++channel)
                resample (output.getIterator (channel).sample + (frame - timeline.getStart()),
                    input.buffer.getReadPointer ((int) channel), (size_t) inputCount, (size_t) count,
                    wholePeriod ? phase : fraction, step, dragGain * (channel & 1 ? right : left));
        }

        if (playhead != nullptr)
            playhead->setPosition (TimePosition::fromSamples (loopStart + first, audioFileSampleRate));
        frame += count;
    }
}

void WaveNode::processSoundscaperWarp (ProcessContext& pc, juce::Range<int64_t> timeline)
{
    const auto range = timeline.getIntersectionWith (editPositionInSamples);
    const auto start = editPositionInSamples.getStart();
    const auto offsetSeconds = offset.inSeconds();
    const auto output = pc.buffers.audio;
    const auto channels = output.getNumChannels();
    float left = clipLevel.getGainIncludingMute(), right = left;
    if (channels == 2)
        clipLevel.getLeftAndRightGains (left, right);
    const auto dragGain = getPlayHead().isUserDragging() ? 0.4f : 1.0f;

    // Tracktion's cached WAV reader limits one read to less than 48k frames.
    constexpr int maxReadFrames = 47999;
    const auto sourceLast = double (soundscaperWarpSourceLength - 1);
    // Reuse the filter from Tracktion's sincMedium reader. A warp segment
    // needs its authored fractional phase at any seek or graph block boundary.
    const auto& filter = src::slow_mid_qual_coeffs;
    constexpr auto coefficientCount = std::size (filter.coeffs);
    for (auto frame = range.getStart(); frame < range.getEnd();)
    {
        const auto time = double (frame - start) / outputSampleRate + offsetSeconds;
        const auto upper = std::upper_bound (soundscaperWarp.begin() + 1, soundscaperWarp.end(), time,
            [] (double t, const SoundscaperWarpPoint& point) { return t < point.time; });
        const auto endPoint = upper == soundscaperWarp.end() ? std::prev (upper) : upper;
        const auto& next = *endPoint;
        const auto& point = *std::prev (endPoint);
        const auto slope = (next.sourceFrame - point.sourceFrame) / (next.time - point.time);
        const auto step = slope / outputSampleRate;
        if (! std::isfinite (step) || step <= 0.0)
            return;

        const auto source = std::clamp (point.sourceFrame + (time - point.time) * slope, 0.0, sourceLast);
        const auto first = static_cast<int64_t> (source);
        const auto needsFilter = soundscaperBandLimitedWarp
            && (std::abs (step - 1.0) > 1.0e-12 || std::abs (source - std::round (source)) > 1.0e-6);
        const auto increment = filter.increment / std::max (1.0, step);
        const auto radius = needsFilter ? static_cast<int64_t> (std::min (
            std::ceil (double (coefficientCount - 1) / increment), double ((maxReadFrames - 2) / 2))) : 0;
        const auto readStart = std::max (int64_t (0), first - radius);
        const auto phase = source - double (readStart);
        const auto toMarker = std::max (1.0, std::ceil ((next.time - time) * outputSampleRate));
        const auto bounded = std::max (1.0, std::floor (double (maxReadFrames - 2 - 2 * radius) / step) + 1.0);
        const auto count = static_cast<int> (std::min ({ double (range.getEnd() - frame), toMarker, bounded }));
        const auto available = soundscaperWarpSourceLength - readStart;
        const auto inputCount = static_cast<int> (std::min (double (available), std::floor (phase + (count - 1) * step) + double (radius) + 2.0));
        AudioScratchBuffer input (int (channels), inputCount);
        reader->setReadPosition (readStart);
        if (reader->readSamples (inputCount, input.buffer, destChannels, 0, sourceChannels, isOfflineRender ? 5000 : 3))
            for (choc::buffer::ChannelCount channel = 0; channel < channels; ++channel)
            {
                auto* destination = output.getIterator (channel).sample + (frame - timeline.getStart());
                const auto* sourceSamples = input.buffer.getReadPointer ((int) channel);
                const auto gain = dragGain * (channel & 1 ? right : left);
                if (radius != 0)
                    soundscaper_tracktion_resample_warp_sinc (destination, sourceSamples, (size_t) inputCount, (size_t) count,
                        phase, step, gain, filter.coeffs, coefficientCount, increment, (size_t) radius);
                else
                    soundscaper_tracktion_resample_warp (destination, sourceSamples, (size_t) inputCount, (size_t) count, phase, step, gain);
            }

        if (playhead != nullptr)
            playhead->setPosition (TimePosition::fromSamples (first, audioFileSampleRate));
        frame += count;
    }
}
