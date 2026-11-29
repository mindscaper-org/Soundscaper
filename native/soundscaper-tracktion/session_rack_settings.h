// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_request.h"

#include <atomic>
#include <optional>
#include <type_traits>

namespace soundscaper::tracktion_backend
{
// Publish a bounded settings packet on the message thread. The audio thread
// keeps its current settings if the publisher is busy.
template <typename Settings>
class RackSettingsMailbox
{
public:
	void store(Settings settings)
	{
		const juce::SpinLock::ScopedLockType hold(lock);
		if (settings == current) return;
		current = settings;
		pending.store(true, std::memory_order_release);
	}

	Settings initialise()
	{
		const juce::SpinLock::ScopedLockType hold(lock);
		pending.store(false, std::memory_order_relaxed);
		return current;
	}

	std::optional<Settings> take()
	{
		if (!pending.load(std::memory_order_acquire)) return {};
		const juce::SpinLock::ScopedTryLockType hold(lock);
		if (!hold.isLocked()) return {};
		pending.store(false, std::memory_order_relaxed);
		return current;
	}

private:
	Settings current {};
	juce::SpinLock lock;
	std::atomic<bool> pending { false };
};

template <typename Source>
double rackSetting(const Source& source, const char* field, double low, double high)
{
	if constexpr (std::is_same_v<Source, juce::DynamicObject>)
	{
		const auto& value = source.getProperty(field);
		if (!value.isDouble() && !value.isInt() && !value.isInt64())
			throw std::invalid_argument("The Tracktion effect parameter must be numeric");
	}
	const auto number = static_cast<double>(source.getProperty(field));
	if (!std::isfinite(number) || number < low || number > high)
		throw std::invalid_argument("The Tracktion effect parameter is out of range");
	return number;
}
}
