# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_replace_automation_source variable before after)
	string(REPLACE "${before}" "${after}" patched "${${variable}}")
	if(patched STREQUAL "${${variable}}")
		message(FATAL_ERROR "Requalify the Tracktion automation splice in ${variable}")
	endif()
	set(${variable} "${patched}" PARENT_SCOPE)
endfunction()

function(soundscaper_patch_tracktion_automation_splice source destination)
	set(model "modules/tracktion_engine/model/automation")
	set(curve_header "${model}/tracktion_AutomationCurve.h")
	soundscaper_read_tracktion_source("${source}" "${curve_header}"
		"8c4e204fbe62d04c17d957f4d45a8838a2fdd4427fa343ef8c58dab32a8e164b"
		curve_class)
	soundscaper_replace_automation_source(curve_class
		"    void removePointsAndCloseGap (AutomatableParameter&, EditTimeRange, juce::UndoManager*);"
		[=[    void removePointsAndCloseGap (AutomatableParameter&, EditTimeRange, juce::UndoManager*);
    void removeTimeRangePreservingShape (AutomatableParameter&, TimeRange, double sampleRate, juce::UndoManager*);
    void insertTimePreservingShape (AutomatableParameter&, TimePosition, std::int64_t frames, double sampleRate, juce::UndoManager*);

    struct RetainedSegment
    {
        double start, end, origin;
        float first, last, curve;
        float valueAt (double time, double pointTime) const noexcept;
    };

    std::optional<RetainedSegment> getRetainedSegment (int index) const;
    std::optional<float> getRippleJoinValue (int index) const;
    static bool sameRippleTime (double first, double second) noexcept;
    std::optional<float> valueAtRetainedSegment (int precedingPoint, double time) const;
    void clearRetainedSegment (int index, juce::UndoManager*);
    void updateRippleJoinValue (int index, float value, juce::UndoManager*);
]=])
	soundscaper_replace_automation_source(curve_class
		"    EditPosition createPosition (double) const;"
		[=[    std::optional<RetainedSegment> getSourceSegment (int index) const;
    void shiftSplicePoints (int first, std::int64_t frames, TimeDuration, double sampleRate, juce::UndoManager*);
    EditPosition createPosition (double) const;]=])
	# The host validates rounded frame collisions and holds Tracktion's insertion index.
	set(time_point_insert "    void addPointAtIndex (int index, TimePosition, float v, float c, juce::UndoManager*);")
	soundscaper_replace_automation_source(curve_class "${time_point_insert}\n" "")
	soundscaper_replace_automation_source(curve_class
		"    int addPoint (EditPosition, float value, float curve, juce::UndoManager*);"
		"    int addPoint (EditPosition, float value, float curve, juce::UndoManager*);\n${time_point_insert}")
	file(CONFIGURE OUTPUT "${destination}/${curve_header}" CONTENT "${curve_class}" @ONLY)

	set(curve_impl "${model}/tracktion_AutomationCurve.cpp")
	soundscaper_read_tracktion_source("${source}" "${curve_impl}"
		"90985f747ba4bbd78448a4ee7289706b70786186a9adbf0f1a6c0899fcba8f41" curve)
	soundscaper_replace_automation_source(curve [=[
    auto numPoints = getNumPoints();

    if (index <= 0)
]=] [=[
    auto numPoints = getNumPoints();

    if (auto retained = valueAtRetainedSegment (index - 1, time))
        return *retained;

    if (index <= 0)
]=])
	soundscaper_replace_automation_source(curve
		"    state.addChild (AutomationPoint (convertPositionToBase (pos), value, curve).toValueTree(), index, um);"
		"    clearRetainedSegment (index - 1, um);\n    state.addChild (AutomationPoint (convertPositionToBase (pos), value, curve).toValueTree(), index, um);")
	soundscaper_replace_automation_source(curve [=[
void AutomationCurve::removePoint (int index, juce::UndoManager* um)
{
    state.removeChild (index, um);
]=] [=[
void AutomationCurve::removePoint (int index, juce::UndoManager* um)
{
    clearRetainedSegment (index - 1, um);
    state.removeChild (index, um);
]=])
	soundscaper_replace_automation_source(curve [=[
void AutomationCurve::setPointValue (int index, float newValue, juce::UndoManager* um)          { state.getChild (index).setProperty (IDs::v, newValue, um); }
void AutomationCurve::setCurveValue (int index, float newCurve, juce::UndoManager* um)          { state.getChild (index).setProperty (IDs::c, newCurve, um); }
]=] [=[
void AutomationCurve::setPointValue (int index, float newValue, juce::UndoManager* um)
{
    if (getPointValue (index) != newValue)
    {
        clearRetainedSegment (index - 1, um);
        clearRetainedSegment (index, um);
        updateRippleJoinValue (index, newValue, um);
    }
    state.getChild (index).setProperty (IDs::v, newValue, um);
}

void AutomationCurve::setCurveValue (int index, float newCurve, juce::UndoManager* um)
{
    if (getPointCurve (index) != newCurve)
        clearRetainedSegment (index, um);
    state.getChild (index).setProperty (IDs::c, newCurve, um);
}
]=])
	string(APPEND curve "\n#include \"soundscaper_automation_splice.inc\"\n")
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-automation-splice.inc"
		"${destination}/${model}/soundscaper_automation_splice.inc" COPYONLY)
	file(CONFIGURE OUTPUT "${destination}/${curve_impl}" CONTENT "${curve}" @ONLY)

	set(iterator_header "${model}/tracktion_AutomatableParameter.h")
	soundscaper_read_tracktion_source("${source}" "${iterator_header}"
		"6121b8d9aa4370d31bf6ac4fdfc82ea10e169e7fa7f86ac67ba220bfd112efaa" iterator)
	soundscaper_replace_automation_source(iterator
		"    bool isEmpty() const noexcept               { return points.size() <= 1; }"
		"    bool isEmpty() const noexcept               { return points.isEmpty() || (points.size() == 1 && ! points.getReference (0).rippleJoin); }")
	soundscaper_replace_automation_source(iterator [=[
        double time = 0.0; // Could be time or beats depending on the curve's timeBase
        float value = 0.0f;
        float curve = 0.0f;
]=] [=[
        double time = 0.0; // Could be time or beats depending on the curve's timeBase
        float value = 0.0f;
        float curve = 0.0f;
        std::optional<AutomationCurve::RetainedSegment> retainedSegment;
        std::optional<float> rippleJoin;
]=])
	file(CONFIGURE OUTPUT "${destination}/${iterator_header}" CONTENT "${iterator}" @ONLY)

	set(iterator_impl "${model}/tracktion_AutomatableParameter.cpp")
	soundscaper_read_tracktion_source("${source}" "${iterator_impl}"
		"bd3609d9b42fa1312e775c48488307639894a79528c1d84b1909c050d1ae9aad" parameter)
	soundscaper_replace_automation_source(parameter
		"        dst.curve = src.curve;"
		"        dst.curve = src.curve;\n        dst.retainedSegment = curve.getRetainedSegment (i);\n        dst.rippleJoin = curve.getRippleJoinValue (i);")
	soundscaper_replace_automation_source(parameter
		"        currentValue = points.getReference (newIndex).value;"
		"        const auto& point = points.getReference (newIndex);\n        currentValue = point.rippleJoin && AutomationCurve::sameRippleTime (newPostion, point.time) ? *point.rippleJoin : point.value;")
	soundscaper_replace_automation_source(parameter
		"    if (t2 != t1)"
		[=[    if (p1.rippleJoin && AutomationCurve::sameRippleTime (t, p1.time))
        v = *p1.rippleJoin;
    else if (p2.rippleJoin && AutomationCurve::sameRippleTime (t, p2.time))
        v = *p2.rippleJoin;
    else if (const auto* rightAnchor = newIndex + 2 < points.size() ? &points.getReference (newIndex + 2) : nullptr;
             rightAnchor != nullptr && rightAnchor->rippleJoin && AutomationCurve::sameRippleTime (t, p2.time)
                 && AutomationCurve::sameRippleTime (t, rightAnchor->time))
        v = *rightAnchor->rippleJoin;
    else if (p1.retainedSegment)
        v = p1.retainedSegment->valueAt (t, t1);
    else if (t2 != t1)]=])
	file(CONFIGURE OUTPUT "${destination}/${iterator_impl}" CONTENT "${parameter}" @ONLY)
endfunction()
