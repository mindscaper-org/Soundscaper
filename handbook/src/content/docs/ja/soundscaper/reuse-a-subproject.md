---
title: "保存したプロジェクトをリンク音声として再利用する"
description: "保存済みプロジェクトを別のアレンジに挿入し、後からの編集を反映します。"
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"ja"} -->

保存済みプロジェクトを別のアレンジに挿入し、後からの編集を反映します。

## 始める前に

デスクトップでは、子を `.sscape` ファイルとして保存します。ブラウザでは、同じローカルプロジェクトライブラリに保存します。まずミックスを完了させます。バックグラウンドサブプロジェクトレンダラーを使用する前に、アクティブなネイティブプラグイン処理をオーディオにレンダリングしてコミットします。

## 手順

1. 親を開きます。デスクトップでは、**ファイル > Insert subproject** を選択し、子プロジェクトファイルを選択します。ブラウザでは、**ファイル > Subprojects** を選択し、**Project to insert or relink** の下に子を選択し、**Insert subproject** を選択します。
2. 公開されたミックスが新しいトラックに表示されます。リンクを管理するには、**ファイル > Subprojects** を開きます。
3. **Linked subprojects** のリンクを選び、**Open subproject** で子プロジェクトを編集します。保存したら親プロジェクトに戻り、更新された音声を聞きます。
4. この版を固定するには **Pin current audio** を、子プロジェクトへの追従を止めるには **Make independent audio** を選びます。

## 結果を確認する

子プロジェクトを更新しても、親側の配置はそのままです。更新後に再生し、先頭と末尾を確認します。子のミックスが短い場合、元の公開範囲内が無音で埋められます。

## 制限と復旧

公開された持続時間とチャネルレイアウトは固定のままです。別の範囲については、別の配置を挿入します。ポータブルな親ファイルには、インストールされたオーディオが含まれますが、編集可能な子プロジェクトは含まれません。子を別途転送します。デスクトップでは **Relink to project file**、ブラウザでは **Relink to selected project** を選択します。循環リンクは拒否されます。
