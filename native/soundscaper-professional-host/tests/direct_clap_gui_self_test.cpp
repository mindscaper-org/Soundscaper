/* SPDX-License-Identifier: AGPL-3.0-only */

#include "direct_clap_gui.h"

#include <cstdio>
#include <cstring>

namespace {

struct Fixture {
	const char *api = CLAP_WINDOW_API_X11;
	const char *preferredApi = CLAP_WINDOW_API_WAYLAND;
	bool preferredFloating = true;
	bool acceptCreation = true;
	bool created = false;
	unsigned int preferenceQueries = 0u;
	unsigned int shows = 0u;
	unsigned int destructions = 0u;
};

Fixture &fixture(const clap_plugin_t *plugin) { return *static_cast<Fixture *>(plugin->plugin_data); }

bool CLAP_ABI supports(const clap_plugin_t *plugin, const char *api, bool floating)
{
	return floating && api != nullptr && std::strcmp(api, fixture(plugin).api) == 0;
}

bool CLAP_ABI preferred(const clap_plugin_t *plugin, const char **api, bool *floating)
{
	auto &state = fixture(plugin);
	++state.preferenceQueries;
	*api = state.preferredApi;
	*floating = state.preferredFloating;
	return true;
}

bool CLAP_ABI create(const clap_plugin_t *plugin, const char *api, bool floating)
{
	auto &state = fixture(plugin);
	if (!state.acceptCreation || state.created || !supports(plugin, api, floating)) return false;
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
	gui.get_preferred_api = preferred;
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
	if (!open() || !state.created || state.shows != 2u || state.destructions != 1u || state.preferenceQueries != 0u) {
		std::fputs("A CLAP GUI retry did not retain the successfully shown window.\n", stderr);
		return 1;
	}
	gui.destroy(&plugin);

	Fixture wayland{.api = CLAP_WINDOW_API_WAYLAND, .preferredFloating = false};
	plugin.plugin_data = &wayland;
	auto noPreference = gui;
	noPreference.get_preferred_api = nullptr;
	if (soundscaper::showClapFloatingWindow(&plugin, noPreference, CLAP_WINDOW_API_X11)
		|| open() || wayland.created || wayland.shows != 0u) return 1;
	wayland.preferredFloating = true;
	wayland.preferredApi = CLAP_WINDOW_API_X11;
	if (open() || wayland.created || wayland.shows != 0u) return 1;
	wayland.preferredApi = CLAP_WINDOW_API_WAYLAND;
	if (open() || wayland.created || wayland.shows != 1u || wayland.destructions != 1u
		|| !open() || !wayland.created || wayland.shows != 2u || wayland.destructions != 1u) {
		std::fputs("The supported floating preference did not preserve the CLAP GUI lifecycle.\n", stderr);
		return 1;
	}
	gui.destroy(&plugin);
	return 0;
}
