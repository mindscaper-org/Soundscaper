// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace tracktion::inline engine
{
inline bool soundscaperHasShortPlaybackLoop (const TransportControl& transport)
{
    const auto loop = transport.getLoopRange();
    return transport.looping && loop.getEnd() < loop.getStart() + TimeDuration::fromSeconds (0.01);
}

inline bool soundscaperPlaybackLoops (const TransportControl& transport)
{
    return transport.soundscaperSelectionEndSeconds.load (std::memory_order_relaxed) < 0.0
        && transport.looping && ! soundscaperHasShortPlaybackLoop (transport);
}
}
