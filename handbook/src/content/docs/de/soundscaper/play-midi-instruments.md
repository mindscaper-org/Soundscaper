---
title: "MIDI über ein Instrument wiedergeben"
description: "Wählen Sie einen Synthesizer für MIDI-Noten und behalten Sie die bearbeitbare Darbietung."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"de"} -->

Wählen Sie einen Synthesizer für MIDI-Noten und behalten Sie die bearbeitbare Darbietung.

## Vor dem Start

Öffnen oder importieren Sie MIDI oder erstellen Sie eine neue Spur in Soundscaper. Die integrierten Wiedergabemöglichkeiten variieren je nach optional verfügbaren nativen Instrumenten. Native Plug-in-Instrumente benötigen die Desktop-App und ein passendes aktiviertes Plug-in.

## Schritte

1. Wählen Sie **Spuren > Neue Spur hinzufügen > MIDI-Spur (Beta)**, wenn Sie eine Spur benötigen.
2. Öffnen Sie **Fenster > Piano-Roll (Beta)**. Klicken Sie auf eine freie Stelle im Raster, um eine Note hinzuzufügen. Um eine Note zu entfernen, klicken Sie mit der rechten Maustaste darauf oder wählen Sie sie aus und drücken Sie **Delete** (Entf). Ziehen Sie einen Balken in der Anschlagstärke-Spur, um die Anschlagstärke der Note zu ändern.
3. Wählen Sie **Instrument** unter **Effekte** im Kopf der MIDI-Spur. Öffnen Sie bei einem nativen Instrument **Instrument settings**, um den Klang anzupassen und eine Voreinstellung zu speichern.
4. Starten Sie die Wiedergabe, prüfen Sie Noten und Ausklang und speichern Sie das Projekt. Öffnen Sie es erneut.

## Ergebnis prüfen

Das gewählte Instrument sollte zu hören sein, während die Noten in der Klavierrolle bearbeitbar bleiben. Einstellungen und Voreinstellungen des Instruments sollten beim erneuten Öffnen wiederhergestellt werden, sofern das benötigte Plug-in installiert ist.

## Beim Export andere MIDI-Kanäle zuweisen

Wählen Sie **Datei > Weitere Exporte > Export MIDI with channel mapping**, um den Ausgabekanal für jede Spur in der MIDI-Datei festzulegen. Bei der Wiedergabe im Projekt gelten weiterhin die bisherigen Kanalzuordnungen.

## Grenzen und Wiederherstellung

Native Instrumente werden für MIDI-Spuren angeboten, nicht für gewöhnliche Audiospuren. Eine gespeicherte Voreinstellung enthält weder die Plug-in-Binärdatei noch externe Bibliotheken. Mitgelieferte Instrumente sind in unterstützten Desktop-Paketen standardmäßig aktiviert; andere Instrumente benötigen möglicherweise den [Plug-in-Manager](/soundscaper/use-desktop-plugins/). Prüfen Sie Wiedergabe und Export auf dem Zielcomputer, bevor Sie sich auf denselben Klang verlassen.
