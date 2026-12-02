---
title: "Redă MIDI printr-un instrument"
description: "Alege un sintetizator pentru notele MIDI și păstrează interpretarea editabilă."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"ro"} -->

Alege un sintetizator pentru notele MIDI și păstrează interpretarea editabilă.

## Înainte de a începe

Deschide sau importă MIDI ori creează o pistă nouă în Soundscaper. Opțiunile de redare integrate diferă de instrumentele native opționale. Instrumentele plugin native necesită aplicația desktop și pluginul corespunzător activat.

## Pași

1. Dacă ai nevoie de o pistă, alege **Meniu Piste > Adaugă pistă nouă > MIDI track (beta)**.
2. Deschideți **Fereastră > Piano roll (beta)**. Faceți clic într-un spațiu gol din grilă pentru a adăuga o notă. Faceți clic dreapta pe o notă pentru a o elimina, sau selectați-o și apăsați **Delete**. Trageți o bară în pista de viteză pentru a modifica cât de tare este cântată o notă.
3. Selectați **Instrument** sub **Efecte** în antetul pistei MIDI. Pentru un instrument nativ, deschideți **Instrument settings** pentru a ajusta sunetul și a salva un preset.
4. Pornește redarea, verifică notele și sustainul, apoi salvează și redeschide proiectul.

## Verifică rezultatul

Ar trebui să auzi instrumentul selectat, în timp ce notele rămân editabile în piano roll. Setările instrumentului și presetările ar trebui să reapară la redeschidere dacă pluginul necesar este instalat.

## Exportați cu canale MIDI diferite

Selectați **Fișier > Export alte formate > Export MIDI with channel mapping** pentru a atribui canalul de ieșire pentru fiecare pistă din fișierul MIDI. Redarea în proiect își păstrează atribuirile de canal existente.

## Limite și recuperare

Instrumentele native sunt disponibile pe piste MIDI, nu pe piste audio obișnuite. Un preset salvat nu include binarul pluginului sau bibliotecile sale externe. Instrumentele incluse sunt activate implicit în pachetele desktop compatibile; altele pot necesita [Plugin Manager](/soundscaper/use-desktop-plugins/). Verifică redarea și exportul pe computerul de destinație înainte de a te baza pe același timbru.
