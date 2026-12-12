/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_DIRECT_CLAP_GUI_H
#define SOUNDSCAPER_DIRECT_CLAP_GUI_H

#include <clap/ext/gui.h>

namespace soundscaper {

inline bool showClapFloatingWindow(const clap_plugin_t *plugin, const clap_plugin_gui_t &gui, const char *api)
{
	if (!gui.is_api_supported || !gui.create || !gui.show || !gui.hide || !gui.destroy) return false;
	if (!gui.is_api_supported(plugin, api, true) || !gui.create(plugin, api, true)) return false;
	if (gui.show(plugin)) return true;
	gui.destroy(plugin);
	return false;
}

} // namespace soundscaper

#endif
