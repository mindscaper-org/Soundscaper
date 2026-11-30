// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <juce_core/juce_core.h>
#include <functional>

namespace soundscaper::tracktion_backend
{
class Session;
class OfflineEffectHost;
juce::var dispatch(Session&, const juce::File& exchange, const juce::File& clipboard, const juce::var& request,
                   OfflineEffectHost* = nullptr, OfflineEffectHost* playbackEffects = nullptr,
                   const std::function<void(float)>& reportRenderProgress = {});
}
