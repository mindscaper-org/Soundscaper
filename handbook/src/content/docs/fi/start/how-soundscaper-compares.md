---
title: "Soundscaper-vertailu"
description: "Vertaa Soundscaper Webiä ja Desktopia Audacity 4:ään ja Adobe Auditioniin tallennuksessa, muokkauksessa, miksauksessa, viennissä ja tiedonsiirrossa."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-5.6-luna"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"fi"} -->

Soundscaper toteuttaa Audacity 4:n uudelleen verkossa ja lisää siihen tuotantokerroksen. Adobe Audition on kaupallinen jälkituotantotyökalu, johon molempia tavallisesti verrataan. Tällä sivulla verrataan Soundscaper Webiä ja Desktopia, Audacity 4:ää sekä Auditionia, jotta näet, mikä versio jo täyttää tarpeesi.

## Miten tämä sivu luetaan

Kunkin solun alussa on värikoodattu symboli, jota seuraa tarkentava selite:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — tuettu tai soveltuu
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — rajallinen, alustasta riippuva tai kiertotapaa vaativa
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — ei käytettävissä tai ei sovellu

Lue huomautukset symbolien rinnalla. Valinnaisen liitännäisen, mallin tai koodekin asennus ei yksin rajoita tuettua työpöytäominaisuutta; huomautus kertoo tarvittavan asennuksen. Webillä ja Desktopilla on omat sarakkeensa, joten selainrajoitus ei heikennä Desktopin arviota.

Rivit kuvaavat ominaisuuksia, ei valikkokomentoja. Tarkkaan komentojen luettelo on kohdassa [Komennot ja pikanäppäimet](/reference/generated/commands/), ja siitä, mitä jokainen tuote mahdollistaa, on tietoa kohdassa
[Tuotteen ominaisuudet](/reference/generated/product-capabilities/).

### Mistä nämä väitteet perustuvat

- **Soundscaper**-rivit perustuvat tähän repositorioon: tuotteen toimintoprofiileihin, ajonaikaisten toimintojen manifestiin, vientimuotorekisteriin sekä selaimen ja työpöydän koodekkitukien ehtoihin.
  Repositorion CI tai kohteen pakkaus tuottaa työpöydän natiivien kohteiden hyötykuormat. Paketti ottaa ominaisuuden käyttöön vasta, kun täsmälleen vastaava tulos on valmisteltu ja tarkistettu; riveillä kerrotaan, milloin hyötykuorma tarvitaan vielä.
