---
title: "Je eerste Framescaper-project"
description: "Importeer video, maak een tijdlijnbewerking en bereid de sequentie voor op export."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"nl"} -->

## 1. Importeer een video

Kies **Bestand → Importeren** en selecteer een ondersteunde video. De geïmporteerde video en de geëxtraheerde audio komen in de Project Bin als één media-item en worden normaal gesproken op aangrenzende gekoppelde sporen geplaatst.

De originele video wordt opgeslagen als projectmedia. Posters en filmstripminiaturen zijn wegwerpbare previews en kunnen opnieuw worden gegenereerd.

Kies op desktop **Bestand > CineForm importeren als MP4** om een CineForm-MOV te bewerken. Hiervoor is een compatibele externe FFmpeg-installatie nodig, geconfigureerd via **Bewerken > Voorkeuren > Algemeen**. Het project slaat een SDR H.264-kopie op met AAC van de eerste audiotrack, indien aanwezig. De geselecteerde MOV blijft op schijf.

## 2. Bekijk bron en volgorde

Gebruik de Bronmonitor om materiaal te inspecteren voordat u het plaatst of aanpast. Gebruik de Video-preview om de samengestelde volgorde te inspecteren.

Gekoppelde beeld- en geluidsbewerkingen verplaatsen, splitsen, knippen en strekken zich samen, tenzij u ze expliciet ontkoppelt. Speel over elke bewerking om zowel beeld als geluid te verifiëren.

## 3. Arrangeer en voltooi

Gebruik de bewerkingsopdrachten van de tijdlijn voor gewone knip- en verplaatsbewerkingen. Framescaper biedt ook videoeffecten, geometrie, compositing, geneste volgordes en multicamera-opdrachten wanneer de huidige selectie deze ondersteunt.

Sla het lokale project op en ga vervolgens verder naar [video-export](/framescaper/video-export/).
