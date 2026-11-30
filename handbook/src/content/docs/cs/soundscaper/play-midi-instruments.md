---
title: "Přehrávat MIDI přes nástroj"
description: "Zvolte syntezátor pro MIDI noty a zachovejte upravitelný hudební výkon."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"cs"} -->

Zvolte syntezátor pro MIDI noty a zachovejte upravitelný hudební výkon.

## Než začnete

Otevřete nebo importujte MIDI, případně v aplikaci Soundscaper vytvořte novou stopu. Integrované možnosti přehrávání se liší podle volitelných nativních nástrojů. Nativní plug-inové nástroje vyžadují desktopovou aplikaci a zapnutý odpovídající plug-in.

## Postup

1. Potřebujete-li stopu, zvolte **Stopy > Přidat novou stopu > MIDI track (beta)**.
2. Otevřete **Okno > Piano roll (beta)**. Klikněte na prázdné místo na mřížce pro přidání noty. Klikněte pravým tlačítkem myši na notu pro její odstranění, nebo ji vyberte a stiskněte **Delete**. Přetáhněte lištu v oblasti rychlosti pro změnu síly, s jakou je nota přehrávána.
3. Vyberte **Instrument** pod **Efekty** v záhlaví MIDI stopy. Pro nativní nástroj otevřete **Instrument settings** pro úpravu jeho zvuku a uložení předvolby.
4. Spusťte přehrávání, zkontrolujte noty i doznívání, uložte projekt a znovu jej otevřete.

## Kontrola výsledku

Měli byste slyšet zvolený nástroj, přičemž noty zůstanou upravitelné v klavírním editoru. Nastavení a předvolby nástroje se po opětovném otevření obnoví, pokud je potřebný plug-in nainstalován.

## Export s různými MIDI kanály

Vyberte **Soubor > Exportovat jiné > Export MIDI with channel mapping** pro přiřazení výstupního kanálu pro každou stopu v MIDI souboru. Přehrávání v projektu si ponechává stávající přiřazení kanálů.

## Omezení a obnova

Nativní nástroje jsou dostupné na MIDI stopách, nikoli na běžných zvukových stopách. Uložená předvolba nezahrnuje binární soubor plug-inu ani jeho externí knihovny. Přibalené nástroje jsou ve podporovaných desktopových balíčcích zapnuté ve výchozím stavu; jiné mohou vyžadovat [Správce plug-inů](/soundscaper/use-desktop-plugins/). Než se spolehnete na stejnou barvu zvuku, ověřte přehrávání i export na cílovém počítači.
