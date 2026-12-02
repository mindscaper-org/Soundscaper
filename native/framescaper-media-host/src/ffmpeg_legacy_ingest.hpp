// SPDX-License-Identifier: AGPL-3.0-only
#pragma once

#include "ffmpeg_media_engine.hpp"

namespace framescaper::media {

[[nodiscard]] engine_result execute_legacy_ingest(const invocation& job);

} // namespace framescaper::media
