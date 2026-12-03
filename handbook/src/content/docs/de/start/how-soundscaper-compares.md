---
title: "Vergleich von Soundscaper"
description: "Vergleichen Sie Soundscaper Web und Desktop mit Audacity 4 und Adobe Audition in Bezug auf Aufnahme, Bearbeitung, Mischung, Bereitstellung und Austausch."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-5.6-luna"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"de"} -->

Soundscaper setzt Audacity 4 für das Web neu um und ergänzt es um eine Produktionsebene. Adobe Audition ist das kommerzielle Postproduktionswerkzeug, an dem beide üblicherweise gemessen werden. Diese Seite vergleicht Soundscaper Web und Desktop, Audacity 4 und Audition, damit Sie erkennen können, welche Edition Ihre Aufgabe bereits erfüllt.

## So lesen Sie diese Seite

Jede Zelle beginnt mit einem farbigen Symbol, gefolgt von einer Erläuterung:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — unterstützt oder zutreffend
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — eingeschränkter Umfang, plattformabhängig oder nur mit einem Workaround verfügbar
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — nicht verfügbar oder nicht zutreffend

Lesen Sie die Hinweise zusammen mit den Symbolen. Ein optional zu installierendes Plug-in, Modell oder Codec macht eine unterstützte Desktop-Funktion nicht automatisch zu einer eingeschränkten Funktion; im Hinweis steht, was installiert werden muss. Web und Desktop haben getrennte Spalten, sodass eine Browser-Einschränkung die Bewertung der Desktop-Version nicht mindert.

Die Zeilen beschreiben Funktionen, keine Menübefehle. Eine genaue Befehlsliste finden Sie unter [Befehle und Tastenkürzel](/reference/generated/commands/); welche Funktionen jedes Produkt ermöglicht, steht unter
[Produktfunktionen](/reference/generated/product-capabilities/).

### Herkunft dieser Angaben

- Die Zeilen zu **Soundscaper** stammen aus diesem Repository: den Produktfähigkeitsprofilen, dem Laufzeit-Aktionsmanifest, dem Exportformat-Register sowie den Codec-Freigaben für Browser und Desktop.
  Native Desktop-Zielartefakte werden durch die Repository-CI oder das Packaging des jeweiligen Ziels erstellt. Ein Paket aktiviert eine Funktion erst, nachdem das exakt passende Ergebnis bereitgestellt und geprüft wurde; die Zeilen nennen, wann ein Artefakt noch benötigt wird.
