---
title: "O seu primeiro projeto Framescaper"
description: "Importe vídeo, faça uma edição de linha do tempo e prepare a sequência para exportação."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"pt-PT"} -->

## 1. Importar um vídeo

Selecione **Arquivo → Importar** e escolha um vídeo suportado. O vídeo importado e o seu áudio extraído entram no Projeto como um único item de mídia e são normalmente colocados em faixas ligadas adjacentes.

O vídeo original é armazenado como mídia do projeto. Os cartazes e miniaturas de filmstrip são visualizações descartáveis e podem ser regeneradas.

No computador, escolha **Ficheiro > Importar CineForm como MP4** para editar um CineForm MOV. Isso exige uma instalação compatível do FFmpeg externo, configurada em **Editar > Preferências > Geral**. O projeto salva uma cópia SDR H.264 com AAC da primeira faixa de áudio, se existir. O MOV selecionado permanece no disco.

## 2. Revisar fonte e sequência

Utilize o Monitor de Origem para inspecionar o material antes de o colocar ou ajustar. Utilize a Pré-visualização de Vídeo para inspecionar a sequência composta.

Edições de imagem e áudio ligadas movem-se, dividem-se, cortam-se e esticam-se juntas, a menos que as desligue explicitamente. Reproduza cada edição para verificar tanto a imagem como o som.

## 3. Organizar e finalizar

Utilize os comandos de edição de linha do tempo para cortes e movimentos normais. O Framescaper também expõe efeitos de vídeo, geometria, composição, sequências aninhadas e comandos multicâmera quando a seleção atual os suporta.

Guarde o projeto local e continue para [exportação de vídeo](/framescaper/video-export/).