- **Audacity 4** -rivit pohjautuvat tähän repositorioon lukittuun upstream-luetteloon, versioon `4.0.0` commitissa `4c177d43`, ja sisältävät käyttäjälle näkyvät muutokset viralliseen [`4.0.1`-julkaisuun](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt) commitissa `d82386ce` asti. Upstreamiin rekisteröity mutta käytöstä poistettu tai valikosta kommentoitu ominaisuus merkitään sellaiseksi. Jos ominaisuutta ei ole tarkistetussa luettelossa eikä julkaisutiedoissa, sanomme ettei sitä ole niissä, emme että se puuttuisi pysyvästi. Näytteiden piirtäminen, leikkeen vahvistusvaipat ja vanhojen projektien tuonti kuvataan myös virallisessa [4.0-muutoslokissa](https://www.audacityteam.org/changelog/) ja [leikkeen vahvistuksen oppaassa](https://www.audacityteam.org/manual/clips/clip-gain/).
- **Audition**-rivit perustuvat Adoben julkaisemaan dokumentaatioon nykyisestä julkaisusta. Niitä ei ole varmennettu toimivaa buildiä vasten.

## Alusta ja termit

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Lisenssi | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, avoimen lähdekoodin | / — omistettu ja suljettu |
| Hinta | + — ilmainen | + — ilmainen | + — ilmainen | / — Creative Cloud -tilaus |
| Toimii selaimessa | + — Chromium, Firefox ja WebKit | / — paketoitu sovellus | / — vain työpöydälle | / — vain työpöydälle |
| Työpöytäasennukset | / — käytä selainversiota | + — Windows ja Linux x64- ja ARM64-alustoilla, macOS ARM64-alustalla | + — Windows (asennusohjelma tai siirrettävä versio), macOS ja Linux | ~ — Windows ja macOS, ei Linuxia |
| Toimii ilman tiliä | + — tiliä ei ole olemassa | + — tiliä ei ole olemassa | + — kirjautuminen vain audio.com-toiminnon vuoksi | / — vaatii kirjautuneen tilauksen |
| Pilvipohjainen projektin tallennus | / — paikallispainotteinen suunnittelu sulkee tämän pois | / — paikallispainotteinen suunnittelu sulkee tämän pois | + — tallennus ja jakaminen audio.com-palvelun kautta | ~ — Creative Cloud -tiedostot, istunnot eivät synkronoidu |
| Järjestelmävaatimukset | + — toimii missä tahansa, missä nykyaikainen selain toimii | + — Windows, Linux tai macOS tuetuilla työpöytäarkkitehtuureilla | ~ — merkittävästi korkeammat kuin Audacity 3:ssa | ~ — ammattimainen työasemaluokka |

## Projektin ja istunnon malli

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Natiiviprojektitiedosto | + — `.sscape`, häviötön siirrettävä arkisto | + — `.sscape`, häviötön siirrettävä arkisto | + — `.aup4` | + — `.sesx` |
| Avaa Audacity-projektteja | + — AUP-, AUP3- ja AUP4-tuonti; AUP3- ja AUP4-vienti | + — AUP-, AUP3- ja AUP4-tuonti; AUP3- ja AUP4-vienti | + — AUP-, AUP3- ja AUP4-tuonti; AUP4-vienti, ei AUP3-vientiä | / |
| Tuhoamaton leikkauksen aikajana | + | + | + | + — monikanavainen editor |
| Omistettu yksittäistiedostoeditori | + — lähdeaaltomuodon muokkain Leikkeen ominaisuuksissa | + — lähdeaaltomuodon muokkain Leikkeen ominaisuuksissa | ~ — muokkaukset tehdään paikan päällä aikajanalla | + — aaltomuotoeditori |
| Mono- ja stereosisältö yhdellä raidalla | + — raita sisältää jomman kumman | + — raita sisältää jomman kumman | / — raita on mono tai stereo | / — kanavamäärä on kiinteä raidetta kohti |
| Sisäkkäiset raidakansiot | + — mikä tahansa syvyys, peruutettava, reititys | + — mikä tahansa syvyys, peruutettava, reititys | / | ~ — vain alisekoitussarjat, ei kansioraitoja |
| Projektiarkisto | + — järjestää tiedostoja ja toimii leikepöydänä | + — järjestää tiedostoja ja toimii leikepöydänä | / | ~ — Tiedostopaneeli listaa avoimet tiedostot |
| Automaattitallennus ja palautus kaatumisesta | + — automaattitallennus, lukot ja palautuskuorit | + — automaattitallennus, lukot ja palautuskuorit | + | + |
| Merkit ja nimetyt alueet | + — ensiluokkainen, navigointi ja ripple-toiminto | + — ensiluokkainen, navigointi ja ripple-toiminto | ~ — etikettiraide | + — merkit ja välit |
| Tahtitason ja tahtilajin kartat | + — järjestyksessä olevat kartat, näytetarkat | + — järjestyksessä olevat kartat, näytetarkat | ~ — yksi projektin tahtitaso ja tahtilaji | ~ — yksi istunnon tahtitaso |

## Äänitys

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Monikanavainen nauhoitus | + — useat lähteet kerralla | + — useat lähteet kerralla | ~ — yksi syöttölaitteella kerrallaan | + — monisyöttöiset ja monikanavaiset liitännäiset |
| Mikrofonin ja työpöydän ääni yhdessä | ~ — sisäänrakennettu, kun selain ja käyttöjärjestelmä tarjoavat näyttöäänen | + — mikrofoni ja Windowsin työpöydän loopback; muissa järjestelmissä käytetään loopback-tuloa | / | ~ — vaatii käyttöjärjestelmän loopback-laitteen |
| Ajastettu nauhoitus | + | + | + | / |
| Äänikytkeytetty nauhoitus | + — säädettävällä kynnysarvolla | + — säädettävällä kynnysarvolla | + — säädettävällä kynnysarvolla | / |
| Lasku ennen otosta | + — tempo-kartan tietoinen, käsittelee yhdistettyä tahtia | + — tempo-kartan tietoinen, käsittelee yhdistettyä tahtia | ~ — johdatusnauhoitus | ~ — esikierros osana punch and roll -toimintoa |
| Punch-nauhoitus | + — yksi toiminto, oletus- ja reititetty tallennus | + — yksi toiminto, oletus- ja reititetty tallennus | / | + — punch and roll |
| Loop-nauhoitus ostoille | + — yksi kaista kierrosta kohti, liitetään samaan ryhmään | + — yksi kaista kierrosta kohti, liitetään samaan ryhmään | / | ~ — ostot yhdelle leikkaukselle, valittu listasta |
| Ostojen komppaus | + — kuuntelu, edistäminen, komppausalueiden muokkaus, litteäminen yhtenä peruutettavana muokkauksena | + — kuuntelu, edistäminen, komppausalueiden muokkaus, litteäminen yhtenä peruutettavana muokkauksena | / | / — ei komppauseditoria |
| Syöttövalvonta ja mittaus | + | + | + | + |

## Aikajanan muokkaus

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Ripple-edit-variantit | + — leikkauksikohtaisesti, raidakohtaisesti ja kaikille raiteille, leikkauksessa ja poistossa | + — leikkauksikohtaisesti, raidakohtaisesti ja kaikille raiteille, leikkauksessa ja poistossa | + — samat kolme, leikkauksessa ja poistossa | ~ — ripple-poisto valinnasta tai välistä |
| Jakaminen, yhdistäminen ja jakaminen hiljaisuuksissa | + | + | + | ~ — jakaminen ja leikkaus, ei leikkauksen yhdistämistä |
| Leikkausryhmät | + | + | + | + |
| Leikkauksen voimakkuus | + | + | + | + |
| Leikkauksikohtainen sävelkorkeus ja nopeus | + — säädä, renderöi tai nollaa | + — säädä, renderöi tai nollaa | + — säädä, renderöi tai nollaa | ~ — venytys pysyy muokattavana, sävelkorkeus on efekti |
| Seuraa tahtimuutoksia | + — leikkaukset venyvät, kun kartta liikkuu | + — leikkaukset venyvät, kun kartta liikkuu | + | / |
| Tahtitietoinen kvantisointi ja groove | + — warp-kartat säädettävällä groove-vahvuudella | + — warp-kartat säädettävällä groove-vahvuudella | / | / |
| Kiinnitys nollaylsäytyksiin | + | + | + | + |
| Näytetasoisen piirtäminen | + | + | + — käytettävissä, kun lähennetään yksittäisiin näytteisiin | + — aaltomuotoeditorissa |
| Pelkkä näppäimistöllä muokkaaminen | + — jokaisella muokkausprimiitivillä on navigointitoiminto | + — jokaisella muokkausprimiitivillä on navigointitoiminto | + — muokkaustoimintoja, aikajanaa ja raitojen pystysuuntaisia viivaimia voi käyttää näppäimistöllä | ~ — laajat pikanäppäimet, jotkin paneelit vaativat hiiren |

## Spektraalinen työ ja palautus

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Spektrograminäkymä | + — raidakohtaiset asetukset | + — raidakohtaiset asetukset | + — raidakohtaiset asetukset | + — taajuus- ja sävelkoruanäkymät |
| Taajuusrajoitettu valinta | + | + | + | + — valintarektanguli ja lasso |
| Spektraali harja | + | + | + | + — maaliharja ja pistehojennus |
| Spektraalialueen poisto tai vahvistus | + — molemmat suorina toimina | + — molemmat suorina toimina | + — molemmat suorina toimina | ~ — soita efekti valintaan |
| Lyhyen vaurion korjaus | + — Korjaa | + — Korjaa | + — Korjaa | + — Automaattinen korjaus ja pistehojennusharja |
| Laajakaistan kohinan vähennys | + — otetulla profiililla | + — otetulla profiililla | + — otetulla profiililla | + — Kohinan vähennys, adaptiivinen kohinan vähennys, DeNoise |
| Kaikuksen poisto | / — avustustoiminnot vain Desktopissa | + — Reduce Reverb, kun valinnainen malli ja moottori on asennettu | / | + — DeReverb |
| Klikkaus-, humina- ja sibilanssityökalut | ~ — napsahdusten poisto ja De-esser; ei erillistä hurinanpoistajaa | ~ — napsahdusten poisto ja De-esser; ei erillistä hurinanpoistajaa | ~ — vain Klikkauksen poisto | + — DeClicker, DeHummer, DeEsser, Click/Pop Eliminator |
| Diagnostiikkapaneeli | ~ — Find Clipping analyysorina | ~ — Find Clipping analyysorina | ~ — Find Clipping analyysorina | + — diagnostiikka ongelma-kohtaisella korjauksella |

## Efektit ja liitännäiset

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Sisäänrakennettu efektivalikoima | + — Audacity-pohjaiset tehosteet, mukana toimitettavat Nyquist-liitännäiset ja omat tehosteet, kuten Bitcrusher ja De-esser | + — Audacity-pohjaiset tehosteet, mukana toimitettavat Nyquist-liitännäiset ja omat tehosteet, kuten Bitcrusher ja De-esser | + — 30 sisäänrakennettua tehostetta lukitussa versiossa | + — noin viisikymmentä, mukaan lukien monitaajuusalueinen dynamiikka |
| Reaaliaikainen efektiteline jokaiselle raidalle | + — laajempi reaaliaikainen valikoima kuin ylävirtaisessa | + — laajempi reaaliaikainen valikoima kuin ylävirtaisessa | + | + — kuusitoista paikkaa leikettä, raidetta ja masteria kohti |
| Parametrinen EQ | + — uusi parametrinen EQ automaattisilla taajuusalueilla | + — uusi parametrinen EQ automaattisilla taajuusalueilla | ~ — Filter Curve ja Graphic EQ | + — parametrinen, graafinen ja FFT-suodatin |
| Efektiesiasetukset | + — sovellus, tallennus, tuonti, vienti | + — sovellus, tallennus, tuonti, vienti | + — sovellus, tallennus, tuonti, vienti | + |
| Makrot ja eräketjut | + — tallennettu makrokirjasto mallineineen | + — tallennettu makrokirjasto mallineineen | / — kiinnitetty versio kommentoi Macros-valikon pois | + — Favorites ja Batch Process |
| Kolmannen osapuolen liitännäismuodot | / — natiiviliitännäiset vaativat Desktopin | + — VST3, CLAP, AU, LV2, Linux LADSPA ja Vamp; alustakohtaisia, suostumuksella ja eristyksellä | + — VST3, AU, LV2 ja Nyquist, liitännäisten hallintatyökalulla | ~ — VST3 ja AU macOS:lla, ei CLAP:ia tai LV2:ta |
| Nyquist-skriptaus | + — mukana toimitetut liitännäiset ja Nyquist-prompt | + — mukana toimitetut liitännäiset ja Nyquist-prompt | + — mukana toimitetut liitännäiset ja Nyquist-prompt | / |
| Eristetyt efektipaketit | ~ — tarkastetut WebAssembly-paketit, yksi toimitetaan ja ulkoiset ovat eristettyjä | ~ — tarkastetut WebAssembly-paketit, yksi toimitetaan ja ulkoiset ovat eristettyjä | / | / |
| Virtuaalisovittimet | / | / | / | / |

## Sekoitus, reititys ja automaatio

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Sekoitin kanavakaistoilla | + | + | ~ — kappaleohjaimet ja master-kappale | + |
| Bussit ja alisekoitukset | + — sisäkkäiset, syklin validoinnilla | + — sisäkkäiset, syklin validoinnilla | / | + — bussikappaleet |
| Lähetysreitit | + — pre- ja post-fader, useat osoitukset | + — pre- ja post-fader, useat osoitukset | / | + — pre- ja post-fader |
| VCA-ryhmät | + | + | / | / |
| Sidechain-syöttö | + | + | / | + — lähetysreittien kautta |
| Cue- ja ohjaushuoneen sekoitukset | + | + | / | / |
| Liitännäisten viivekorvaus | + — toisto, monitorointi, bussit, sidechainit, renderöinti ja jäädytys | + — toisto, monitorointi, bussit, sidechainit, renderöinti ja jäädytys | ~ — ei paljastettu kiinnitetyissä lähteissä | + |
| Automaatio-uramat | + — äänenvoimakkuus, panoraama, mykistys, lähetysreitit, bussit ja liitännäisten parametrit | + — äänenvoimakkuus, panoraama, mykistys, lähetysreitit, bussit ja liitännäisten parametrit | ~ — leikkeen vahvistuksen vaipat; ei raita- tai tehosteautomaatioraitoja | + — äänenvoimakkuus, panoraama ja efektien parametrit |
| Automaatiotilat | + — luku, trimmaus, kosketus, lukitus ja kirjoitus | + — luku, trimmaus, kosketus, lukitus ja kirjoitus | / | ~ — luku, kirjoitus, lukitus ja kosketus, ei trimmausta |
| Käyrän muodot | + — viiva, pidätys ja käyrä | + — viiva, pidätys ja käyrä | ~ — vain leikkeen vahvistuksen vaipat | + — lineaarinen ja spline |
| Kappaleen jäädytys | + — jäädytä, sulata ja sitoa menettämättä tilaa | + — jäädytä, sulata ja sitoa menettämättä tilaa | / | ~ — bounce uuteen kappaleeseen |

## Mittaus ja analyysi

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Äänenvoimakkuuden mittari | + — EBU R 128-tyylinen, historian kanssa | + — EBU R 128-tyylinen, historian kanssa | / — Loudness Normalization -efekti, mutta ei mittaria | + — Loudness Radar ITU-R BS.1770 -standardin mukaisesti |
| Faasi- ja korrelaatiomittari | + | + | / | + — faasimittari ja analyysi |
| Surround-mittaus | + | + | / | ~ — enintään 5.1 |
| Spektrikaavio | + — Plot Spectrum | + — Plot Spectrum | ~ — rekisteröity, mutta kiinnitetty build kommentoi sen pois Analyze-valikosta | + — Frequency Analysis |
| Leikkaus ja RMS aaltomuodossa | + — projektikytkimet ja raitakohtaiset RMS-ohitukset | + — projektikytkimet ja raitakohtaiset RMS-ohitukset | + — molemmat, kytkettävä projekti kerrallaan | ~ — leikkausindikaattorit, RMS Amplitude Statistics -toiminnossa |
| Puheen ymmärrettävyyden kontrasti | + — Contrast analyser | + — Contrast analyser | ~ — rekisteröity, mutta kiinnitetty build kommentoi sen pois Analyze-valikosta | / |

Avaa Soundscaperissa raidan **Raidan visualisointi** -valikko ja ota käyttöön tai poista käytöstä **Puoliaalto** tai **Näytä RMS aaltomuodossa**. Oletusnäkymä, 3-kaistaisen jakosuotimen taajuudet ja spektrogrammin asetukset ovat kohdassa **Muokkaa → Asetukset → Raidan visualisointi**.

## Kanavat ja immersioääni

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Kanavat tiedostoa kohti | + — enintään 32 PCM-muodoissa | + — enintään 32 PCM-muodoissa | ~ — mono- ja stereokanavat | + — enintään 32 aaltomuodon muokkajassa |
| Surround-sekoitus | + — sängyt enintään 7.1.4 | + — sängyt enintään 7.1.4 | / | ~ — enintään 5.1 |
| Objektipohjainen ääni | + — objektit sängyjen rinnalla | + — objektit sängyjen rinnalla | / | / |
| ADM-luonti ja läpäisy | + — BW64/ADM, joidenkin tarkistusten kanssa | + — BW64/ADM, joidenkin tarkistusten kanssa | / | / |
| Binaurinen renderöinti | + — nimetty binaurinen malli | + — nimetty binaurinen malli | / | ~ — binaurisaaja ambisoniikalle |
| Ambisoniikka | / | / | / | + — ensimmäinen kertaluku, VR-pannerin kanssa |

## Tiedostomuotojen tuki {#file-format-support}

`+` tarkoittaa tuontia ja vientiä. `~` tarkoittaa vain tuontia tai vain vientiä. Näet suunnan, koodekkirajoitukset ja mahdolliset lisäohjelmistovaatimukset viemällä osoittimen kohteen päälle.
`/` tarkoittaa, ettei ominaisuus ole käytettävissä tarkastelluissa työnkuluissa. `?` tarkoittaa, ettei tarkkaa koodekkia tai säilömuotoa ole vielä varmennettu.

| Muoto | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — Tuonti | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — Tuonti | ~ — Tuonti macOS:ssä | + — :: Lukeminen ja kirjoittaminen riippuvat alustasta ja tiedoston metatiedoista. | / | ~ — Tuonti macOS:ssä | / | / | ~ — Tuonti macOS:ssä | / | ? — SD2 | / |
| BWF | + | + | ~ — Tuonti :: Lukee BWF-ääntä. Yleinen WAV-vienti ei kirjoita lähetysmetatietoja. | + | + — :: Viralliset binäärit lukevat BWF:ää ja voivat kirjoittaa lähetysmetatietoja WAV-vienteihin. | + | + | + | + — :: WAV-miksaukset sisältävät Broadcast Wave -aikaviitteen. | / | + — :: Tuo ja vie Broadcast Wave -tiedostoja, myös suuria äänitiedostoja. | / | + | + |
| RF64 | + | + | + — :: Saatavilla kohdassa Muut pakkaamattomat tiedostot. | + | ~ — Tuonti :: Tarkistettu äänen vientirekisteri tarjoaa WAV:n ja W64:n. Ardour voi myös tallentaa RF64:ään. | + | / | + | + | / | + — :: Tuo ja vie yli 4 Gt:n äänitiedostoja, myös RF64:ää. | / | / — :: CAF- / ADM-vaihtoehdot. Tavallinen PCM-miksaus ei dokumentoi yleistä RF64-ulostuloa. | + |
| BW64 | + | + | ~ — FFmpeg :: Vain tuonti. Edellyttää valinnaista FFmpeg-kirjastoa. | / | / | + | / | ~ — Tuonti :: Yleistä BW64-syötettä tuetaan. ADM BWF:llä on oma rivinsä. | ~ — Tuonti :: Suurten tiedostojen ulostulo käyttää RF64:ää. | / | / | / | / — :: ADM BWF käsitellään erikseen. | / — :: ADM BWF käsitellään erikseen. |
| ADM BWF | + | + | / | / | / | / — Ulkoiset liitännäiset | / | + — :: Dolby Atmos ADM -masterien tuonti ja vienti. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — Tuonti | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio lukee WavPackia ja vie sitä mukana toimitetusta Edison-editorista. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — Tuonti :: Tarkistettu muotoluettelo dokumentoi MP2:n lukemisen. | + | / | ~ — Tuonti | / | / | / | / | ~ — Tuonti |
| MP3 | + | + | + | + | + — :: Viralliset binäärit sisältävät koodaustuen; lähde- ja jakelukoosteet riippuvat libsndfile- tai FFmpeg-määrityksistä. | + | + | + | ~ — Tuonti | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: Ogg Opus -vienti on käytössä virallisissa binääreissä; muut koosteet edellyttävät sopivaa libsndfile-versiota. | + | + | / | ~ — Tuonti | / | / | ~ — Vienti :: Bitwig dokumentoi Opus-ulostulon. Sen tuontiluettelossa Opus puuttuu. | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — Tuonti | + | ~ — Tuonti | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: Vain tuonti. Edellyttää valinnaista FFmpeg-kirjastoa. | ? — MPC :: Adobe luettelee MPC:n. Sen vanhempi muoto-opas yhdistää tiedostopäätteen libsndfile-kirjastoon, joka lukee Akai MPC -samplerien ääntä. | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: Edellyttää valinnaista FFmpeg-kirjastoa. | ~ — Tuonti :: Erillinen vienti edellyttää erillistä siirtoa Adobe Media Encoderille. | ~ — FFmpeg :: Vain tuonti. | + — :: Käyttöjärjestelmän / FFmpeg-enkooderi. Käytettävissä olevat enkooderit ja säilöt riippuvat alustasta ja määritetystä video-/FFmpeg-taustaosasta. | + | + — Mac :: M4A-vienti on dokumentoitu macOS:ssä; MOV-tiedoston AAC on erillinen videomiksauksen vaihtoehto. | ~ — Tuonti | + | ~ — Tuonti macOS:ssä :: Viedyn videon AAC-ääni käyttää erillistä työnkulkua. | ~ — Tuonti | + | ~ — Tuonti :: Cubase lukee M4A:ta. Mukana toimitettu SpectraLayers Go -laajennus tarjoaa AAC-viennin. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — Tuonti | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — Tuonti | ? — ADTS | ~ — Tuonti | ~ — Tuonti | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — Tuonti :: Riippuu selaimen AAC-dekooderista. | + | ~ — FFmpeg :: Vain tuonti. Edellyttää valinnaista FFmpeg-kirjastoa. | ~ — Tuonti | ~ — FFmpeg :: Vain tuonti. | ~ — FFmpeg :: Vain tuonti. | ~ — Vienti | ? — HE-AAC | ~ — Tuonti · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — Tuonti |
| AC-3 | + | + | + — FFmpeg | ~ — Tuonti | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MP4 / Matroska. | / | / | ~ — Tuonti | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — Tuonti | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MP4 / Matroska. | / | / | ~ — Tuonti · 5.1 | / | / | / | ~ — Vienti · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — Vienti :: Vie tilaäänimiksauksen toiston tarkistamista varten. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MP4 / Matroska. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: Vain tuonti. Edellyttää yhteensopivaa ulkoista FFmpeg-asennusta. | ~ — FFmpeg :: Vain tuonti. Edellyttää valinnaista FFmpeg-kirjastoa. | / | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MP4. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MP4 / Matroska. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa Matroska. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MP4. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MP4 / Matroska. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Tuonti Windowsissa | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — Tuonti | / | / | / | / | / | ~ — Tuonti | / | ~ — Tuonti Windowsissa |
| WMA Lossless / Voice / Professional | ~ — Tuonti :: Vain suojaamattomat tiedostot. | ~ — Tuonti :: Vain suojaamattomat tiedostot. | ~ — FFmpeg :: Vain tuonti. Edellyttää valinnaista FFmpeg-kirjastoa. | ? — Windows DLMS | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. | / | / | / | / | / | ? — WMA | / | ~ — Tuonti Windowsissa · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: Käytettävissä olevat tilat riippuvat FFmpeg-koosteesta. | / | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa MOV. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — Tuonti :: Valinnainen työpöydän kehitysdekooderi tukee raakaa `.wb+` mono core -ääntä. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: Saatavilla kohdassa Muut pakkaamattomat tiedostot. | ~ — Tuonti · libsndfile | ~ — Tuonti · libsndfile | ~ — Tuonti · μ-law WAV | ? — G.711 | / | ~ — Tuonti | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — Vienti :: Valitse vientiä varten kohdasta Muut pakkaamattomat tiedostot RAW ja VOX ADPCM. | ~ — Tuonti | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa WAV. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa Matroska. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: Vain vienti. Edellyttää valinnaista FFmpeg-kirjastoa. | / | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa WAV. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa Matroska. | / | / | / | / | / | / | / | / |
| G.729 | ~ — Tuonti | ~ — Tuonti | ~ — FFmpeg :: Vain tuonti. Edellyttää valinnaista FFmpeg-kirjastoa. | / | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa WAV. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Vain tuonti. Tuettuja säilömuotoja ovat muun muassa Matroska. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — Tuonti :: ATRAC1 AEA:ssa sekä ATRAC3 tai ATRAC3plus WAV:ssa ja OMA:ssa. | ~ — Tuonti :: ATRAC1 AEA:ssa sekä ATRAC3 tai ATRAC3plus WAV:ssa ja OMA:ssa. | ~ — FFmpeg :: Vain tuonti. Edellyttää valinnaista FFmpeg-kirjastoa. | / | ~ — FFmpeg :: Vain tuonti. Kopioi tiedosto projektiin vetämällä se tiedostonhallinnasta. Tämä reitti käyttää FFmpegiä. | ~ — FFmpeg :: Tuo ATRAC3:a AVI-tiedostoista. | / | / | / | / | / | / | / | / |
| Matroska-ääni | ~ — Tuonti :: Erillinen `.mka` riippuu käytettävissä olevasta selaindekooderista. | ~ — FFmpeg :: Vain tuonti. Erillinen `.mka` edellyttää yhteensopivaa ulkoista FFmpeg-asennusta. | + — FFmpeg | / | / | ~ — FFmpeg :: Tuo erillisiä `.mka`-tiedostoja. | / | / | ~ — Tuonti | / | / | / | / | / |
| REX / REX2 | ~ — Tuonti :: Mono- ja stereosilmukoiden tuonti (`.rex`, `.rcy`, `.rx2`, `.rex2`) säilyttää lähteen tempon. **Lähdemonitori** näyttää leikkeen aaltomuodossa leikkauskohdat, joita ei voi muokata. | ~ — Tuonti :: Mono- ja stereosilmukoiden tuonti (`.rex`, `.rcy`, `.rx2`, `.rex2`) säilyttää lähteen tempon. **Lähdemonitori** näyttää leikkeen aaltomuodossa leikkauskohdat, joita ei voi muokata. | / | / | / | ~ — Tuonti | / | ~ — Tuonti | / | ~ — Tuonti | ~ — Tuonti | / | ? — REX :: Vanhemmat Logic-versiot dokumentoivat ReCycle-tuonnin. Tukea Logic Pro 13:ssa ei ole vielä vahvistettu. | ~ — Tuonti :: Edellyttää jaettua REX-kirjastoa. |

**Soundscaper Web (M4A).** AAC-LC-koodaus edellyttää selaimen WebCodecs-tukea.

Koodekki- ja säilörajoitukset ovat [vientimuotojen viitteessä](/reference/generated/formats/).

Muototietojen lähteitä ovat [Audacityn FFmpeg-opas](https://www.audacityteam.org/manual/installing-ffmpeg/), [Auditionin tuontiviite](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), [REAPERin luettavat ja kirjoitettavat muodot](https://www.reaper.fm/about.php) ja [Bitwigin ominaisuusluettelo](https://www.bitwig.com/feature-list/).
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## Vienti ja toimitus

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mukautetut koodausasetukset | ~ — muotokohtaiset asetukset; mukautettuja FFmpeg-argumentteja ei voi käyttää | ~ — muotokohtaiset asetukset; mukautettuja FFmpeg-argumentteja ei voi käyttää | + — mukautettu FFmpeg-kohteena | + — muotoikohtaiset vaihtoehdot |
| Vienti-jono | + — keskeytä, peruuta, yritä uudelleen ja järjestä uudelleen | + — keskeytä, peruuta, yritä uudelleen ja järjestä uudelleen | / — Export Multiple on yksi peräkkäinen toiminto, ei tehtäväjono | ~ — Batch Process ilman jonon hallintaa |
| Stemmat ja vaihtoehdot yhdellä kerralla | + — jonossa sekoituksen kanssa | + — jonossa sekoituksen kanssa | ~ — Export Multiple kirjoittaa jokaisen raidan erikseen, mutta ei jonota miksausta ja vaihtoehtoisia renderöintejä yhdessä | ~ — yksi mixdown stemmaa kohden |
| Alueittain toimitus | + — masterointijonot alueittain metatiedoilla, väleillä ja fadeilla | + — masterointijonot alueittain metatiedoilla, väleillä ja fadeilla | + — Export Multiple kirjoittaa jokaisen merkityn alueen omaan tiedostoonsa | + — vientimerkinnät erillisiin tiedostoihin |
| Loudness-normitus viennissä | + — osa toimitussuunnitelmaa | + — osa toimitussuunnitelmaa | ~ — aja efekti ensin | + — Match Loudness |
| Dither ja kanavakartta | + — eksplisiittiset ohjaimet | + — eksplisiittiset ohjaimet | ~ — dither asetuksissa | + — eksplisiittiset ohjaimet |
| Toimitusraportti | + — eriteltynä työtä kohden | + — eriteltynä työtä kohden | / | / |
| Renderöintijono selviää uudelleenkäynnistyksestä | / — renderöinnin pysyvä palautus vaatii Desktopin | + — aloittaa uudelleen tavusta nolla kaatumislokin avulla | / | / |

Soundscaper Desktop voi käyttää määritettyä FFmpegiä tuetuissa vientimuodoissaan; nykyisessä editorissa ei voi antaa mielivaltaisia FFmpeg-argumentteja eikä käyttää kaikkia FFmpeg-koodaimia. Rekisteröidyt kohteet ovat [vientimuodoissa](/reference/generated/formats/). Audacityn [vientitoiminto](https://www.audacityteam.org/manual/getting-started/export-your-audio/) lisää muotoja valinnaisella FFmpeg-asennuksella. Audition tarjoaa rajatun tiedostokirjoittimien joukon ja [siirron Adobe Media Encoderiin](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html).

## Vaihto muiden työkalujen kanssa

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Audacity-työt | + — AUP-, AUP3- ja AUP4-tuonti; AUP3- ja AUP4-vienti yhteensopivuusraportin kanssa | + — AUP-, AUP3- ja AUP4-tuonti; AUP3- ja AUP4-vienti yhteensopivuusraportin kanssa | + — AUP-, AUP3- ja AUP4-tuonti; AUP4-vienti, ei AUP3-vientiä | / |
| Audition-istunnot | / — SESX-tuonti vaatii Desktopin | ~ — `.sesx`-äänen tuonti puuteraportin kanssa; ei vientiä | / — lukitussa versiossa ei ole SESX-tuontia | + — natiivi |
| EDL | ~ — CMX3600-luokan vienti, ei tuontia | ~ — CMX3600-luokan vienti, ei tuontia | / | / |
| OpenTimelineIO | ~ — vain vienti | ~ — vain vienti | / | / |
| FCPXML | ~ — vain vienti | ~ — vain vienti | / | + — tuonti ja vienti |
| DAWproject | + — tuonti ja vienti, vaihtoraportilla | + — tuonti ja vienti, vaihtoraportilla | / | / |
| OMF | / | / | / | ~ — tuonti ja vienti |
| Round-trip videoeditorin kanssa | ~ — antaa saman työn Framescaperille ilman median kopioimista | ~ — antaa saman työn Framescaperille ilman median kopioimista | / | + — Dynamic Link Premiere Pron kanssa |
| Labelien ja markkereiden vaihto | + — tuonti ja vienti | + — tuonti ja vienti | + — tuonti ja vienti | + — markerilistat |

Auditionin `.sesx`-tuonnista ja siirtyvistä ääniasetuksista sekä raportin pois jättämistä asioista kerrotaan [Projektitiedostoissa](/projects-and-data/project-files/).

## Video

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Videon tuonti viitteeksi | + — aikajana-akselilla, linkitettyä ääntä | + — aikajana-akselilla, linkitettyä ääntä | / | ~ — yksi videotrack, vain esikatselu |
| Videoaikajanan muokkaus | ~ — perusmuokkaus, koko pinta-ala on Framescaperissa | ~ — perusmuokkaus, koko pinta-ala on Framescaperissa | / | / |
| Videon vienti | ~ — MP4 ja WebM, kun selaimen WebCodecs tukee tarvittavia koodekkeja | + — MP4 ja WebM varmennetulla työpöytäkoodekkipalvelulla | / | / — vain ääni |
| Kompositoiminen, sävytys ja efektit | ~ — Framescaperissa, samassa työssä | ~ — Framescaperissa, samassa työssä | / | / |

## Machine assistance

Työpöytäavustus toimii valinnaisten mallipainojen ja vastaavan natiivimoottorin asennuksen jälkeen; nämä työnkulut eivät ole käytettävissä Webissä. Mallinhallinta asentaa molemmat. Katso käytettävissä olevat työnkulut ja mallit kohdasta [Paikallinen avustus](/reference/generated/local-assistance/).

| Ominaisuus | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Puheen parannus | / — avustustoiminnot vain Desktopissa | + — valinnaisen mallin ja moottorin asennuksen jälkeen | / | + — Enhance Speech |
| Transkriptio ja puhujatunnistus | / — avustustoiminnot vain Desktopissa | + — valinnaisten mallien ja moottorien asennuksen jälkeen | / | / — transkriptiot ovat Premiere Prossa |
| Lähdeerottelu stemmeiksi | / — avustustoiminnot vain Desktopissa | + — valinnaisen mallin ja moottorin asennuksen jälkeen | / | / |
| Automaattinen hiljennys | + — Auto Duck -efekti | + — Auto Duck -efekti | + — Auto Duck -efekti | + — Essential Sound -hiljennys |
| Tahtien ja otosten tunnistus | / — iskuntunnistus vaatii Desktopin; otostunnistus on Framescaperissa | ~ — iskuntunnistus valinnaisella mallilla; otostunnistus Framescaperissa | / | ~ — Remix aikataulua musiikkia automaattisesti |
| Toimii kokonaan omalla koneellasi | + — paikallinen selainkäsittely; ei mallipäättelyä | + — paikallinen käsittely ja offline-päättely mallin asentamisen jälkeen | + — ei päättelyä ollenkaan | ~ — jotkin ominaisuudet käsitellään Adoben pilvessä |
| Mallit ovat valinnaisia ja poistettavissa | / — Webissä ei asenneta malleja | + — ladattuja erikseen, tiivistelmäkiinnitettyjä, poistettavissa | + — ei asennettavaa | / — sisällytetty sovellukseen |

## Miten erot kumuloituvat

Audacity 4 on yhden käsittelykierroksen editori. Lukitussa versiossa ei ole väyliä, lähetyksiä, raitojen tai tehosteiden automaatiouria eikä makroja. Leikkeen vahvistusvaipoilla voi automatisoida äänenvoimakkuutta leikkeen sisällä. Soundscaper säilyttää tämän muokkausmallin ja lisää raita- ja tehosteautomaation, miksauksen ja jakelun sekä tallennus-, video- ja vaihtotoiminnot, joita Audacity ei tarjoa.

Audition on edelleen vahvoilla palautuksen laajuudessa, Premiere Pro -siirroissa ja ambisonisessa äänessä. Soundscaperin vahvuuksia ovat immersiivinen jakelu, projektinhallinta ja toiminta selaimessa laitteistolla, jota kaksi muuta eivät tue.

Jos työskentelet jo Audacityssä, katso [Projektitiedostot ja Audacity-yhteensopivuus](/projects-and-data/project-files/) projektin siirtämistä varten.
