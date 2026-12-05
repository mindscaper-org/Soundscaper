---
title: "Gesproken audio bewerken via het transcript"
description: "Selecteer woorden in een getimed transcript om de bijbehorende audio te vinden en te bewerken."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"nl"} -->

Selecteer woorden in een getimed transcript om de bijbehorende audio te vinden en te bewerken.

## Voordat je begint

Open een project met spraak. Voor het genereren van een nieuw transcript heb je de desktopapp, een compatibel geïnstalleerd lokaal model en je uitdrukkelijke toestemming nodig. Een bestaand transcript met tijdcodes kun je gebruiken zonder het opnieuw te genereren.

## Stappen

1. Open **Bewerken > Transcript-based editing**.
2. Kies indien beschikbaar **Generate transcript** en volg de model- en toestemmingsvragen. Wacht tot de audiotracks klaar zijn met verwerken.
3. Klik op een woord om naar de audio te gaan. Dubbelklik op een woord om het te selecteren en controleer daarna het gemarkeerde tijdlijnbereik.
4. Druk met de focus in het transcript op **Backspace** of **Verwijderen** om de geselecteerde woorden en bijbehorende audio te verwijderen. Luister naar de overgang en gebruik zo nodig **Ongedaan maken**.

## Het resultaat controleren

Het transcript en de audio worden samen bewerkt. De geselecteerde passage wordt zichtbaar zonder dat het zoomniveau verandert. Sla op, sluit het paneel en open het opnieuw om verder te werken met het bewaarde transcript.

## Splits de opname per spreker

1. Selecteer in de desktop-app de opname waarvan een transcript bestaat. Open **Analyse > Spraak > Sprekers identificeren**, analyseer de opname en pas **Transcript met toeschrijving** toe in de resultaatcontrole.
2. Selecteer de audioclip of het bijbehorende spoor en kies **Bewerken > Split by Speaker**. Voor iedere gedetecteerde spreker verschijnt een bewerkbaar spoor met clips op hun oorspronkelijke tijdlijnposities.
3. Hef de demping op van de sprekersporen die je wilt horen. Demp het oorspronkelijke spoor om alleen het resultaat van de splitsing te beluisteren. Gebruik **Ongedaan maken** om alle nieuwe sporen tegelijk te verwijderen.

De webeditor kan een opname splitsen als het transcript al sprekerstoewijzingen bevat. Elke clip bevat de opname zoals die in dat segment klinkt, inclusief stemmen die elkaar overlappen.

## Render audio met het transcript {#render-audio-with-its-transcript}

Kies **Tracks > Mixen & renderen** om sporen samen met hun bestaande transcripties te renderen. De gerenderde clips tonen de tekst met tijdcodes in **Bewerken > Transcript-based editing**, ook bij overlappende spraak in een mix. De transcripties blijven aan de gerenderde clips gekoppeld wanneer je het project opslaat en opnieuw opent.

## Beperkingen en herstel

Transcripties en woordtiming kunnen onjuist zijn: luister voordat je iets verwijdert. De webeditor vermeldt dat transcriptgeneratie alleen op desktop beschikbaar is; er wordt geen model gedownload of gestart. Een transcript is een hulpmiddel bij het bewerken, geen gegarandeerd woordelijk verslag. Bewaar een [momentopname](/soundscaper/save-session-snapshots/) voordat je veel dialoog wegsnijdt.
