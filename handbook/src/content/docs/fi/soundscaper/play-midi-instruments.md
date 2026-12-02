---
title: "Toista MIDIä soittimella"
description: "Valitse MIDI-nuoteille syntetisaattori ja säilytä muokattava esitys."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"fi"} -->

Valitse MIDI-nuoteille syntetisaattori ja säilytä muokattava esitys.

## Ennen aloitusta

Avaa tai tuo MIDI tai luo uusi raita Soundscaperissa. Sisäiset toistovaihtoehdot vaihtelevat valinnaisten natiivisoitinten mukaan. Natiiviliitännäissoittimet vaativat työpöytäsovelluksen ja käyttöön otetun vastaavan liitännäisen.

## Vaiheet

1. Lisää tarvittaessa raita valitsemalla **Raidat > Lisää uusi raita > MIDI track (beta)**.
2. Avaa **Ikkuna > Piano roll (beta)**. Lisää nuotti napsauttamalla tyhjää kohtaa ruudukossa. Poista nuotti napsauttamalla sitä hiiren kakkospainikkeella tai valitsemalla se ja painamalla **Delete**. Vedä palkkia nopeusradalla muuttaaksesi sen, kuinka kovaa nuottia soitetaan.
3. Valitse **Instrument** kohdasta **Tehosteet** MIDI-raidan otsikossa. Natiivi instrumentti avaa **Instrument settings** äänen säätämiseksi ja esiasetuksen tallentamiseksi.
4. Aloita toisto, tarkista nuotit ja sointi, tallenna projekti ja avaa se uudelleen.

## Tuloksen tarkistaminen

Valitun soittimen pitäisi kuulua, ja nuottien tulee säilyä muokattavina pianorullassa. Soittimen asetukset ja esiasetukset palautuvat projektia avattaessa, jos tarvittava liitännäinen on asennettuna.

## Vie eri MIDI-kanavilla

Valitse **Tiedosto > Muut viennit > Export MIDI with channel mapping** määrittääksesi ulostulokanavan kullekin raidalle MIDI-tiedostossa. Projektin toisto säilyttää nykyiset kanavan määritykset.

## Rajoitukset ja palautus

Natiivisoittimet ovat saatavilla MIDI-raidoille, eivät tavallisille ääniraidoille. Tallennettu esiasetus ei sisällä liitännäisen binaaria tai sen ulkoisia kirjastoja. Mukana toimitetut soittimet ovat käytössä tuetuissa työpöytäpaketeissa oletusarvoisesti; muut saattavat vaatia [Liitännäisten hallintaa](/soundscaper/use-desktop-plugins/). Tarkista toisto ja vienti kohdetietokoneessa ennen kuin luotat samaan sointiin.
