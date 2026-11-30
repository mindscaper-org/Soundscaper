// SPDX-License-Identifier: AGPL-3.0-only

std::pair<int, int> Session::State::playbackEffectFormat() const
{
	const auto& devices = engine.getDeviceManager();
	const auto rate = devices.getSampleRate();
	return {rate >= 8000 && rate <= 192000 ? static_cast<int>(std::lround(rate)) : 0, devices.getBlockSize()};
}

bool Session::preparePlaybackEffects(OfflineEffectHost& host)
{
	auto& s = *state;
	s.requireNoRecording();
	if (isPlaying()) throw std::invalid_argument("Stop Tracktion before preparing its live effects");
	const auto [rate, frames] = s.playbackEffectFormat();
	const auto effects = enabledOfflineEffects(*s.edit);
	if (effects.empty() && s.playbackEffects.empty()) return false;
	auto& transport = s.edit->getTransport();
	transport.freePlaybackContext();
	s.clearPlaybackEffects();
	std::vector<std::pair<OfflineEffectPlugin*, std::unique_ptr<PlaybackEffectProcessor>>> prepared;
	if (!effects.empty())
	{
		if ((!s.playback && !s.hasSystemOutput()) || rate < 8000 || rate > 192000 || frames < 1 || frames > 8192)
			throw std::invalid_argument("Prepare a Tracktion playback device before opening live effects");
		static_assert(playbackEffectBlockFrames == isolatedEffectBlockSize);
		for (auto* effect : effects)
			prepared.emplace_back(effect, std::make_unique<PlaybackEffectProcessor>(effect->open(host, rate), rate, frames));
	}
	s.playbackEffects.reserve(prepared.size());
	for (auto& [effect, processor] : prepared)
	{
		effect->playback = std::move(processor);
		s.playbackEffects.emplace_back(effect);
	}
	transport.ensureContextAllocated();
	return !prepared.empty();
}

int Session::servicePlaybackEffects()
{
	if (!isPlaying()) return 0;
	auto& s = *state;
	try
	{
		int processed = 0;
		for (const auto& plugin : s.playbackEffects)
			processed += static_cast<OfflineEffectPlugin*>(plugin.get())->playback->service();
		return processed;
	}
	catch (...)
	{
		stop();
		throw std::invalid_argument("An isolated Tracktion effect failed during live playback");
	}
}

void Session::releasePlaybackModels()
{
	auto& s = *state;
	if (isPlaying() || !std::ranges::any_of(s.playbackEffects,
		[](const auto& effect) { return dynamic_cast<AiDenoisePlugin*>(effect.get()) != nullptr; })) return;
	s.edit->getTransport().freePlaybackContext();
	s.clearPlaybackEffects();
}

void Session::State::clearPlaybackEffects()
{
	for (const auto& plugin : playbackEffects) static_cast<OfflineEffectPlugin*>(plugin.get())->playback.reset();
	playbackEffects.clear();
}

void Session::State::resetPlaybackEffectClock() noexcept
{
	for (const auto& plugin : playbackEffects) static_cast<OfflineEffectPlugin*>(plugin.get())->playback->beginEpoch();
}
