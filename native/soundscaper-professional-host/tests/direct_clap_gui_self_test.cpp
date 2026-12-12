/* SPDX-License-Identifier: AGPL-3.0-only */

#include "direct_clap_gui.h"

#include <cstdio>

namespace {

struct Fixture {
	bool acceptCreation = true;
	bool created = false;
	unsigned int shows = 0u;
	unsigned int destructions = 0u;
};

Fixture &fixture(const clap_plugin_t *plugin) { return *static_cast<Fixture *>(plugin->plugin_data); }

bool CLAP_ABI supports(const clap_plugin_t *, const char *, bool floating) { return floating; }

bool CLAP_ABI create(const clap_plugin_t *plugin, const char *, bool)
{
	auto &state = fixture(plugin);
	if (!state.acceptCreation || state.created) return false;
	state.created = true;
	return true;
}

bool CLAP_ABI show(const clap_plugin_t *plugin) { return ++fixture(plugin).shows > 1u; }

bool CLAP_ABI hide(const clap_plugin_t *) { return true; }

void CLAP_ABI destroy(const clap_plugin_t *plugin)
{
	auto &state = fixture(plugin);
	state.created = false;
	++state.destructions;
}

} // namespace

int main()
{
	Fixture state;
	clap_plugin_t plugin{};
	plugin.plugin_data = &state;
	clap_plugin_gui_t gui{};
	gui.is_api_supported = supports;
	gui.create = create;
	gui.show = show;
	gui.hide = hide;
	gui.destroy = destroy;
	const auto open = [&] { return soundscaper::showClapFloatingWindow(&plugin, gui, CLAP_WINDOW_API_X11); };

	auto malformed = gui;
	malformed.destroy = nullptr;
	if (soundscaper::showClapFloatingWindow(&plugin, malformed, CLAP_WINDOW_API_X11)
		|| state.created || state.shows != 0u) return 1;
	malformed = gui;
	malformed.hide = nullptr;
	if (soundscaper::showClapFloatingWindow(&plugin, malformed, CLAP_WINDOW_API_X11)
		|| state.created || state.shows != 0u) return 1;
	state.acceptCreation = false;
	if (open() || state.shows != 0u || state.destructions != 0u) return 1;
	state.acceptCreation = true;
	if (open() || state.created || state.shows != 1u || state.destructions != 1u) {
		std::fputs("A failed show left the created CLAP GUI allocated.\n", stderr);
		return 1;
	}
	if (!open() || !state.created || state.shows != 2u || state.destructions != 1u) {
		std::fputs("A CLAP GUI retry did not retain the successfully shown window.\n", stderr);
		return 1;
	}
	gui.destroy(&plugin);
	return 0;
}
