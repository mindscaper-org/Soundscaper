---
title: "Reutilizar un proyecto guardado como audio vinculado"
description: "Inserta un proyecto guardado en otro arreglo y sigue sus cambios posteriores."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"es"} -->

Inserta un proyecto guardado en otro arreglo y sigue sus cambios posteriores.

## Antes de empezar

En el escritorio, guardar el proyecto secundario como un archivo `.sscape`. En el navegador, guardarlo en la misma biblioteca de proyectos local. Terminar su mezcla primero. Renderizar y confirmar el procesamiento nativo de complemento activo a audio antes de usar el renderizador de subproyecto en segundo plano.

## Pasos

1. Abrir el proyecto principal. En el escritorio, elegir **Archivo > Insert subproject** y seleccionar el archivo del proyecto secundario. En el navegador, elegir **Archivo > Subprojects**, seleccionar el proyecto secundario en **Project to insert or relink**, luego elegir **Insert subproject**.
2. La mezcla publicada aparece en una nueva pista. Abrir **Archivo > Subprojects** para administrar el enlace.
3. Selecciona el vínculo en **Linked subprojects** y elige **Open subproject** para editar el hijo. Guárdalo y vuelve al proyecto principal para escuchar el audio actualizado.
4. Elige **Pin current audio** para conservar esta revisión o **Make independent audio** para dejar de seguir el proyecto hijo.

## Comprobar el resultado

La ubicación del proyecto principal se mantiene cuando se actualiza el hijo. Reprodúcelo después de actualizarlo y comprueba el principio y el final. Si la mezcla del hijo es más corta, se rellena con silencio dentro del intervalo publicado original.

## Límites y recuperación

La duración publicada y el diseño de canales permanecen fijos; insertar otro posicionamiento para un rango diferente. Un archivo principal portátil incluye el audio instalado, pero no el proyecto secundario editable. Transferir el proyecto secundario por separado. Elegir **Relink to project file** en el escritorio o **Relink to selected project** en el navegador. Los enlaces cíclicos son rechazados.
