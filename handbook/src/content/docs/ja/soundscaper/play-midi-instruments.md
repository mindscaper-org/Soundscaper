---
title: "MIDI を楽器で再生する"
description: "MIDI ノート用のシンセサイザーを選び、編集可能な演奏を保ちます。"
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"ja"} -->

MIDI ノート用のシンセサイザーを選び、編集可能な演奏を保ちます。

## 始める前に

MIDI を開くか読み込むか、Soundscaper で新しいトラックを作成します。内蔵の再生方法と、任意で使えるネイティブ楽器は異なります。ネイティブプラグイン楽器にはデスクトップアプリと、対応して有効になっているプラグインが必要です。

## 手順

1. トラックが必要なら **トラックメニュー > 新しいトラックを追加 > MIDI track (beta)** を選びます。
2. **ウィンドウ > Piano roll (beta)**を開きます。グリッドの空いている場所をクリックしてノートを追加します。ノートを右クリックして削除するか、選択して**Delete**キーを押します。ベロシティレーンでバーをドラッグして、ノートの演奏の強さを変更します。
3. MIDIトラックヘッダーの**エフェクト**の下にある**Instrument**を選択します。ネイティブインストゥルメントの場合は、**Instrument settings**を開いてサウンドを調整し、プリセットを保存します。
4. 再生してノートとサステインを確認し、プロジェクトを保存して開き直します。

## 結果を確認する

選択した楽器の音が聞こえ、ピアノロールのノートは編集可能なままです。必要なプラグインがインストールされていれば、開き直したときに楽器設定とプリセットが戻ります。

## 異なるMIDIチャンネルでのエクスポート

**ファイル > その他の書き出し > Export MIDI with channel mapping**を選択して、MIDIファイル内の各トラックの出力チャンネルを割り当てます。プロジェクトの再生は、既存のチャンネル割り当てを維持します。

## 制限と復旧

ネイティブ楽器は通常のオーディオトラックではなく MIDI トラックで使います。保存したプリセットにプラグインのバイナリや外部ライブラリは含まれません。対応デスクトップパッケージでは同梱楽器が既定で有効です。それ以外の楽器には [Plugin Manager](/soundscaper/use-desktop-plugins/) が必要な場合があります。同じ音色に依存する前に、出力先のコンピューターで再生と書き出しを確認してください。
