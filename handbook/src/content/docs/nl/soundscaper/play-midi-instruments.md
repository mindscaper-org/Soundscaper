---
title: "MIDI afspelen met een instrument"
description: "Kies een synthesizer voor MIDI-noten en behoud de uitvoering als bewerkbaar materiaal."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"nl"} -->

Kies een synthesizer voor MIDI-noten en behoud de uitvoering als bewerkbaar materiaal.

## Voordat je begint

Open of importeer MIDI, of maak een nieuwe track in Soundscaper. De ingebouwde afspeelopties verschillen van optionele native instrumenten. Voor native plug-ininstrumenten heb je de desktopapp en de bijbehorende ingeschakelde plug-in nodig.

## Stappen

1. Kies **Tracks > Nieuwe track toevoegen > MIDI track (beta)** als je een track nodig hebt.
2. Open **Venster > Piano roll (beta)**. Klik op een lege plek op het raster om een noot toe te voegen. Klik met de rechtermuisknop op een noot om deze te verwijderen, of selecteer deze en druk op **Delete**. Sleep een balk in de velocity-lane om te veranderen hoe hard een noot wordt gespeeld.
3. Kies **Instrument** onder **Effecten** in de MIDI-track header. Voor een native instrument, open **Instrument settings** om het geluid aan te passen en een preset op te slaan.
4. Start het afspelen, controleer de noten en sustain en sla het project op. Open het daarna opnieuw.

## Het resultaat controleren

Je hoort het geselecteerde instrument terwijl de noten bewerkbaar blijven in de pianorol. De instrumentinstellingen en presets horen na het opnieuw openen terug te komen als de vereiste plug-in is geïnstalleerd.

## Exporteer met verschillende MIDI-kanalen

Kies **Bestand > Overige exports > Export MIDI with channel mapping** om het uitvoer-kanaal voor elke track in het MIDI-bestand toe te wijzen. Afspelen in het project behoudt de bestaande kanaaltoewijzingen.

## Beperkingen en herstel

Native instrumenten zijn beschikbaar op MIDI-tracks, niet op gewone audiotracks. Een opgeslagen preset bevat niet het plug-inbestand of de externe bibliotheken. Gebundelde instrumenten zijn standaard ingeschakeld in ondersteunde desktopinstallatiepakketten; voor andere instrumenten heb je mogelijk [Plugin Manager](/soundscaper/use-desktop-plugins/) nodig. Controleer het afspelen en exporteren op de doelcomputer voordat je op hetzelfde timbre vertrouwt.
