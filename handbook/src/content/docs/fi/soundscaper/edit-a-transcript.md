---
title: "Leikkaa puhuttua ääntä litteroinnin avulla"
description: "Valitse sanoja ajastetusta litteroinnista siirtyäksesi ääneen ja muokataksesi sitä."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"fi"} -->

Valitse sanoja ajastetusta litteroinnista siirtyäksesi ääneen ja muokataksesi sitä.

## Ennen aloitusta

Avaa puhetta sisältävä projekti. Uuden litteroinnin luominen edellyttää työpöytäsovellusta, yhteensopivan paikallisen mallin asennusta ja nimenomaista suostumustasi. Olemassa olevaa ajastettua litterointia voi käyttää luomatta sitä uudelleen.

## Vaiheet

1. Avaa **Muokkaa > Transcript-based editing**.
2. Valitse **Generate transcript**, jos se on käytettävissä, ja noudata mallia ja käyttöoikeuksia koskevia kehotteita. Odota, että ääniraitojen käsittely valmistuu.
3. Siirry sanan ääneen napsauttamalla sanaa. Valitse se kaksoisnapsauttamalla ja tarkista aikajanalla korostettu alue.
4. Kun litterointi on aktiivinen, poista valitut sanat ja niihin liittyvä ääni painamalla **Backspace** tai **Poista**. Kuuntele liitos ja käytä tarvittaessa **Kumoa**.

## Tuloksen tarkistaminen

Litterointi ja äänen muokkaus päivittyvät yhdessä. Valittu kohta näkyy ilman zoomauksen muutosta. Tallenna, sulje paneeli ja avaa se uudelleen jatkaaksesi säilytetyn litteroinnin käyttöä.

## Jaa tallenne puhujittain

1. Valitse litteroitu tallenne työpöytäsovelluksessa. Avaa **Analysoi > Puhe > Tunnista puhujat**, analysoi tallenne ja ota **Puhujiin liitetty litterointi** käyttöön tulosten tarkistuksessa.
2. Valitse äänileike tai sen raita ja valitse sitten **Muokkaa > Split by Speaker**. Jokainen tunnistettu puhuja saa muokattavan raidan, jolla leikkeet pysyvät alkuperäisillä paikoillaan aikajanalla.
3. Poista mykistys niiltä puhujaraidoilta, jotka haluat kuulla. Mykistä alkuperäinen raita, jos haluat kuunnella vain jaon tulosta. Poista kaikki uudet raidat kerralla komennolla **Kumoa**.

Verkkoeditori voi jakaa tallenteen, jolla on jo puhujatiedot sisältävä litterointi. Kukin leike säilyttää kyseisessä kohdassa kuuluvan äänen, myös mahdollisen päällekkäisen puheen.

## Renderöi ääni litterointeineen {#render-audio-with-its-transcript}

Valitse **Raidat > Mixaa ja renderöi**, jotta raidat renderöidään yhdessä olemassa olevien litterointien kanssa. Renderöityjen leikkeiden ajoitettu teksti näkyy kohdassa **Muokkaa > Transcript-based editing**, myös jos miksauksessa on päällekkäistä puhetta. Litteroinnit säilyvät leikkeissä, kun tallennat projektin ja avaat sen uudelleen.

## Rajoitukset ja palautus

Litterointi ja sanojen ajoitus voivat olla virheellisiä, joten kuuntele ennen poistamista. Selaineditori kertoo, että luonti on vain työpöytäsovelluksessa eikä lataa tai suorita mallia. Litterointi on muokkausapuväline, ei taattu sanantarkka tallenne. Tallenna [tilannevedos](/soundscaper/save-session-snapshots/) ennen suuria dialogileikkauksia.
