---
title: "Seu primeiro projeto Framescaper"
description: "Importe um vídeo, faça uma edição na linha do tempo e prepare a sequência para exportação."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"pt-BR"} -->

## 1. Importe um vídeo

Escolha **Arquivo → Importar** e selecione um vídeo suportado. O vídeo importado e seu áudio extraído entram no Binário do Projeto como um único item de mídia e geralmente são posicionados em faixas ligadas adjacentes.

O vídeo original é armazenado como mídia do projeto. Cartazes e miniaturas de filmstrip são visualizações descartáveis e podem ser regeneradas.

No desktop, escolha **Arquivo > Importar CineForm como MP4** para editar um CineForm MOV. Isso exige uma instalação compatível do FFmpeg externo, configurada em **Editar > Preferências > Geral**. O projeto salva uma cópia SDR H.264 com AAC da primeira faixa de áudio, quando houver. O MOV selecionado permanece no disco.

## 2. Revise a fonte e a sequência

Use o Monitor de Origem para inspecionar o material antes de colocá-lo ou ajustá-lo. Use
a Pré-visualização de Vídeo para inspecionar a sequência composta.

Edições de imagem e áudio ligadas movem, dividem, cortam e esticam juntas, a menos
que você as desligue explicitamente. Reproduza cada edição para verificar tanto a imagem quanto
a som.

## 3. Organize e finalize

Use os comandos de edição de linha do tempo para cortes e movimentos comuns. O Framescaper também
expõe efeitos de vídeo, geometria, composição, sequências aninhadas e comandos de várias câmeras quando a seleção atual os suporta.

Salve o projeto local e continue para [exportação de vídeo](/framescaper/video-export/).
