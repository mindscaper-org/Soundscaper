# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_audio_end source destination)
	set(edit "modules/tracktion_engine/model/edit/tracktion_Edit")
	soundscaper_read_tracktion_source("${source}" "${edit}.h"
		"48dfd7ac69e95e5257734c24783c9c867c9c499d8af4e396cbafb826d84a5a33" code)
	string(REPLACE "    TimeDuration getLength() const;" [=[    TimeDuration getLength() const;

    /** Returns the last clip end on the Edit's audio tracks. */
    TimePosition getAudioClipEnd() const;]=] code "${code}")
	string(REPLACE "{ totalEditLength = {}; }" "{ totalEditLength.reset(); audioClipEnd.reset(); }" code "${code}")
	string(REPLACE "    mutable std::optional<TimeDuration> totalEditLength;"
		"    mutable std::optional<TimeDuration> totalEditLength;\n    mutable std::optional<TimePosition> audioClipEnd;" code "${code}")
	soundscaper_patch_tracktion_route_preview("${code}" code)
	file(CONFIGURE OUTPUT "${destination}/${edit}.h" CONTENT "${code}" @ONLY)

	# Use the same invalidation as the full Edit length. Marker and other
	# non-audio tracks must not extend the Soundscaper mix.
	soundscaper_patch_tracktion_source("${source}" "${destination}" "${edit}.cpp"
		"2e9850fab1fc3855413102acfe3c2c5e3799f489844ff087599471a4902e7b0e"
		"TimePosition Edit::getFirstClipTime() const" [=[TimePosition Edit::getAudioClipEnd() const
{
    if (! audioClipEnd)
    {
        TimePosition end;
        for (auto* track : getAudioTracks (*this))
            for (auto* clip : track->getClips())
                end = std::max (end, clip->getPosition().getEnd());

        audioClipEnd = end;
    }

    return *audioClipEnd;
}

TimePosition Edit::getFirstClipTime() const]=])
endfunction()
