// SPDX-License-Identifier: AGPL-3.0-only

std::vector<OfflineEffectPlugin*> enabledOfflineEffects(te::Edit& edit)
{
	const auto isEnabled = [](auto* plugin)
	{
		return dynamic_cast<OfflineEffectPlugin*>(plugin) && plugin->isEnabled();
	};
	// The cache can retain detached plug-ins for Undo. Tracktion's traversal can
	// also return the same clip plug-in through its track and clip lists.
	if (!std::ranges::any_of(edit.getPluginCache().getPlugins(), isEnabled)) return {};
	std::vector<OfflineEffectPlugin*> effects;
	std::set<OfflineEffectPlugin*> visited;
	for (auto* plugin : te::getAllPlugins(edit, false))
		if (auto* effect = dynamic_cast<OfflineEffectPlugin*>(plugin); effect && effect->isEnabled() && visited.insert(effect).second)
			effects.push_back(effect);
	return effects;
}

class RenderBindings
{
public:
	~RenderBindings()
	{
		for (auto* effect : effects) effect->release();
	}

	void attach(te::Edit& edit, OfflineEffectHost* host, int rate)
	{
		for (auto* effect : enabledOfflineEffects(edit))
		{
			if (!host) throw std::invalid_argument("The Tracktion render requires its isolated effects");
			effects.push_back(effect);
			effect->bind(*host, rate, failed);
		}
	}

	int renderBlockSize() const noexcept
	{
		return effects.empty() ? nativeRenderBlockSize : isolatedEffectBlockSize;
	}

	std::atomic_bool failed{false};

private:
	std::vector<OfflineEffectPlugin*> effects;
};
