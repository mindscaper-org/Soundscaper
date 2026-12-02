---
title: "Reproducir MIDI cun instrumento"
description: "Escolle un sintetizador para as notas MIDI e conserva a interpretación editable."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"gl"} -->

Escolle un sintetizador para as notas MIDI e conserva a interpretación editable.

## Antes de comezar

Abre ou importa MIDI, ou crea unha pista nova en Soundscaper. As opcións de reprodución integradas varían segundo os instrumentos nativos opcionais. Os instrumentos de complementos nativos requiren a aplicación de escritorio e o complemento correspondente activado.

## Pasos

1. Se necesitas unha pista, escolle **Pistas > Engadir pista nova > MIDI track (beta)**.
2. Abre **Xanela > Piano roll (beta)**. Preme nun punto bale na cuadrícula para engadir unha nota. Preme co botón dereito nunha nota para eliminarla, ou selecciónaa e prema **Delete**. Arraste unha barra na canle de velocidade para cambiar a forza coa que se reproduce unha nota.
3. Elixe **Instrument** debaixo de **Efectos** no cabeceira da pista MIDI. Para un instrumento nativo, abre **Instrument settings** para axustar o seu son e gardar unha predefinição.
4. Inicia a reprodución, comproba as notas e o sustain, garda o proxecto e ábreo de novo.

## Comprobar o resultado

Deberías escoitar o instrumento seleccionado e as notas deberían seguir editables no piano roll. A configuración e os preaxustes do instrumento deberían recuperarse ao abrir de novo o proxecto se está instalado o complemento necesario.

## Exporta con diferentes canles MIDI

Elixe **Ficheiro > Outras exportacións > Export MIDI with channel mapping** para asignar o canle de saída para cada pista no ficheiro MIDI. A reprodución no proxecto conserva as súas asignacións de canle existentes.

## Límites e recuperación

Os instrumentos nativos están dispoñibles en pistas MIDI, non nas pistas de audio normais. Un preaxuste gardado non inclúe o binario do complemento nin as súas bibliotecas externas. Os instrumentos incluídos están activados por defecto nos paquetes de escritorio compatibles; outros poden precisar o [Xestor de complementos](/soundscaper/use-desktop-plugins/). Comproba a reprodución e a exportación no ordenador de destino antes de depender do mesmo timbre.
