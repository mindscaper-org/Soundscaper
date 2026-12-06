---
title: "Gesprochene Audiodaten anhand des Transkripts schneiden"
description: "Wählen Sie Wörter in einem zeitcodierten Transkript aus, um das zugehörige Audio zu finden und zu bearbeiten."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"de"} -->

Wählen Sie Wörter in einem zeitcodierten Transkript aus, um das zugehörige Audio zu finden und zu bearbeiten.

## Vor dem Start

Öffnen Sie ein Projekt mit Sprache. Zum Erstellen eines neuen Transkripts sind die Desktop-App, ein kompatibles installiertes lokales Modell und Ihre ausdrückliche Zustimmung erforderlich. Ein vorhandenes zeitcodiertes Transkript können Sie ohne erneute Erstellung verwenden.

## Schritte

1. Öffnen Sie **Bearbeiten > Transcript-based editing**.
2. Wählen Sie **Generate transcript**, wenn verfügbar, und folgen Sie den Hinweisen zu Modell und Berechtigungen. Warten Sie, bis die Verarbeitung der Audiospuren abgeschlossen ist.
3. Klicken Sie auf ein Wort, um zu dessen Audio zu springen. Doppelklicken Sie, um es auszuwählen, und prüfen Sie anschließend den hervorgehobenen Zeitleistenbereich.
4. Drücken Sie bei aktivem Transkript **Backspace** oder **Löschen**, um die ausgewählten Wörter und das zugehörige Audio zu entfernen. Hören Sie den Übergang ab und wählen Sie bei Bedarf **Rückgängig**.

## Ergebnis prüfen

Transkript und Audiobearbeitung werden gemeinsam verändert. Der gewählte Abschnitt wird sichtbar, ohne dass sich der Zoom ändert. Speichern Sie, schließen Sie das Bedienfeld und öffnen Sie es erneut, um das erhaltene Transkript weiterzuverwenden.

## Die Aufnahme nach Sprechern aufteilen

1. Wählen Sie in der Desktop-App die transkribierte Aufnahme aus. Öffnen Sie **Analyse > Sprache > Sprecher erkennen**, analysieren Sie die Aufnahme und übernehmen Sie in der Ergebnisprüfung **Transkript mit Sprecherzuordnung**.
2. Wählen Sie den Audioclip oder seine Spur aus und wählen Sie **Bearbeiten > Split by Speaker**. Für jeden erkannten Sprecher wird eine bearbeitbare Spur mit Clips an ihren ursprünglichen Positionen auf der Zeitleiste angelegt.
3. Heben Sie die Stummschaltung der gewünschten Sprecherspuren auf. Schalten Sie die Originalspur stumm, um nur die Aufteilung zu hören. Mit **Rückgängig** entfernen Sie alle neuen Spuren gemeinsam.

Der Web-Editor kann eine Aufnahme mit einem bereits zugeordneten Transkript aufteilen. Jeder Clip enthält die Aufnahme so, wie sie im jeweiligen Abschnitt zu hören ist, einschließlich gleichzeitig sprechender Personen.

## Audio mit Transkript rendern {#render-audio-with-its-transcript}

Wählen Sie **Spuren > Mischen & rendern**, um Spuren mit ihren vorhandenen Transkripten zu rendern. Die gerenderten Clips zeigen den zeitcodierten Text in **Bearbeiten > Transcript-based editing**, auch wenn sich Stimmen in der Mischung überlagern. Die Transkripte bleiben beim Speichern und erneuten Öffnen des Projekts mit den gerenderten Clips verknüpft.

## Grenzen und Wiederherstellung

Transkription und Wortzeitangaben können falsch sein – hören Sie das Audio vor dem Löschen ab. Der Web-Editor weist darauf hin, dass die Generierung nur auf dem Desktop möglich ist; er lädt kein Modell herunter und führt keines aus. Ein Transkript ist eine Bearbeitungshilfe, kein garantiert wortgetreues Protokoll. Sichern Sie vor umfangreichen Dialogschnitten eine [Momentaufnahme](/soundscaper/save-session-snapshots/).
