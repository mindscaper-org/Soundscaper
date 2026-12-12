/* SPDX-License-Identifier: AGPL-3.0-only */
#pragma once
#include "professional_host_api.h"
#include <juce_audio_basics/juce_audio_basics.h>
#include <algorithm>

namespace soundscaper {
/** Validate a complete channel-message block before exposing it to a vendor. */
inline soundscaper_pro_status populateJuceMidiEvents(juce::MidiBuffer &midi,
	const soundscaper_pro_midi_event *events, uint32_t count, uint32_t frames,
	uint32_t ceiling, bool acceptsMidi)
{
	midi.clear();
	if (!acceptsMidi || count > 65536u || frames == 0u || frames > ceiling || (count && events == nullptr)) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	const auto append = [&](const soundscaper_pro_midi_event &event) {
		const auto type = event.data[0] & 0xf0u;
		const auto size = type == 0xc0u || type == 0xd0u ? 2u : 3u;
		if (event.frame >= frames || event.size != size || event.data[0] < 0x80u || event.data[0] >= 0xf0u
			|| event.data[1] > 127u || (event.size == 3u && event.data[2] > 127u)) {
			midi.clear();
			return false;
		}
		midi.addEvent(event.data, static_cast<int>(event.size), static_cast<int>(event.frame));
		return true;
	};
	if (count <= 64u || events[0].frame >= events[count - 1u].frame
		|| !std::is_sorted(events, events + count, [](const auto &left, const auto &right) {
			return left.frame < right.frame;
		})) {
		for (uint32_t index = 0u; index < count; ++index) {
			if (!append(events[index])) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		}
		return SOUNDSCAPER_PRO_OK;
	}

	// JUCE scans from the start on insertion. Prepend frame groups, keeping
	// events within each frame in their original order.
	for (uint32_t end = count; end > 0u;) {
		uint32_t first = end - 1u;
		while (first > 0u && events[first - 1u].frame == events[end - 1u].frame) --first;
		for (uint32_t index = first; index < end; ++index) {
			if (!append(events[index])) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		}
		end = first;
	}
	return SOUNDSCAPER_PRO_OK;
}
} // namespace soundscaper
