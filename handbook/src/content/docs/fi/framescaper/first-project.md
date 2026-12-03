---
title: "Ensimmäinen Framescaper-työsi"
description: "Tuo video, tee aikajana-muokkaus ja valmista sekvenssi vientiä varten."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"qwen3.8:latest","modelDigest":"22130167c4c20e20c7b71454612966ca8e8171e9b3cc8ab6ce8aa6cbfec79643"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"fi"} -->

## 1. Tuo video

Valitse **Tiedosto → Tuo** ja valitse tuettu video. Tuotu video ja sen eristetty ääni tulevat projektikansioon yhtenä mediana ja sijoitetaan yleensä vierekkäisiin linkattuihin raidoihin.

Alkuperäinen video tallennetaan projektimediana. Postarit ja filmstrippin pienois kuvat ovat karkotettavia esikatseluja, ja ne voidaan generoida uudelleen.

Valitse työpöytäsovelluksessa **Tiedosto > Tuo CineForm MP4-tiedostona** muokataksesi CineForm MOV -tiedostoa. Tämä edellyttää yhteensopivaa ulkoista FFmpeg-asennusta, joka määritetään kohdassa **Muokkaa > Asetukset > Yleiset**. Projekti tallentaa SDR H.264 -kopion, jossa on AAC ensimmäisestä ääniraidasta, jos sellainen on. Valittu MOV jää levylle.

## 2. Tarkista lähde ja sekvenssi

Käytä Lähdevalvontaa materiaalin tarkistamiseen ennen sen sijoittamista tai säätämistä. Käytä Videoesikatselua koostetun sekvenssin tarkistamiseen.

Linkatut kuvan ja äänen muokkaukset siirtyvät, jaetaan, leikataan ja venytetään yhdessä, ellei niitä erikseen linkiteta. Toista jokainen muokkaus varmistaaksesi sekä kuvan että äänen.

## 3. Järjestä ja viimeistele

Käytä aikajanan muokkauskomentoja tavallisissa leikkauksissa ja siirroissa. Framescaper paljastaa myös videoefektit, geometrian, komposiition, sisäkkäiset sekvenssit ja monikamerakomennot, jos nykyinen valinta tukee niitä.

Tallenna paikallinen projekti ja jatka [videovientiin](/framescaper/video-export/).
