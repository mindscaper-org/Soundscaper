---
title: "Znovu použít uložený projekt jako propojený zvuk"
description: "Vložte uložený projekt do jiného aranžmá a přebírejte jeho pozdější úpravy."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"cs"} -->

Vložte uložený projekt do jiného aranžmá a přebírejte jeho pozdější úpravy.

## Než začnete

Na desktopu uložte podprojekt jako `.sscape` soubor. V prohlížeči jej uložte do stejné lokální projektové knihovny. Nejprve dokončete jeho mix. Před použitím podprojekčního renderu na pozadí vykreslete a potvrďte aktivní nativní zpracování pluginu do zvuku.

## Postup

1. Otevřete nadprojekt. Na desktopu zvolte **Soubor > Insert subproject** a vyberte soubor podprojektu. V prohlížeči zvolte **Soubor > Subprojects**, vyberte podprojekt pod **Project to insert or relink** a poté zvolte **Insert subproject**.
2. Publikovaný mix se objeví na nové stopě. Otevřete **Soubor > Subprojects** pro správu propojení.
3. V části **Linked subprojects** vyberte odkaz a zvolte **Open subproject**, abyste upravili podřízený projekt. Uložte ho a vraťte se do nadřazeného projektu, kde si poslechnete aktualizovaný zvuk.
4. Zvolte **Pin current audio**, chcete-li tuto verzi zachovat, nebo **Make independent audio**, pokud už se nemá řídit podřízeným projektem.

## Kontrola výsledku

Umístění v nadřazeném projektu zůstane při aktualizaci podřízeného projektu stejné. Po aktualizaci přehrání zkontrolujte na začátku i na konci. Kratší mix podřízeného projektu je v rozsahu původní zveřejněné délky doplněn tichem.

## Omezení a obnova

Publikovaná délka a rozvržení kanálů zůstávají pevné; vložte další umístění pro jiný rozsah. Přenosný soubor nadprojektu obsahuje nainstalovaný zvuk, ale ne upravitelný projekt podprojektu. Přeneste podprojekt samostatně. Zvolte **Relink to project file** na desktopu nebo **Relink to selected project** v prohlížeči. Cyklické odkazy jsou zamítnuty.
