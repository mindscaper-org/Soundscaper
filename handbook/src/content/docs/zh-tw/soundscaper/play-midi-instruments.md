---
title: "透過樂器播放 MIDI"
description: "為 MIDI 音符選擇合成器，並保留可編輯的演奏內容。"
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"zh-TW"} -->

為 MIDI 音符選擇合成器，並保留可編輯的演奏內容。

## 開始之前

開啟或匯入 MIDI，或在 Soundscaper 中建立新音軌。內建播放選項與選用的原生樂器不同。原生外掛程式樂器需要桌面應用程式和相符且已啟用的外掛程式。

## 步驟

1. 如需音軌，請選擇 **音軌 > 新增音軌 > MIDI track (beta)**。
2. 開啟 **視窗 > Piano roll (beta)**。按一下網格上的空白處以新增音符。以右鍵按一下音符以移除它，或選取它並按下 **Delete**。
3. 在 MIDI 軌道標頭中的 **效果器** 下方選擇 **Instrument**。對於原生樂器，開啟 **Instrument settings** 以調整其聲音並儲存預設值。
4. 開始播放，檢查音符和延音，然後儲存並重新開啟專案。

## 檢查結果

你應該會聽到所選樂器的聲音，而鋼琴捲軸中的音符仍可編輯。如果已安裝必要的外掛程式，重新開啟時樂器設定和預設都會恢復。

## 以不同的 MIDI 頻道匯出

選擇 **檔案 > 匯出其他 > Export MIDI with channel mapping**，以將 MIDI 檔案中每個軌道的輸出頻道指定為。專案中的播放保留其現有的頻道指派。

## 限制與復原

原生樂器適用於 MIDI 音軌，而不是一般音訊軌。儲存的預設不會包含外掛程式二進位檔或外部程式庫。支援的桌面套件預設會啟用內建樂器；其他樂器可能需要 [Plugin Manager](/soundscaper/use-desktop-plugins/)。依賴相同音色之前，請在目標電腦上檢查播放和匯出結果。