- Die Zeilen zu **Audacity 4** beruhen auf dem in diesem Repository festgelegten Upstream-Inventar, Version `4.0.0` bei Commit `4c177d43`, und berücksichtigen sichtbare Änderungen bis zur offiziellen [Version `4.0.1`](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt) bei Commit `d82386ce`. Eine Funktion, die Upstream registriert, aber deaktiviert lässt oder aus dem Menü auskommentiert, wird entsprechend erfasst. Fehlt eine Registrierung im geprüften Inventar und in den Release-Hinweisen, wird die Funktion dort als nicht vorhanden gemeldet und nicht als dauerhaft abwesend. Sample-Zeichnung, Clip-Verstärkungshüllkurven und der Import älterer Projekte sind auch im offiziellen [Änderungsprotokoll zu 4.0](https://www.audacityteam.org/changelog/) und im [Handbuch zur Clip-Verstärkung](https://www.audacityteam.org/manual/clips/clip-gain/) dokumentiert.
- Die Zeilen für **Audition** stammen aus der veröffentlichten Dokumentation von Adobe für die aktuelle
  Version. Sie wurden nicht gegen einen laufenden Build verifiziert.

## Plattform und Begriffe

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Lizenz | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, Open Source | / — proprietär und geschlossen |
| Kosten | + — kostenlos | + — kostenlos | + — kostenlos | / — Creative Cloud-Abonnement |
| Läuft im Browser | + — Chromium, Firefox und WebKit | / — Paketierte Anwendung | / — nur Desktop | / — nur Desktop |
| Desktop-Builds | / — Verwenden Sie die Web-Version | + — Windows und Linux auf x64 und ARM64, macOS auf ARM64 | + — Windows (Installationsprogramm oder portabel), macOS, Linux | ~ — Windows und macOS, kein Linux |
| Funktioniert ohne Konto | + — es existiert kein Konto | + — es existiert kein Konto | + — Anmeldung nur für audio.com | / — angemeldetes Abonnement erforderlich |
| Cloud-Projekt-Speicher | / — durch das Local-First-Design ausgeschlossen | / — durch das Local-First-Design ausgeschlossen | + — speichern und teilen über audio.com | ~ — Creative Cloud-Dateien, Sitzungen werden nicht synchronisiert |
| Systemanforderungen | + — läuft überall, wo ein aktueller Browser läuft | + — Windows, Linux oder macOS auf den unterstützten Desktop-Architekturen | ~ — erheblich erhöht gegenüber Audacity 3 | ~ — professionelle Workstation-Klasse |

## Projekt- und Sitzungsmodell

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Natives Projektformat | + — `.sscape`, ein verlustfreies, portierbares Archiv | + — `.sscape`, ein verlustfreies, portierbares Archiv | + — `.aup4` | + — `.sesx` |
| Öffnet Audacity-Projekte | + — AUP-, AUP3- und AUP4-Import; AUP3- und AUP4-Export | + — AUP-, AUP3- und AUP4-Import; AUP3- und AUP4-Export | + — AUP-, AUP3- und AUP4-Import; AUP4-Export, kein AUP3-Export | / |
| Nicht destruktive Clip-Zeitleiste | + | + | + | + — Mehrspur-Editor |
| Dedizierter Einzeldatei-Editor | + — Wellenform-Editor der Quelle in den Clip-Eigenschaften | + — Wellenform-Editor der Quelle in den Clip-Eigenschaften | ~ — Änderungen werden direkt in der Zeitleiste angewendet | + — Wellenform-Editor |
| Mono- und Stereoinhalte auf einer Spur | + — eine Spur enthält entweder Mono oder Stereo | + — eine Spur enthält entweder Mono oder Stereo | / — eine Spur ist entweder Mono oder Stereo | / — das Kanalformat ist pro Spur festgelegt |
| Verschachtelte Spurordner | + — beliebige Tiefe, rückgängig machbar, mit Routing | + — beliebige Tiefe, rückgängig machbar, mit Routing | / | ~ — nur Submix-Busse, keine Spurordner |
| Projektordner | + — organisiert Dateien und dient gleichzeitig als Zwischenablage | + — organisiert Dateien und dient gleichzeitig als Zwischenablage | / | ~ — das Panel „Dateien“ listet geöffnete Dateien auf |
| Automatische Speicherung und Wiederherstellung nach Abstürzen | + — automatische Speicherung, Sperren und Wiederherstellungsdateien | + — automatische Speicherung, Sperren und Wiederherstellungsdateien | + | + |
| Marker und benannte Bereiche | + — erstklassig, mit Navigation und Nachrückverhalten | + — erstklassig, mit Navigation und Nachrückverhalten | ~ — Label-Spuren | + — Marker und Bereiche |
| Tempo- und Taktartkarten | + — geordnete Karten, die samplegenau aufgelöst werden | + — geordnete Karten, die samplegenau aufgelöst werden | ~ — ein Projektempo und eine Taktart | ~ — ein Session-Tempo |

## Aufnahme

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mehrspur-Aufnahme | + — mehrere Quellen gleichzeitig | + — mehrere Quellen gleichzeitig | ~ — ein Eingabegerät zur Zeit | + — Multi-Input- und Multichannel-Schnittstellen |
| Mikrofon- und Desktop-Audio gleichzeitig | ~ — integriert, sofern Browser und Betriebssystem die Audioausgabe des Bildschirms bereitstellen | + — Mikrofon plus Windows-Desktop-Loopback; auf anderen Systemen ist ein Loopback-Eingang erforderlich | / | ~ — erfordert ein Betriebssystem-Loopback-Gerät |
| Zeitgesteuerte Aufnahme | + | + | + | / |
| Schallaktivierte Aufnahme | + — mit einstellbarer Schwelle | + — mit einstellbarer Schwelle | + — mit einstellbarer Schwelle | / |
| Count-in vor dem Take | + — berücksichtigt die Tempokarte und behandelt zusammengesetzte Taktarten | + — berücksichtigt die Tempokarte und behandelt zusammengesetzte Taktarten | ~ — Vorlaufaufnahme | ~ — Vorlauf als Teil von Punch and Roll |
| Punch-Aufnahme | + — eine Transaktion, Standardaufnahme und geroutete Aufnahme | + — eine Transaktion, Standardaufnahme und geroutete Aufnahme | / | + — Punch and Roll |
| Loop-Aufnahme in Takes | + — eine Spur pro Durchgang, an dieselbe Gruppe angehängt | + — eine Spur pro Durchgang, an dieselbe Gruppe angehängt | / | ~ — Takes auf einem Clip, aus einer Liste ausgewählt |
| Take-Comping | + — Anhören, Übernehmen und Bearbeiten von Comp-Bereichen, Zusammenführen zu einer einzigen rückgängig machbaren Bearbeitung | + — Anhören, Übernehmen und Bearbeiten von Comp-Bereichen, Zusammenführen zu einer einzigen rückgängig machbaren Bearbeitung | / | / — kein Comp-Editor |
| Eingabeüberwachung und Pegelanzeige | + | + | + | + |

## Zeitleistenbearbeitung

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Ripple-Bearbeitungsvarianten | + — pro Clip, pro Spur und alle Spuren, bei Schnitt und Löschen | + — pro Clip, pro Spur und alle Spuren, bei Schnitt und Löschen | + — dieselben drei, bei Schnitt und Löschen | ~ — Ripple-Löschen bei einer Auswahl oder Lücke |
| Teilen, Verbinden und Teilen an Stille | + | + | + | ~ — Teilen und Zuschneiden, kein Verbinden von Clips |
| Clip-Gruppen | + | + | + | + |
| Clip-Lautstärke | + | + | + | + |
| Tonhöhe und Tempo pro Clip | + — anpassen, rendern oder zurücksetzen | + — anpassen, rendern oder zurücksetzen | + — anpassen, rendern oder zurücksetzen | ~ — Dehnen bleibt editierbar, Tonhöhe ist ein Effekt |
| Tempoänderungen folgen | + — Clips dehnen sich, wenn die Karte sich bewegt | + — Clips dehnen sich, wenn die Karte sich bewegt | + | / |
| Beat-bewusste Quantisierung und Groove | + — Warp-Karten mit einstellbarer Groove-Stärke | + — Warp-Karten mit einstellbarer Groove-Stärke | / | / |
| Einrasten auf Nulldurchgänge | + | + | + | + |
| Zeichnen auf Sample-Ebene | + | + | + — verfügbar, wenn bis auf einzelne Samples gezoomt wird | + — im Wellenform-Editor |
| Bearbeitung nur per Tastatur | + — jedes Bearbeitungselement hat eine Navigationsaktion | + — jedes Bearbeitungselement hat eine Navigationsaktion | + — Bearbeitungsaktionen, Zeitleiste und vertikale Spurenlineale lassen sich per Tastatur bedienen | ~ — umfangreiche Shortcuts, einige Panels benötigen die Maus |

## Spektrale Arbeit und Restaurierung

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Spektrogramm-Ansicht | + — mit Einstellungen pro Spur | + — mit Einstellungen pro Spur | + — mit Einstellungen pro Spur | + — Frequenz- und Tonhöhenanzeigen |
| Frequenzbegrenzte Auswahl | + | + | + | + — Markierauswahl und Lasso |
| Spektralpinsel | + | + | + | + — Pinsel und Spot-Heilung |
| Spektralen Bereich löschen oder verstärken | + — beide als direkte Aktionen | + — beide als direkte Aktionen | + — beide als direkte Aktionen | ~ — Effekt auf die Auswahl anwenden |
| Kurze Schäden reparieren | + — Reparatur | + — Reparatur | + — Reparatur | + — automatische Reparatur und Reparaturpinsel |
| Breitband-Rauschunterdrückung | + — mit einem erfassten Profil | + — mit einem erfassten Profil | + — mit einem erfassten Profil | + — Rauschunterdrückung, Adaptive Rauschunterdrückung, DeNoise |
| Hall entfernen | / — nur Desktop-Unterstützung | + — „Reverb reduzieren“ mit installiertem optionalem Modell und Engine | / | + — DeReverb |
| Werkzeuge für Klicks, Brummen und Sibilanz | ~ — Klickentfernung und De-Esser; kein eigener Netzbrummen-Entferner | ~ — Klickentfernung und De-Esser; kein eigener Netzbrummen-Entferner | ~ — nur Klickentfernung | + — DeClicker, DeHummer, DeEsser, Click/Pop Eliminator |
| Diagnose-Panel | ~ — Find Clipping als Analyser | ~ — Find Clipping als Analyser | ~ — Find Clipping als Analyser | + — Diagnosen mit Reparatur pro Problem |

## Effekte und Plug-ins

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Integrierte Effekt-Suite | + — von Audacity abgeleitete Effekte, enthaltene Nyquist-Plug-ins und eigene Effekte wie Bitcrusher und De-Esser | + — von Audacity abgeleitete Effekte, enthaltene Nyquist-Plug-ins und eigene Effekte wie Bitcrusher und De-Esser | + — 30 integrierte Effekte im festgelegten Build | + — etwa fünfzig, einschließlich Multiband-Dynamik |
| Echtzeit-Effekt-Rack pro Spur | + — ein umfangreicheres Echtzeit-Effektset als Upstream | + — ein umfangreicheres Echtzeit-Effektset als Upstream | + | + — sechzehn Slots pro Clip, Spur und Master |
| Parametrischer EQ | + — ein neuer parametrischer EQ mit automatisierbaren Bändern | + — ein neuer parametrischer EQ mit automatisierbaren Bändern | ~ — Filterkurve und grafischer EQ | + — parametrische, grafische und FFT-Filter |
| Effekt-Presets | + — anwenden, speichern, importieren, exportieren | + — anwenden, speichern, importieren, exportieren | + — anwenden, speichern, importieren, exportieren | + |
| Makros und Batch-Ketten | + — gespeicherte Makro-Bibliothek mit Vorlagen | + — gespeicherte Makro-Bibliothek mit Vorlagen | / — der gepinnte Build kommentiert das Makro-Menü aus | + — Favoriten und Batch Process |
| Drittanbieter-Plug-in-Formate | / — native Plug-ins benötigen die Desktop-Version | + — VST3, CLAP, AU, LV2, Linux-LADSPA und Vamp; plattformspezifisch, mit Einwilligung und Abschottung | + — VST3, AU, LV2 und Nyquist mit einem Plug-in-Manager | ~ — VST3 und AU auf macOS, kein CLAP oder LV2 |
| Nyquist-Skripting | + — gebündelte Plug-ins und der Nyquist-Prompt | + — gebündelte Plug-ins und der Nyquist-Prompt | + — gebündelte Plug-ins und der Nyquist-Prompt | / |
| Sandbox-Effektpakete | ~ — geprüfte WebAssembly-Pakete, eines wird ausgeliefert und externe sind eingezäunt | ~ — geprüfte WebAssembly-Pakete, eines wird ausgeliefert und externe sind eingezäunt | / | / |
| Virtuelle Instrumente | / | / | / | / |

## Mischen, Routing und Automatisierung

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mixer mit Kanalstreifen | + | + | ~ — Spur-Steuerungen und eine Master-Spur | + |
| Busse und Submixes | + — verschachtelt, mit Zyklusprüfung | + — verschachtelt, mit Zyklusprüfung | / | + — Bus-Spuren |
| Sends | + — Pre- und Post-Fader, mehrere Zuweisungen | + — Pre- und Post-Fader, mehrere Zuweisungen | / | + — Pre- und Post-Fader |
| VCA-Gruppen | + | + | / | / |
| Sidechain-Eingang | + | + | / | + — über Sends |
| Cue- und Control-Room-Mixe | + | + | / | / |
| Plug-in-Latenzkompensation | + — Wiedergabe, Monitoring, Busse, Sidechains, Rendering und Einfrieren | + — Wiedergabe, Monitoring, Busse, Sidechains, Rendering und Einfrieren | ~ — in den festgelegten Quellen nicht offengelegt | + |
| Automatisierungsspuren | + — Gain, Pan, Stummschalten, Sends, Busse und Plug-in-Parameter | + — Gain, Pan, Stummschalten, Sends, Busse und Plug-in-Parameter | ~ — Clip-Verstärkungshüllkurven; keine Spuren- oder Effektautomationsspuren | + — Lautstärke, Pan und Effektparameter |
| Automatisierungsmodi | + — Lesen, Trimmen, Berühren, Halten und Schreiben | + — Lesen, Trimmen, Berühren, Halten und Schreiben | / | ~ — Lesen, Schreiben, Halten und Berühren, kein Trimmen |
| Kurvenformen | + — Linie, Halten und Kurve | + — Linie, Halten und Kurve | ~ — nur Clip-Verstärkungshüllkurven | + — linear und Spline |
| Spur einfrieren | + — einfrieren, auftauen und festschreiben, ohne den Zustand zu verlieren | + — einfrieren, auftauen und festschreiben, ohne den Zustand zu verlieren | / | ~ — auf eine neue Spur übertragen |

## Pegel und Analyse

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Lautheitsmessgerät | + — nach EBU R 128, mit Verlauf | + — nach EBU R 128, mit Verlauf | / — ein Lautheitsnormalisierungseffekt, aber kein Messgerät | + — Loudness Radar nach ITU-R BS.1770 |
| Phasen- und Korrelationsmessgerät | + | + | / | + — Phasenmessgerät und Analyse |
| Surround-Messung | + | + | / | ~ — bis zu 5.1 |
| Spektraldiagramm | + — Plot Spectrum | + — Plot Spectrum | ~ — registriert, aber der gepinnte Build kommentiert es im Menü „Analysieren“ aus | + — Frequenzanalyse |
| Clipping und RMS in der Wellenform | + — projektweite Umschalter mit RMS-Überschreibungen pro Spur | + — projektweite Umschalter mit RMS-Überschreibungen pro Spur | + — beide, pro Projekt umschaltbar | ~ — Clipping-Anzeigen, RMS in Amplitudenstatistik |
| Sprachverständlichkeitskontrast | + — Kontrastanalysator | + — Kontrastanalysator | ~ — registriert, aber der gepinnte Build kommentiert es im Menü „Analysieren“ aus | / |

Öffnen Sie in Soundscaper das Menü **Spurvisualisierung** einer Spur, um **Halbwelle** oder **RMS in Wellenform anzeigen** umzuschalten. Die Standardansicht, die Frequenzen der 3-Band-Weiche und die Spektrogrammeinstellungen finden Sie unter **Bearbeiten → Einstellungen → Spuranzeige**.

## Kanäle und immersives Audio

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Kanäle pro Datei | + — bis zu 32 für PCM-Formate | + — bis zu 32 für PCM-Formate | ~ — Mono- und Stereospuren | + — bis zu 32 im Wellenformeditor |
| Surround-Mixing | + — Audio-Betten bis zu 7.1.4 | + — Audio-Betten bis zu 7.1.4 | / | ~ — bis zu 5.1 |
| Objektbasiertes Audio | + — Objekte neben Audio-Betten | + — Objekte neben Audio-Betten | / | / |
| ADM-Autoring und Durchleitung | + — BW64/ADM mit Konformitätsprüfungen | + — BW64/ADM mit Konformitätsprüfungen | / | / |
| Binaurale Wiedergabe | + — ein benanntes binaurales Modell | + — ein benanntes binaurales Modell | / | ~ — Binauraliser für Ambisonics |
| Ambisonics | / | / | / | + — erste Ordnung, mit VR-Panner |

## Unterstützung von Dateiformaten {#file-format-support}

`+` bedeutet Import und Export. `~` bedeutet nur Import oder nur Export. Bewegen Sie den Mauszeiger darüber, um Richtung, Codec-Einschränkungen und eventuell erforderliche Zusatzsoftware zu sehen.
`/` bedeutet, dass es in den geprüften Arbeitsabläufen nicht verfügbar ist. `?` bedeutet, dass der genaue Codec oder Container noch nicht verifiziert wurde.

| Format | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — Import | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — Import | ~ — Import unter macOS | + — :: Lesen und Schreiben hängen von der Plattform und den Dateimetadaten ab. | / | ~ — Import unter macOS | / | / | ~ — Import unter macOS | / | ? — SD2 | / |
| BWF | + | + | ~ — Import :: Liest BWF-Audio. Der generische WAV-Export schreibt keine Rundfunkmetadaten. | + | + — :: Offizielle Binärdateien lesen BWF und können Rundfunkmetadaten in WAV-Exporten schreiben. | + | + | + | + — :: WAV-Mischungen enthalten eine Broadcast-Wave-Zeitreferenz. | / | + — :: Importiert und exportiert Broadcast Wave, auch große Audiodateien. | / | + | + |
| RF64 | + | + | + — :: Verfügbar über „Weitere unkomprimierte Dateien“. | + | ~ — Import :: Die geprüfte Audioexport-Registrierung bietet WAV und W64. Ardour kann außerdem in RF64 aufnehmen. | + | / | + | + | / | + — :: Importiert und exportiert Audiodateien über 4 GB, einschließlich RF64. | / | / — :: CAF-/ADM-Alternativen. Für normale PCM-Mischungen ist keine allgemeine RF64-Ausgabe dokumentiert. | + |
| BW64 | + | + | ~ — FFmpeg :: Nur Import. Erfordert die optionale FFmpeg-Bibliothek. | / | / | + | / | ~ — Import :: Generische BW64-Eingabe wird unterstützt. ADM BWF hat einen eigenen Eintrag. | ~ — Import :: Die Ausgabe großer Dateien verwendet RF64. | / | / | / | / — :: ADM BWF wird separat behandelt. | / — :: ADM BWF wird separat behandelt. |
| ADM BWF | + | + | / | / | / | / — Externe Plug-ins | / | + — :: Import und Export von Dolby-Atmos-ADM-Mastern. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — Import | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio liest WavPack und exportiert es über den mitgelieferten Edison-Editor. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — Import :: Die geprüfte Formatliste dokumentiert das Lesen von MP2. | + | / | ~ — Import | / | / | / | / | ~ — Import |
| MP3 | + | + | + | + | + — :: Offizielle Binärdateien enthalten Unterstützung für die Kodierung; Quell- und Distributions-Builds hängen von ihrer libsndfile- oder FFmpeg-Konfiguration ab. | + | + | + | ~ — Import | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: Ogg-Opus-Export ist in offiziellen Binärdateien aktiviert; andere Builds benötigen eine geeignete libsndfile-Version. | + | + | / | ~ — Import | / | / | ~ — Export :: Bitwig dokumentiert die Opus-Ausgabe. Opus fehlt in der Importliste. | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — Import | + | ~ — Import | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: Nur Import. Erfordert die optionale FFmpeg-Bibliothek. | ? — MPC :: Adobe führt MPC auf. Der ältere Formatleitfaden ordnet die Erweiterung libsndfile zu, das Audiodaten von Akai-MPC-Samplern liest. | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: Erfordert die optionale FFmpeg-Bibliothek. | ~ — Import :: Der eigenständige Export erfordert eine separate Übergabe an Adobe Media Encoder. | ~ — FFmpeg :: Nur Import. | + — :: Betriebssystem-/FFmpeg-Encoder. Verfügbare Encoder und Container hängen von Plattform und konfiguriertem Video-/FFmpeg-Backend ab. | + | + — Mac :: M4A-Export ist für macOS dokumentiert; AAC in einer MOV-Datei ist eine separate Video-Mischoption. | ~ — Import | + | ~ — Import unter macOS :: AAC-Ton in exportiertem Video ist ein separater Workflow. | ~ — Import | + | ~ — Import :: Cubase liest M4A. Die enthaltene SpectraLayers-Go-Erweiterung bietet AAC-Export. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — Import | ? — ADTS | ~ — Import | ~ — Import | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — Import :: Abhängig vom AAC-Decoder des Browsers. | + | ~ — FFmpeg :: Nur Import. Erfordert die optionale FFmpeg-Bibliothek. | ~ — Import | ~ — FFmpeg :: Nur Import. | ~ — FFmpeg :: Nur Import. | ~ — Export | ? — HE-AAC | ~ — Import · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — Import |
| AC-3 | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MP4 / Matroska. | / | / | ~ — Import | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MP4 / Matroska. | / | / | ~ — Import · 5.1 | / | / | / | ~ — Export · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — Export :: Exportiert einen Spatial-Audio-Mix zur Wiedergabeprüfung. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MP4 / Matroska. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: Nur Import. Erfordert eine kompatible externe FFmpeg-Installation. | ~ — FFmpeg :: Nur Import. Erfordert die optionale FFmpeg-Bibliothek. | / | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MP4. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MP4 / Matroska. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem Matroska. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MP4. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MP4 / Matroska. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Import unter Windows | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — Import | / | / | / | / | / | ~ — Import | / | ~ — Import unter Windows |
| WMA Lossless / Voice / Professional | ~ — Import :: Nur ungeschützte Dateien. | ~ — Import :: Nur ungeschützte Dateien. | ~ — FFmpeg :: Nur Import. Erfordert die optionale FFmpeg-Bibliothek. | ? — Windows DLMS | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. | / | / | / | / | / | ? — WMA | / | ~ — Import unter Windows · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: Verfügbare Modi hängen vom FFmpeg-Build ab. | / | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem MOV. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — Import :: Der optionale Desktop-Entwicklungsdecoder unterstützt rohes `.wb+`-Mono-Core-Audio. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: Verfügbar über „Weitere unkomprimierte Dateien“. | ~ — Import · libsndfile | ~ — Import · libsndfile | ~ — Import · μ-law WAV | ? — G.711 | / | ~ — Import | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — Export :: Wählen Sie für den Export unter „Andere unkomprimierte Dateien“ RAW und VOX ADPCM aus. | ~ — Import | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem WAV. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem Matroska. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: Nur Export. Erfordert die optionale FFmpeg-Bibliothek. | / | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem WAV. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem Matroska. | / | / | / | / | / | / | / | / |
| G.729 | ~ — Import | ~ — Import | ~ — FFmpeg :: Nur Import. Erfordert die optionale FFmpeg-Bibliothek. | / | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem WAV. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Nur Import. Unterstützte Container sind unter anderem Matroska. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — Import :: ATRAC1 in AEA und ATRAC3 oder ATRAC3plus in WAV und OMA. | ~ — Import :: ATRAC1 in AEA und ATRAC3 oder ATRAC3plus in WAV und OMA. | ~ — FFmpeg :: Nur Import. Erfordert die optionale FFmpeg-Bibliothek. | / | ~ — FFmpeg :: Nur Import. Kopiere die Datei in das Projekt, indem du sie aus dem Dateimanager hineinziehst. Dieser Weg verwendet FFmpeg. | ~ — FFmpeg :: Importiert ATRAC3 in AVI-Dateien. | / | / | / | / | / | / | / | / |
| Matroska-Audio | ~ — Import :: Eigenständiges `.mka` hängt vom verfügbaren Browserdecoder ab. | ~ — FFmpeg :: Nur Import. Eigenständiges `.mka` erfordert kompatibles externes FFmpeg. | + — FFmpeg | / | / | ~ — FFmpeg :: Importiert eigenständige `.mka`-Dateien. | / | / | ~ — Import | / | / | / | / | / |
| REX / REX2 | ~ — Import :: Beim Import von Mono- und Stereo-Loops (`.rex`, `.rcy`, `.rx2`, `.rex2`) bleibt das Quelltempo erhalten. Der **Quellmonitor** zeigt die Schnittpositionen in der Wellenform des Clips als schreibgeschützte Hilfslinien. | ~ — Import :: Beim Import von Mono- und Stereo-Loops (`.rex`, `.rcy`, `.rx2`, `.rex2`) bleibt das Quelltempo erhalten. Der **Quellmonitor** zeigt die Schnittpositionen in der Wellenform des Clips als schreibgeschützte Hilfslinien. | / | / | / | ~ — Import | / | ~ — Import | / | ~ — Import | ~ — Import | / | ? — REX :: Ältere Logic-Versionen dokumentierten den ReCycle-Import. Die Unterstützung in Logic Pro 13 ist weiterhin nicht bestätigt. | ~ — Import :: Erfordert die REX Shared Library. |

**Soundscaper Web (M4A).** AAC-LC-Kodierung erfordert Browserunterstützung für WebCodecs.

Weitere Informationen zu Codec- und Containerbeschränkungen finden Sie in der [Referenz zu Exportformaten](/reference/generated/formats/).

Zu den Quellen für Formate gehören der [FFmpeg-Leitfaden von Audacity](https://www.audacityteam.org/manual/installing-ffmpeg/), die [Importreferenz von Audition](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), die [lesbaren und schreibbaren Formate von REAPER](https://www.reaper.fm/about.php) und die [Funktionsliste von Bitwig](https://www.bitwig.com/feature-list/).
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## Export und Lieferung

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Benutzerdefinierte Encoder-Einstellungen | ~ — Steuerelemente je Format; eigene FFmpeg-Argumente sind nicht verfügbar | ~ — Steuerelemente je Format; eigene FFmpeg-Argumente sind nicht verfügbar | + — ein benutzerdefiniertes FFmpeg-Ziel | + — Formatoptionen |
| Export-Warteschlange | + — Pause, Abbrechen, Wiederholen und Neuordnen | + — Pause, Abbrechen, Wiederholen und Neuordnen | / — „Mehrere exportieren“ ist ein einzelner sequenzieller Vorgang, keine Auftragswarteschlange | ~ — Stapelverarbeitung ohne Warteschlangenkontrolle |
| Stems und Alternativen in einem Durchgang | + — gemeinsam mit dem Mix in der Warteschlange | + — gemeinsam mit dem Mix in der Warteschlange | ~ — „Mehrere exportieren“ schreibt jede Spur einzeln, stellt den Mix und alternative Renderings aber nicht gemeinsam in eine Warteschlange | ~ — ein Mixdown pro Stem |
| Lieferung Region für Region | + — Mastering-Sequenzen mit Metadaten, Lücken und Fades pro Region | + — Mastering-Sequenzen mit Metadaten, Lücken und Fades pro Region | + — „Mehrere exportieren“ schreibt jeden beschrifteten Bereich in eine eigene Datei | + — Export-Marker zu separaten Dateien |
| Lautheitsnormalisierung beim Export | + — Teil des Lieferplans | + — Teil des Lieferplans | ~ — Effekt zuerst ausführen | + — Match Loudness |
| Dither und Kanalzuordnung | + — explizite Steuerelemente | + — explizite Steuerelemente | ~ — Dither in den Einstellungen | + — explizite Steuerelemente |
| Lieferbericht | + — detailliert pro Auftrag | + — detailliert pro Auftrag | / | / |
| Render-Warteschlange übersteht einen Neustart | / — dauerhafte Wiederherstellung von Renderaufträgen erfordert die Desktop-Version | + — setzt nach einem Neustart ab Byte null mit einem Absturzprotokoll fort | / | / |

Soundscaper Desktop kann für unterstützte Exportformate konfiguriertes FFmpeg verwenden. Der aktuelle Editor bietet keine beliebigen FFmpeg-Argumente und nicht jeden FFmpeg-Encoder an. Die registrierten Ziele finden Sie unter [Exportformate](/reference/generated/formats/). Audacitys [Export-Workflow](https://www.audacityteam.org/manual/getting-started/export-your-audio/) ergänzt Formate durch eine optionale FFmpeg-Installation. Audition bietet eine feste Auswahl an Dateischreibern und eine [Übergabe an Adobe Media Encoder](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html).

## Austausch mit anderen Tools

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Audacity-Projekte | + — AUP, AUP3 und AUP4 als Import; AUP3 und AUP4 als Export mit Kompatibilitätsbericht | + — AUP, AUP3 und AUP4 als Import; AUP3 und AUP4 als Export mit Kompatibilitätsbericht | + — AUP-, AUP3- und AUP4-Import; AUP4-Export, kein AUP3-Export | / |
| Audition-Sitzungen | / — SESX-Import erfordert die Desktop-Version | ~ — `.sesx`-Audioimport mit Auslassungsbericht; kein Export | / — kein SESX-Import im festgelegten Build | + — nativ |
| EDL | ~ — Export auf CMX3600-Ebene, kein Import | ~ — Export auf CMX3600-Ebene, kein Import | / | / |
| OpenTimelineIO | ~ — nur Export | ~ — nur Export | / | / |
| FCPXML | ~ — nur Export | ~ — nur Export | / | + — Import und Export |
| DAWproject | + — Import und Export, mit Austauschbericht | + — Import und Export, mit Austauschbericht | / | / |
| OMF | / | / | / | ~ — Import und Export |
| Rückweg mit einem Videoeditor | ~ — übergibt dasselbe Projekt an Framescaper, ohne Medien zu kopieren | ~ — übergibt dasselbe Projekt an Framescaper, ohne Medien zu kopieren | / | + — Dynamic Link mit Premiere Pro |
| Austausch von Labels und Markern | + — Import und Export | + — Import und Export | + — Import und Export | + — Markerlisten |

Informationen zum Import einer aus Audition stammenden `.sesx`-Datei findest du unter [Projektdateien](/projects-and-data/project-files/): Dort wird erklärt, welche Audioeinstellungen in Soundscaper übernommen und was im Bericht als ausgelassen gekennzeichnet wird.

## Video

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Video als Referenz importieren | + — auf der Timeline, mit verknüpftem Audio | + — auf der Timeline, mit verknüpftem Audio | / | ~ — eine Videospur, nur Vorschau |
| Videotimeline-Bearbeitung | ~ — grundlegende Bearbeitung, die vollständige Oberfläche ist Framescaper | ~ — grundlegende Bearbeitung, die vollständige Oberfläche ist Framescaper | / | / |
| Videoexport | ~ — MP4 und WebM, sofern WebCodecs im Browser die erforderlichen Codecs unterstützen | + — MP4 und WebM mit einem verifizierten Desktop-Codec-Anbieter | / | / — nur Audio |
| Compositing, Color Grading und Effekte | ~ — in Framescaper, im selben Projekt | ~ — in Framescaper, im selben Projekt | / | / |

## Maschinenunterstützung

Die Desktop-Unterstützung ist verfügbar, nachdem optionale Modellgewichte und eine passende native Engine installiert wurden; diese Workflows gibt es in der Web-Version nicht. Der Modell-Manager installiert beides. Unter [Lokale Unterstützung](/reference/generated/local-assistance/) finden Sie die verfügbaren Workflows und Modelle.

| Funktion | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Sprachverbesserung | / — nur Desktop-Unterstützung | + — mit installiertem optionalem Modell und Engine | / | + — Enhance Speech |
| Transkription und Diarisation | / — nur Desktop-Unterstützung | + — mit installierten optionalen Modellen und Engines | / | / — Transkripte befinden sich in Premiere Pro |
| Quellen-Trennung in Stems | / — nur Desktop-Unterstützung | + — mit installiertem optionalem Modell und Engine | / | / |
| Automatisches Ducking | + — Auto Duck-Effekt | + — Auto Duck-Effekt | + — Auto Duck-Effekt | + — Essential Sound Ducking |
| Beat- und Shot-Erkennung | / — Beat-Erkennung erfordert die Desktop-Version; Schnitterkennung ist in Framescaper verfügbar | ~ — Beat-Erkennung mit optionalem Modell; Schnitterkennung ist in Framescaper verfügbar | / | ~ — Remix passt Musik automatisch an das Tempo an |
| Läuft vollständig auf Ihrem Gerät | + — lokale Verarbeitung im Browser; keine Modellinferenz | + — lokale Verarbeitung und Offline-Inferenz nach der Modellinstallation | + — keine Inferenz | ~ — einige Funktionen werden in der Adobe-Cloud verarbeitet |
| Modelle sind optional und entfernbar | / — keine Modellinstallation in der Web-Version | + — separat heruntergeladen, mit Digest festgeschrieben und löschbar | + — nichts zu installieren | / — mit der Anwendung gebündelt |

## Was die Unterschiede insgesamt bedeuten

Audacity 4 ist ein Editor mit einem einzelnen Durchlauf. Im festgelegten Build gibt es keine Busse, Sends, Automationsspuren für Spuren oder Effekte und keine Makros. Clip-Verstärkungshüllkurven ermöglichen Lautstärkeautomation innerhalb eines Clips. Soundscaper behält dieses Bearbeitungsmodell bei und ergänzt Spur- und Effektautomation, Mischen und Bereitstellung sowie Aufnahme-, Video- und Austauschfunktionen, die Audacity nicht bietet.

Audition führt weiterhin bei der Restaurierungstiefe, bei Rückwegen zu
Premiere Pro und bei Ambisonics. Wo Soundscaper führt, ist die immersive
Lieferung, die Projektbehandlung und die Tatsache, dass es in einem Browser auf
Hardware läuft, die keiner der anderen unterstützt.

Wenn Sie bereits in Audacity arbeiten, siehe
[Projektdateien und Audacity-Austausch](/projects-and-data/project-files/) für
Informationen dazu, wie man ein Projekt überträgt.
