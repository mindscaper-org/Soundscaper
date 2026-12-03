---
title: "Tu primer proyecto de Framescaper"
description: "Importa vídeo, realiza una edición en la línea de tiempo y prepara la secuencia para exportar."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"es"} -->

## 1. Importar un video

Seleccione **Archivo → Importar** y elija un video compatible. El video importado y su audio extraído entran en el Bin de Proyecto como un solo elemento multimedia y generalmente se colocan en pistas vinculadas adyacentes.

El video original se almacena como medio del proyecto. Los carteles y los miniaturas de la película son vistas previas desechables y se pueden regenerar.

En escritorio, elige **Archivo > Importar CineForm como MP4** para editar un MOV de CineForm. Se necesita una instalación externa compatible de FFmpeg, configurada en **Editar > Preferencias > General**. El proyecto guarda una copia SDR H.264 con AAC de la primera pista de audio, si la hay. El MOV seleccionado permanece en el disco.

## 2. Revisar fuente y secuencia

Utilice el Monitor de Fuente para inspeccionar el material antes de colocarlo o ajustarlo. Utilice la Previsualización de Video para inspeccionar la secuencia compuesta.

Las ediciones de imagen y audio vinculadas se mueven, dividen, recortan y estiran juntas a menos que las desvincule explícitamente. Reproduzca a través de cada edición para verificar tanto la imagen como el sonido.

## 3. Organizar y finalizar

Utilice los comandos de edición de línea de tiempo para recortes y movimientos ordinarios. Framescaper también expone efectos de video, geometría, composición, secuencias anidadas y comandos de multicámara cuando la selección actual los admite.

Guarde el proyecto local y continúe con [exportación de video](/framescaper/video-export/).