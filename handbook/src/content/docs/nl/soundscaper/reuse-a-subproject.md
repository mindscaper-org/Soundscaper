---
title: "Een opgeslagen project als gekoppelde audio hergebruiken"
description: "Plaats een opgeslagen project in een ander arrangement en neem latere wijzigingen over."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"nl"} -->

Plaats een opgeslagen project in een ander arrangement en neem latere wijzigingen over.

## Voordat je begint

Op de desktop, sla het kind op als een `.sscape` bestand. In de browser, sla het op in dezelfde lokale projectbibliotheek. Maak eerst het mixen af. Render en commit actieve native plug-in verwerking naar audio voordat je de achtergrond subproject renderer gebruikt.

## Stappen

1. Open de ouder. Op de desktop, kies **Bestand > Insert subproject** en selecteer het kindprojectbestand. In de browser, kies **Bestand > Subprojects**, selecteer het kind onder **Project to insert or relink**, kies vervolgens **Insert subproject**.
2. De gepubliceerde mix verschijnt op een nieuwe track. Open **Bestand > Subprojects** om de koppeling te beheren.
3. Selecteer de koppeling bij **Linked subprojects** en kies **Open subproject** om het onderliggende project te bewerken. Sla het op en ga terug naar het bovenliggende project om de bijgewerkte audio te beluisteren.
4. Kies **Pin current audio** om deze revisie vast te zetten, of **Make independent audio** om de koppeling met het onderliggende project te verbreken.

## Het resultaat controleren

De plaatsing in het bovenliggende project blijft op dezelfde positie wanneer het onderliggende project wordt bijgewerkt. Speel de audio na het vernieuwen af en controleer het begin en einde. Een kortere mix wordt binnen het oorspronkelijk gepubliceerde bereik met stilte aangevuld.

## Beperkingen en herstel

De gepubliceerde duur en kanaalindeling blijven vast; voeg een andere plaatsing toe voor een ander bereik. Een draagbaar ouderbestand bevat de geïnstalleerde audio, maar niet het bewerkbare kindproject. Verplaats het kind apart. Kies **Relink to project file** op de desktop of **Relink to selected project** in de browser. Cyclische koppelingen worden geweigerd.
