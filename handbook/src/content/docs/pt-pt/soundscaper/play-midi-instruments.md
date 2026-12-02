---
title: "Reproduzir MIDI através de um instrumento"
description: "Escolha um sintetizador para notas MIDI e mantenha a execução editável."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"pt-PT"} -->

Escolha um sintetizador para notas MIDI e mantenha a execução editável.

## Antes de começar

Abra ou importe MIDI, ou crie uma nova faixa no Soundscaper. As opções de reprodução integradas variam em relação aos instrumentos nativos opcionais. Os instrumentos de plug-ins nativos requerem a aplicação para computador e o plug-in correspondente activado.

## Passos

1. Se precisar de uma faixa, escolha **Faixas > Adicionar nova faixa > MIDI track (beta)**.
2. Abra **Janela > Piano roll (beta)**. Clique num local vazio na grelha para adicionar uma nota. Clique com o botão direito do rato numa nota para a remover, ou selecione-a e prima **Delete**. Arraste uma barra na faixa de velocidade para alterar a intensidade com que uma nota é tocada.
3. Escolha **Instrument** abaixo de **Efeitos** no cabeçalho da faixa MIDI. Para um instrumento nativo, abra **Instrument settings** para ajustar o seu som e guardar uma predefinição.
4. Inicie a reprodução, verifique as notas e a sustentação, guarde o projecto e volte a abri-lo.

## Verificar o resultado

Deverá ouvir o instrumento seleccionado enquanto as notas continuam editáveis no piano roll. As definições do instrumento e as predefinições deverão reaparecer ao reabrir o projecto, desde que o plug-in necessário esteja instalado.

## Exportar com diferentes canais MIDI

Escolha **Ficheiro > Exportar outro > Export MIDI with channel mapping** para atribuir o canal de saída para cada faixa no ficheiro MIDI. A reprodução no projeto mantém as atribuições de canal existentes.

## Limites e recuperação

Os instrumentos nativos são disponibilizados em faixas MIDI, não em faixas de áudio comuns. Uma predefinição guardada não inclui o ficheiro binário do plug-in nem as bibliotecas externas. Os instrumentos incluídos estão activados por predefinição nos pacotes para computador suportados; outros podem exigir o [Plugin Manager](/soundscaper/use-desktop-plugins/). Verifique a reprodução e a exportação no computador de destino antes de contar com o mesmo timbre.
