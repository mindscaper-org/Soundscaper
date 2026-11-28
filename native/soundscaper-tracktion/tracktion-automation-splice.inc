// SPDX-License-Identifier: AGPL-3.0-only

namespace tracktion::inline engine
{
namespace
{
const juce::Identifier retainedSegmentType ("SOUNDSCAPERSEGMENT");
const juce::Identifier rippleJoinProperty ("soundscaperRippleJoin");

juce::String exactSeconds (double seconds)
{
    return juce::String (seconds, std::numeric_limits<double>::max_digits10, true);
}

juce::ValueTree splicePoint (TimePosition time, float value, float curve = 0.0f)
{
    auto point = AutomationCurve::AutomationPoint (EditPosition (time), value, curve).toValueTree();
    point.setProperty (IDs::t, exactSeconds (time.inSeconds()), nullptr);
    return point;
}

void writeRetainedSegment (juce::ValueTree point, const AutomationCurve::RetainedSegment& shape, juce::UndoManager* undo)
{
    if (auto previous = point.getChildWithName (retainedSegmentType); previous.isValid())
        point.removeChild (previous, undo);

    juce::ValueTree child (retainedSegmentType);
    child.setProperty ("start", exactSeconds (shape.start), nullptr);
    child.setProperty ("end", exactSeconds (shape.end), nullptr);
    child.setProperty ("origin", exactSeconds (shape.origin), nullptr);
    child.setProperty ("first", shape.first, nullptr);
    child.setProperty ("last", shape.last, nullptr);
    child.setProperty (IDs::c, shape.curve, nullptr);
    point.addChild (child, -1, undo);
}
}

bool AutomationCurve::sameRippleTime (double first, double second) noexcept
{
    // An XML round trip or subtraction can shift a timeline instant by a few ULPs.
    const auto scale = std::max ({ 1.0, std::abs (first), std::abs (second) });
    return std::abs (first - second) <= 4.0 * std::numeric_limits<double>::epsilon() * scale;
}

float AutomationCurve::RetainedSegment::valueAt (double time, double pointTime) const noexcept
{
    // The splice retimes this window on the original Tracktion segment.
    const auto source = juce::jlimit (start, end, time + (origin - pointTime));
    if (curve == 0.0f)
        return first + (last - first) * static_cast<float> ((source - start) / (end - start));

    const auto bend = core::getBezierPoint (start, first, end, last, curve);
    if (std::abs (curve) <= 0.5f)
        return static_cast<float> (getBezierYFromX (source, start, first, bend.first, bend.second, end, last));

    const auto ends = core::getBezierEnds (start, first, end, last, curve);
    if (source <= ends.x1)
        return first;
    if (source >= ends.x2)
        return last;
    return static_cast<float> (getBezierYFromX (source, ends.x1, ends.y1, bend.first, bend.second, ends.x2, ends.y2));
}

std::optional<AutomationCurve::RetainedSegment> AutomationCurve::getRetainedSegment (int index) const
{
    const auto child = state.getChild (index).getChildWithName (retainedSegmentType);
    if (! child.isValid())
        return std::nullopt;

    const RetainedSegment result { static_cast<double> (child["start"]), static_cast<double> (child["end"]),
                                   static_cast<double> (child["origin"]), static_cast<float> (child["first"]),
                                   static_cast<float> (child["last"]), static_cast<float> (child[IDs::c]) };
    if (! std::isfinite (result.start) || ! std::isfinite (result.end) || ! std::isfinite (result.origin)
        || result.start >= result.end || result.origin < result.start || result.origin > result.end
        || ! std::isfinite (result.first) || ! std::isfinite (result.last)
        || ! std::isfinite (result.curve) || std::abs (result.curve) > 1.0f)
        return std::nullopt;

    return result;
}

std::optional<float> AutomationCurve::getRippleJoinValue (int index) const
{
    const auto point = state.getChild (index);
    if (! point.hasProperty (rippleJoinProperty))
        return std::nullopt;

    const auto value = static_cast<float> (point[rippleJoinProperty]);
    return std::isfinite (value) ? std::optional<float> (value) : std::nullopt;
}

std::optional<float> AutomationCurve::valueAtRetainedSegment (int index, double time) const
{
    const auto count = getNumPoints();
    for (auto point : { index, index + 1, index + 2 })
        if (juce::isPositiveAndBelow (point, count) && sameRippleTime (time, toUnderlying (getPointPosition (point))))
            if (auto value = getRippleJoinValue (point))
                return value;

    if (index >= 0 && index + 1 < count)
        if (auto segment = getRetainedSegment (index))
            return segment->valueAt (time, toUnderlying (getPointPosition (index)));
    return std::nullopt;
}

void AutomationCurve::clearRetainedSegment (int index, juce::UndoManager* undo)
{
    if (index < 0)
        return;

    auto point = state.getChild (index);
    if (auto segment = point.getChildWithName (retainedSegmentType); segment.isValid())
        point.removeChild (segment, undo);
}

void AutomationCurve::updateRippleJoinValue (int index, float value, juce::UndoManager* undo)
{
    auto point = state.getChild (index);
    if (point.hasProperty (rippleJoinProperty))
        point.setProperty (rippleJoinProperty, value, undo);
}

std::optional<AutomationCurve::RetainedSegment> AutomationCurve::getSourceSegment (int index) const
{
    if (index < 0 || index + 1 >= getNumPoints())
        return std::nullopt;

    if (auto previous = getRetainedSegment (index))
        return previous;

    const auto start = getPointTime (index).inSeconds();
    const auto end = getPointTime (index + 1).inSeconds();
    if (start >= end)
        return std::nullopt;

    return RetainedSegment { start, end, start, getPointValue (index), getPointValue (index + 1), getPointCurve (index) };
}

void AutomationCurve::shiftSplicePoints (int first, std::int64_t frames, TimeDuration duration,
                                         double sampleRate, juce::UndoManager* undo)
{
    const auto count = getNumPoints();
    for (auto offset = 0; offset < count - first; ++offset)
    {
        // Shift in timeline order when removing time and in reverse order when inserting it.
        const auto index = frames < 0 ? first + offset : count - 1 - offset;
        const auto previous = getPointTime (index);
        const auto frame = toSamples (previous, sampleRate);
        const auto onGrid = sameRippleTime (previous.inSeconds(), TimePosition::fromSamples (frame, sampleRate).inSeconds());
        const auto shifted = onGrid ? TimePosition::fromSamples (frame + frames, sampleRate) : previous + duration;
        state.getChild (index).setProperty (IDs::t, exactSeconds (shifted.inSeconds()), undo);
    }
}

void AutomationCurve::removeTimeRangePreservingShape (AutomatableParameter& param, TimeRange range, double sampleRate,
                                                      juce::UndoManager* undo)
{
    if (timeBase != TimeBase::time)
    {
        removePointsAndCloseGap (param, EditTimeRange (range), undo);
        return;
    }

    const auto count = getNumPoints();
    const auto from = range.getStart();
    const auto to = range.getEnd();
    if (count == 0 || from > getPointTime (count - 1))
        return;

    int prefix = 0;
    while (prefix < count && getPointTime (prefix) < from)
        ++prefix;

    auto suffix = prefix;
    // A cut ending at or before the first point only shifts the original curve.
    if (to > getPointTime (0))
        while (suffix < count && getPointTime (suffix) <= to)
            ++suffix;

    if (count == 1 && prefix == 0 && suffix == 1
        && getPointValue (0) == param.getCurrentExplicitValue() && ! getRippleJoinValue (0))
    {
        removePoint (0, undo);
        return;
    }

    AutomationIterator original (edit, *this);
    original.setPosition (EditPosition (to));
    const auto joinValue = original.getCurrentValue();
    const auto firstValue = getPointValue (0);
    const auto followingValue = suffix == count ? getPointValue (count - 1) : joinValue;

    const auto left = getSourceSegment (prefix - 1);
    const auto precedingValue = left ? left->valueAt (from.inSeconds(), getPointTime (prefix - 1).inSeconds()) : firstValue;
    auto right = getSourceSegment (suffix - 1);
    if (right)
        right->origin = juce::jlimit (right->start, right->end,
                                     right->origin + (to - getPointTime (suffix - 1)).inSeconds());

    const auto removedFrames = toSamples (to, sampleRate) - toSamples (from, sampleRate);
    shiftSplicePoints (suffix, -removedFrames, -range.getLength(), sampleRate, undo);

    if (suffix == 0)
        return;

    for (auto index = suffix; index-- > prefix;)
        state.removeChild (index, undo);

    auto spliceIndex = prefix;
    if (prefix == 0 && from > TimePosition{} && firstValue != followingValue)
    {
        state.addChild (AutomationPoint (EditPosition (TimePosition{}), firstValue, 1.0f).toValueTree(), 0, undo);
        ++spliceIndex;
    }
    else if (left)
    {
        writeRetainedSegment (state.getChild (prefix - 1), *left, undo);
    }

    if (from > TimePosition{} && precedingValue != followingValue)
    {
        state.addChild (splicePoint (from, precedingValue), spliceIndex++, undo);
    }

    auto splice = splicePoint (from, followingValue, right ? right->curve : 0.0f);
    splice.setProperty (rippleJoinProperty, joinValue, nullptr);
    if (right)
        writeRetainedSegment (splice, *right, nullptr);
    state.addChild (splice, spliceIndex, undo);
    checkParenthoodStatus (undo);
}

void AutomationCurve::insertTimePreservingShape (AutomatableParameter& param, TimePosition time, std::int64_t frames,
                                                 double sampleRate, juce::UndoManager* undo)
{
    if (frames <= 0 || getNumPoints() == 0)
        return;
    const auto duration = TimeDuration::fromSamples (frames, sampleRate);
    if (timeBase != TimeBase::time)
    {
        insertSpace (param, time, duration);
        return;
    }

    const auto next = nextIndexAfter (time);
    if (next == getNumPoints())
        return;

    AutomationIterator original (edit, *this);
    original.setPosition (EditPosition (time));
    const auto value = original.getCurrentValue();
    const auto insideSegment = time < getPointTime (next);
    const auto canShiftFirstPoint = next == 0 && (insideSegment || value == getPointValue (0));
    const auto before = getSourceSegment (next - 1);
    const auto incomingValue = before ? before->valueAt (time.inSeconds(), getPointTime (next - 1).inSeconds())
                                      : getPointValue (0);
    const auto isWholeStep = before && std::abs (before->curve) == 1.0f && incomingValue == value
                             && ! getRetainedSegment (next - 1);

    shiftSplicePoints (next, frames, duration, sampleRate, undo);
    if (canShiftFirstPoint || isWholeStep)
        return;

    if (before)
        writeRetainedSegment (state.getChild (next - 1), *before, undo);

    const auto end = TimePosition::fromSamples (toSamples (time, sampleRate) + frames, sampleRate);
    auto held = splicePoint (time, value);
    if (incomingValue != value)
        held.setProperty (rippleJoinProperty, value, nullptr);
    if (insideSegment && before)
    {
        auto resumed = *before;
        resumed.origin = juce::jlimit (resumed.start, resumed.end,
                                       resumed.origin + (time - getPointTime (next - 1)).inSeconds());
        auto right = splicePoint (end, value, resumed.curve);
        writeRetainedSegment (right, resumed, nullptr);
        state.addChild (right, next, undo);
    }
    else if (getPointValue (next) != value)
    {
        // The exact inserted value can precede a step at the next existing point.
        writeRetainedSegment (held, { time.inSeconds(), end.inSeconds(), time.inSeconds(), value, value, 0.0f }, nullptr);
    }
    auto position = next;
    if (next == 0 && time > TimePosition{} && incomingValue != value)
        state.addChild (splicePoint (time, incomingValue), position++, undo);
    state.addChild (held, position, undo);
}
}
