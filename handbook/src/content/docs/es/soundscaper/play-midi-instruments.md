---
title: "Reproducir MIDI con un instrumento"
description: "Elige un sintetizador para las notas MIDI y conserva la interpretación editable."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"es"} -->

Elige un sintetizador para las notas MIDI y conserva la interpretación editable.

## Antes de empezar

Abre o importa MIDI, o crea una pista nueva en Soundscaper. Las opciones de reproducción integradas varían según los instrumentos nativos opcionales. Los instrumentos de complementos nativos requieren la aplicación de escritorio y el complemento correspondiente habilitado.

## Pasos

1. Si necesitas una pista, elige **Menú de pistas > Añadir nueva pista > MIDI track (beta)**.
2. Abre **Ventana > Piano roll (beta)**. Haz clic en un espacio vacío de la cuadrícula para agregar una nota. Haz clic con el botón derecho en una nota para eliminarla, o selecciónala y presiona **Delete** (Supr). Arrastra una barra en la pista de velocidad para cambiar la intensidad con la que se reproduce una nota.
3. Elige **Instrument** debajo de **Efectos** en el encabezado de la pista MIDI. Para un instrumento nativo, abre **Instrument settings** para ajustar su sonido y guardar un preset.
4. Inicia la reproducción, comprueba las notas y el sustain y guarda el proyecto. Vuelve a abrirlo.

## Comprobar el resultado

Deberías oír el instrumento seleccionado y las notas deberían seguir siendo editables en el piano roll. Los ajustes y las preselecciones del instrumento deberían restaurarse al volver a abrir el proyecto si está instalado el complemento requerido.

## Exporta con diferentes canales MIDI

Elige **Archivo > Exportar otros > Export MIDI with channel mapping** para asignar el canal de salida para cada pista en el archivo MIDI. La reproducción en el proyecto conserva sus asignaciones de canal existentes.

## Límites y recuperación

Los instrumentos nativos se ofrecen en pistas MIDI, no en pistas de audio normales. Un ajuste guardado no incluye el binario del complemento ni sus bibliotecas externas. Los instrumentos incluidos están habilitados de forma predeterminada en los paquetes de escritorio compatibles; otros pueden necesitar el [Administrador de complementos](/soundscaper/use-desktop-plugins/). Comprueba la reproducción y la exportación en el ordenador de destino antes de contar con el mismo timbre.
