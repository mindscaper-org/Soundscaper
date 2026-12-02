---
title: "Reproduzir MIDI por um instrumento"
description: "Escolha um sintetizador para as notas MIDI e mantenha a execução editável."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"pt-BR"} -->

Escolha um sintetizador para as notas MIDI e mantenha a execução editável.

## Antes de começar

Abra ou importe MIDI, ou crie uma nova faixa no Soundscaper. As opções de reprodução integradas variam em relação aos instrumentos nativos opcionais. Instrumentos de plug-in nativo exigem o aplicativo para desktop e o plug-in correspondente ativado.

## Etapas

1. Escolha **Faixas > Adicionar nova faixa > MIDI track (beta)** se precisar de uma faixa.
2. Abra **Janela > Piano roll (beta)**. Clique em um local vazio na grade para adicionar uma nota. Clique com o botão direito em uma nota para removê-la, ou selecione-a e pressione **Delete**. Arraste uma barra na faixa de velocidade para alterar a intensidade com que uma nota é tocada.
3. Escolha **Instrument** abaixo de **Efeitos** no cabeçalho da faixa MIDI. Para um instrumento nativo, abra **Instrument settings** para ajustar seu som e salvar um preset.
4. Inicie a reprodução, confira as notas e a sustentação; em seguida, salve o projeto e abra-o novamente.

## Verifique o resultado

Você deve ouvir o instrumento selecionado enquanto as notas permanecem editáveis no piano roll. As configurações do instrumento e os presets devem retornar ao reabrir o projeto quando o plug-in necessário estiver instalado.

## Exportar com diferentes canais MIDI

Escolha **Arquivo > Outras exportações > Export MIDI with channel mapping** para atribuir o canal de saída para cada faixa no arquivo MIDI. A reprodução no projeto mantém suas atribuições de canal existentes.

## Limites e recuperação

Instrumentos nativos são oferecidos em faixas MIDI, não em faixas de áudio comuns. Um preset salvo não inclui o binário do plug-in nem suas bibliotecas externas. Instrumentos incluídos vêm ativados por padrão nos pacotes de desktop compatíveis; outros podem exigir o [Plugin Manager](/soundscaper/use-desktop-plugins/). Confira a reprodução e a exportação no computador de destino antes de confiar no mesmo timbre.
