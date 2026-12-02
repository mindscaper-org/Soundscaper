---
title: "Ein gespeichertes Projekt als verknüpftes Audio wiederverwenden"
description: "Fügen Sie ein gespeichertes Projekt in ein anderes Arrangement ein und übernehmen Sie spätere Änderungen."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"de"} -->

Fügen Sie ein gespeichertes Projekt in ein anderes Arrangement ein und übernehmen Sie spätere Änderungen.

## Vor dem Start

Speichern Sie das untergeordnete Projekt in der Desktop-App als `.sscape`-Datei und im Browser in derselben lokalen Projektbibliothek. Stellen Sie den Mix fertig. Rendern und übernehmen Sie aktive native Plug-in-Verarbeitung in das Audio, bevor Sie den Subprojekt-Renderer im Hintergrund verwenden.

## Schritte

1. Öffnen Sie das übergeordnete Projekt. Wählen Sie in der Desktop-App **Datei > Insert subproject** und dann die untergeordnete Projektdatei. Wählen Sie im Browser **Datei > Subprojects**, dann das untergeordnete Projekt unter **Project to insert or relink** und schließlich **Insert subproject**.
2. Der veröffentlichte Mix erscheint auf einer neuen Spur. Öffnen Sie **Datei > Subprojects**, um die Verknüpfung zu verwalten.
3. Wählen Sie den Link unter **Linked subprojects** und klicken Sie auf **Open subproject**, um das untergeordnete Projekt zu bearbeiten. Speichern Sie es und kehren Sie zum übergeordneten Projekt zurück, um das aktualisierte Audio anzuhören.
4. Wählen Sie **Pin current audio**, um diese Fassung zu behalten, oder **Make independent audio**, wenn das Projekt dem untergeordneten Projekt nicht mehr folgen soll.

## Ergebnis prüfen

Die Position im übergeordneten Projekt bleibt beim Aktualisieren des untergeordneten Projekts unverändert. Spielen Sie das Audio nach der Aktualisierung ab und prüfen Sie Anfang und Ende. Ein kürzerer untergeordneter Mix wird innerhalb der ursprünglich veröffentlichten Länge mit Stille aufgefüllt.

## Grenzen und Wiederherstellung

Die veröffentlichte Dauer und Kanalbelegung bleiben fest. Fügen Sie für einen anderen Bereich eine weitere Platzierung ein. Eine portable Datei des übergeordneten Projekts enthält das eingebettete Audio. Übertragen Sie das bearbeitbare untergeordnete Projekt separat. Wählen Sie in der Desktop-App **Relink to project file** oder im Browser **Relink to selected project**. Zyklische Verknüpfungen werden abgelehnt.
