/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_PIPEWIRE_FORMAT_H
#define SOUNDSCAPER_PIPEWIRE_FORMAT_H

#include "audio_backends.h"

#include <spa/param/audio/format-utils.h>
#include <stdint.h>
#include <stdio.h>

enum { PIPEWIRE_FORMAT_PENDING, PIPEWIRE_FORMAT_EXACT, PIPEWIRE_FORMAT_REFUSED };

typedef struct {
	int status;
	uint64_t refused_geometry;
} soundscaper_pipewire_format;

/* Preserve the offered geometry together so a refusal reports one graph answer. */
static inline soundscaper_pipewire_format soundscaper_pipewire_read_format(const struct spa_pod *param,
	uint32_t expected_rate, uint32_t expected_channels)
{
	if (param == NULL) return (soundscaper_pipewire_format){ PIPEWIRE_FORMAT_PENDING, 0u };
	struct spa_audio_info_raw info = {0};
	if (spa_format_audio_raw_parse(param, &info) < 0) {
		return (soundscaper_pipewire_format){ PIPEWIRE_FORMAT_REFUSED, 0u };
	}
	if (info.format == SPA_AUDIO_FORMAT_F32 && info.rate == expected_rate && info.channels == expected_channels) {
		return (soundscaper_pipewire_format){ PIPEWIRE_FORMAT_EXACT, 0u };
	}
	const uint64_t offered = ((uint64_t)info.rate << 32u) | (uint64_t)info.channels;
	return (soundscaper_pipewire_format){ PIPEWIRE_FORMAT_REFUSED, offered };
}

static inline void soundscaper_pipewire_format_refusal_detail(char *detail, uint64_t offered,
	uint32_t expected_rate, uint32_t expected_channels)
{
	const uint32_t rate = (uint32_t)(offered >> 32u);
	const uint32_t channels = (uint32_t)offered;
	if (rate == 0u || channels == 0u) {
		snprintf(detail, SOUNDSCAPER_AUDIO_MAX_TEXT,
			"The PipeWire graph refused interleaved Float32 at the requested rate and channel count.");
		return;
	}
	snprintf(detail, SOUNDSCAPER_AUDIO_MAX_TEXT,
		"The PipeWire graph offered %u Hz with a %u-channel layout. "
		"Soundscaper requires interleaved Float32 at %u Hz with a %u-channel layout.",
		rate, channels, expected_rate, expected_channels);
}

#endif
