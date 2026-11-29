# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_shaped_fades source destination)
	set(graph "modules/tracktion_engine/playback/graph")
	set(header "${graph}/tracktion_FadeInOutNode.h")
	soundscaper_read_tracktion_source("${source}" "${header}"
		"06c82a663254d48e0d72a37f7d092c0ebc7048572626a4f64260b75a86b20475" code)
	string(REPLACE "bool clearSamplesOutsideFade);"
		"bool clearSamplesOutsideFade, double inExponent = 1.0, double outExponent = 1.0);" code "${code}")
	string(REPLACE "    bool clearExtraSamples = true;"
		"    double fadeInExponent, fadeOutExponent;\n    bool clearExtraSamples = true;" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${header}" CONTENT "${code}" @ONLY)

	set(impl "${graph}/tracktion_FadeInOutNode.cpp")
	soundscaper_read_tracktion_source("${source}" "${impl}"
		"5968c52dcc0bdcc341ae240e40211aab4049467d9a82c8930157ab628cff0a73" code)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-shaped-fade.inc"
		"${destination}/${graph}/soundscaper_shaped_fade.inc" COPYONLY)
	string(REPLACE "namespace fade_utils\n{"
		"namespace fade_utils\n{\n#include \"soundscaper_shaped_fade.inc\"" code "${code}")
	string(REPLACE "bool clearExtraSamples)" "bool clearExtraSamples, double inExponent, double outExponent)" code "${code}")
	string(REPLACE "AudioFadeCurve::applyCrossfadeSection (buffer,"
		"applyFade (buffer," code "${code}")
	string(REPLACE "                                                       fadeInType,\n"
		"                                                       fadeInType, inExponent,\n" code "${code}")
	string(REPLACE "                                                       fadeOutType,\n"
		"                                                       fadeOutType, outExponent,\n" code "${code}")
	string(REPLACE "bool clearSamplesOutsideFade)"
		"bool clearSamplesOutsideFade, double inExponent, double outExponent)" code "${code}")
	string(REPLACE "      clearExtraSamples (clearSamplesOutsideFade)"
		"      fadeInExponent (inExponent), fadeOutExponent (outExponent),\n      clearExtraSamples (clearSamplesOutsideFade)" code "${code}")
	string(REPLACE "                                clearExtraSamples);"
		"                                clearExtraSamples, fadeInExponent, fadeOutExponent);" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${impl}" CONTENT "${code}" @ONLY)
endfunction()
