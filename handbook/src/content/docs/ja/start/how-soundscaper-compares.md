---
title: "Soundscaper の比較"
description: "録音、編集、ミキシング、納品、データ交換について、Soundscaper Web／Desktop と Audacity 4、Adobe Audition を比較します。"
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-5.6-luna"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"ja"} -->

Soundscaper は Audacity 4 をウェブ上に再実装し、制作機能を追加しています。Adobe Audition は、通常この 2 つと比較される商用ポストプロダクションツールです。このページでは Soundscaper Web／Desktop、Audacity 4、Audition を比較し、必要な作業をすでに実行できるエディションを確認できます。

## このページの読み方

各セルは色付きの記号から始まり、その評価を補足する説明が続きます。

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — 対応または該当
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — 範囲が限定的、プラットフォームに依存、または回避策が必要
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — 利用不可または該当しない

記号とあわせて注記を確認してください。オプションのプラグイン、モデル、コーデックをインストールするだけで、Desktop の対応機能が制限付きになるわけではありません。必要なインストール内容は注記に記載しています。Web と Desktop は別々の列なので、ブラウザーの制限が Desktop の評価に影響することはありません。

行は機能を記述しており、メニューコマンドではありません。正確なコマンド一覧については[コマンドとショートカット](/reference/generated/commands/)を、各プロダクトが有効にする内容については
[製品の機能](/reference/generated/product-capabilities/)を参照してください。

### これらの主張の出所

- **Soundscaper** の行は、このリポジトリの製品機能プロファイル、実行時アクションマニフェスト、書き出し形式レジストリ、ブラウザーおよびデスクトップのコーデック機能ゲートに基づいています。
  デスクトップネイティブのターゲットペイロードは、リポジトリの CI またはターゲットのパッケージングによって生成されます。パッケージは、正確に一致する結果をステージングして検証した後に機能を有効にします。ペイロードが必要な場合は表に記載しています。
- **Audacity 4** の行は、このリポジトリで固定された upstream インベントリ、バージョン `4.0.0` の commit `4c177d43` を基準とし、公式 [`4.0.1` リリース](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt)の commit `d82386ce` までのユーザー向け変更を含みます。upstream に登録されていても無効化されている機能や、メニューからコメントアウトされている機能はそのように記録しています。監査対象のインベントリとリリースノートにない機能は、恒久的に存在しないとはせず、そこには記載されていないとしています。サンプル描画、クリップゲインエンベロープ、旧プロジェクトの読み込みは、公式の[4.0 変更履歴](https://www.audacityteam.org/changelog/)と[クリップゲインマニュアル](https://www.audacityteam.org/manual/clips/clip-gain/)にも記載されています。
- **Audition**の行は、Adobeが現在のリリース用に公開したドキュメントに基づいています。実行中のビルドに対して検証されていません。

## プラットフォームと用語

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| ライセンス | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL、オープンソース | / — プロプライエタリでクローズド |
| コスト | + — 無料 | + — 無料 | + — 無料 | / — Creative Cloudサブスクリプション |
| ブラウザで動作 | + — Chromium、Firefox、およびWebKit | / — パッケージ版アプリ | / — デスクトップのみ | / — デスクトップのみ |
| デスクトップビルド | / — ブラウザー版を使用 | + — x64およびARM64のWindowsとLinux、ARM64のmacOS | + — Windows（インストーラー版またはポータブル版）、macOS、Linux | ~ — WindowsとmacOS、Linuxなし |
| アカウントなしで動作 | + — アカウントは存在しません | + — アカウントは存在しません | + — audio.comのためサインインのみ | / — サインイン済みサブスクリプションが必要 |
| クラウドプロジェクトストレージ | / — ローカルファースト設計により除外 | / — ローカルファースト設計により除外 | + — audio.comを通じて保存と共有 | ~ — Creative Cloudファイル、セッションは同期しない |
| システム要件 | + — 最新のブラウザが動作する場所ならどこでも動作 | + — 対応するデスクトップアーキテクチャの Windows、Linux、macOS | ~ — Audacity 3から大幅に引き上げ | ~ — プロフェッショナルワークステーションクラス |

## プロジェクトとセッションモデル

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| ネイティブプロジェクト形式 | + — `.sscape`、ロスレスのポータブルアーカイブ | + — `.sscape`、ロスレスのポータブルアーカイブ | + — `.aup4` | + — `.sesx` |
| Audacityプロジェクトの読み込み | + — AUP、AUP3、AUP4 の読み込み、AUP3 と AUP4 の書き出し | + — AUP、AUP3、AUP4 の読み込み、AUP3 と AUP4 の書き出し | + — AUP、AUP3、AUP4 の読み込み、AUP4 の書き出し（AUP3 の書き出しなし） | / |
| 非破壊クリップタイムライン | + | + | + | + — マルチトラックエディター |
| 専用シングルファイルエディター | + — クリップのプロパティにあるソース波形エディター | + — クリップのプロパティにあるソース波形エディター | ~ — 編集はタイムライン内でその場で適用されます | + — 波形エディター |
| 1トラックでのモノラルおよびステレオコンテンツ | + — トラックはどちらか一方を保持します | + — トラックはどちらか一方を保持します | / — トラックはモノラルまたはステレオです | / — チャンネル形式はトラックごとに固定されています |
| 入れ子トラックフォルダ | + — 任意の深さ、元に戻す機能あり、ルーティングあり | + — 任意の深さ、元に戻す機能あり、ルーティングあり | / | ~ — サブミックスバスのみ、フォルダトラックなし |
| プロジェクトビン | + — ファイルを整理し、クリップボードとしても機能します | + — ファイルを整理し、クリップボードとしても機能します | / | ~ — Filesパネルが開いているファイルをリスト表示します |
| オートセーブとクラッシュリカバリー | + — オートセーブ、ロック、リカバリーエンベロープ | + — オートセーブ、ロック、リカバリーエンベロープ | + | + |
| マーカーと名前付き領域 | + — 第一級対応、ナビゲーションとリップル動作あり | + — 第一級対応、ナビゲーションとリップル動作あり | ~ — ラベルトラック | + — マーカーと範囲 |
| テンポと拍子マップ | + — サンプル精度で解決される順序付きマップ | + — サンプル精度で解決される順序付きマップ | ~ — プロジェクトごとの1つのテンポと拍子 | ~ — セッションごとの1つのテンポ |

## 録音

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| マルチトラック録音 | + — 複数のソースを同時に | + — 複数のソースを同時に | ~ — 1つの入力デバイスずつ | + — マルチ入力およびマルチチャンネルインターフェース |
| マイクとデスクトップオーディオの同時録音 | ~ — ブラウザーと OS が画面音声を提供する環境では標準搭載 | + — マイクと Windows デスクトップのループバック。他のシステムではループバック入力を使用 | / | ~ — OSのループバックデバイスが必要 |
| タイムド録音 | + | + | + | / |
| サウンドアクティベーション録音 | + — 設定可能なしきい値付き | + — 設定可能なしきい値付き | + — 設定可能なしきい値付き | / |
| テイク前のカウントイン | + — テンポマップ対応、複合拍子に対応 | + — テンポマップ対応、複合拍子に対応 | ~ — リードイン録音 | ~ — パンチアンドロールの一部としてのプリロール |
| パンチ録音 | + — 1つのトランザクション、デフォルトおよびルーティングされたキャプチャ | + — 1つのトランザクション、デフォルトおよびルーティングされたキャプチャ | / | + — パンチアンドロール |
| テイクへのループ録音 | + — パスごとに1レーン、同じグループに追加 | + — パスごとに1レーン、同じグループに追加 | / | ~ — 1つのクリップへのテイク、リストから選択 |
| テイクコンピング | + — オーディション、昇格、コンプ領域の編集、1つの元に戻せる編集としてフラット化 | + — オーディション、昇格、コンプ領域の編集、1つの元に戻せる編集としてフラット化 | / | / — コンプエディターなし |
| 入力モニタリングとメーターリング | + | + | + | + |

## タイムライン編集

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| リップル編集のバリアント | + — クリップごと、トラックごと、および全トラックで、カットと削除時に適用 | + — クリップごと、トラックごと、および全トラックで、カットと削除時に適用 | + — カットと削除時に適用される同じ3つのバリアント | ~ — 選択範囲またはギャップでのリップル削除 |
| 分割、結合、および無音部分での分割 | + | + | + | ~ — 分割とトリミングのみ、クリップの結合なし |
| クリップグループ | + | + | + | + |
| クリップゲイン | + | + | + | + |
| クリップごとのピッチと速度 | + — 調整、レンダリング、またはリセット | + — 調整、レンダリング、またはリセット | + — 調整、レンダリング、またはリセット | ~ — ストレッチは編集可能、ピッチはエフェクト |
| テンポ変更の追従 | + — マップが移動するとクリップがストレッチされる | + — マップが移動するとクリップがストレッチされる | + | / |
| ビート認識クオンタイズとグルーヴ | + — 調整可能なグルーヴ強度を持つワープマップ | + — 調整可能なグルーヴ強度を持つワープマップ | / | / |
| ゼロクロスへのスナップ | + | + | + | + |
| サンプルレベルの描画 | + | + | + — 個々のサンプルまで拡大すると利用可能 | + — ウェーブフォームエディター内 |
| キーボードのみでの編集 | + — すべての編集プリミティブにナビゲーションアクションがある | + — すべての編集プリミティブにナビゲーションアクションがある | + — 編集操作、タイムライン、トラックの縦ルーラーをキーボードで操作可能 | ~ — 広範なショートカット、一部のパネルにはマウスが必要 |

## スペクトル処理と修復

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| スペクトログラム表示 | + — トラックごとの設定付き | + — トラックごとの設定付き | + — トラックごとの設定付き | + — 周波数とピッチの表示 |
| 周波数範囲の選択 | + | + | + | + — マルチとラッソ |
| スペクトルブラシ | + | + | + | + — ペイントブラシとスポットヒーリング |
| スペクトル領域の削除または増幅 | + — 両方が直接アクションとして | + — 両方が直接アクションとして | + — 両方が直接アクションとして | ~ — 選択範囲にエフェクトを適用 |
| 短い損傷の修復 | + — Repair | + — Repair | + — Repair | + — Auto Heal と Spot Healing Brush |
| 広帯域ノイズリダクション | + — 取得したプロファイル付き | + — 取得したプロファイル付き | + — 取得したプロファイル付き | + — Noise Reduction、Adaptive Noise Reduction、DeNoise |
| 残響除去 | / — Desktop のみで支援機能を利用可能 | + — オプションのモデルとエンジンをインストールすると Reduce Reverb を利用可能 | / | + — DeReverb |
| クリック、ハム、およびシビランスツール | ~ — Click Removal と De-esser。専用のハム除去機能はなし | ~ — Click Removal と De-esser。専用のハム除去機能はなし | ~ — Click Removal のみ | + — DeClicker、DeHummer、DeEsser、Click/Pop Eliminator |
| 診断パネル | ~ — Find Clipping をアナライザーとして | ~ — Find Clipping をアナライザーとして | ~ — Find Clipping をアナライザーとして | + — 問題ごとの修復付き診断 |

## エフェクトとプラグイン

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 内蔵エフェクトスイート | + — Audacity 由来のエフェクト、同梱の Nyquist プラグイン、Bitcrusher や De-esser などの独自エフェクト | + — Audacity 由来のエフェクト、同梱の Nyquist プラグイン、Bitcrusher や De-esser などの独自エフェクト | + — 固定されたビルドに 30 種類の内蔵エフェクト | + — マルチバンドダイナミクスを含む約50個 |
| トラックごとのリアルタイムエフェックラック | + — アップストリームより広いリアルタイムセット | + — アップストリームより広いリアルタイムセット | + | + — クリップ、トラック、マスターごとに16スロット |
| パラメトリックEQ | + — 自動化可能なバンドを備えた新しいパラメトリックEQ | + — 自動化可能なバンドを備えた新しいパラメトリックEQ | ~ — Filter CurveとGraphic EQ | + — パラメトリック、グラフィック、FFTフィルター |
| エフェクトプリセット | + — 適用、保存、インポート、エクスポート | + — 適用、保存、インポート、エクスポート | + — 適用、保存、インポート、エクスポート | + |
| マクロとバッチチェーン | + — テンプレート付きの保存済みマクロライブラリ | + — テンプレート付きの保存済みマクロライブラリ | / — ピン留めビルドではMacrosメニューがコメントアウトされている | + — FavoritesとBatch Process |
| サードパーティプラグイン形式 | / — ネイティブプラグインには Desktop が必要 | + — VST3、CLAP、AU、LV2、Linux LADSPA、Vamp。プラットフォーム別で、同意と隔離が必要 | + — VST3、AU、LV2、Nyquist、プラグインマネージャー付き | ~ — VST3、macOSではAU、CLAPやLV2なし |
| Nyquistスクリプティング | + — バンドルされたプラグインとNyquistプロンプト | + — バンドルされたプラグインとNyquistプロンプト | + — バンドルされたプラグインとNyquistプロンプト | / |
| サンドボックス化されたエフェクトパッケージ | ~ — レビュー済みのWebAssemblyパッケージ、1つが同梱され、外部ものはフェンスされている | ~ — レビュー済みのWebAssemblyパッケージ、1つが同梱され、外部ものはフェンスされている | / | / |
| 仮想楽器 | / | / | / | / |

## ミキシング、ルーティング、自動化

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| チャンネルストリップ付きミキサー | + | + | ~ — トラックコントロールとマスタートラック | + |
| バスとサブミックス | + — 入れ子構造、サイクル検証付き | + — 入れ子構造、サイクル検証付き | / | + — バストラック |
| センド | + — プリフェーダーとポストフェーダー、複数割り当て | + — プリフェーダーとポストフェーダー、複数割り当て | / | + — プリフェーダーとポストフェーダー |
| VCAグループ | + | + | / | / |
| サイドチェイン入力 | + | + | / | + — センド経由 |
| キューとコントロールルームミックス | + | + | / | / |
| プラグイン遅延補償 | + — 再生、モニタリング、バス、サイドチェイン、レンダリング、フリーズ | + — 再生、モニタリング、バス、サイドチェイン、レンダリング、フリーズ | ~ — ピン留めソースでは公開されていない | + |
| 自動化レーン | + — ゲイン、パン、ミュート、センド、バス、プラグインパラメータ | + — ゲイン、パン、ミュート、センド、バス、プラグインパラメータ | ~ — クリップゲインエンベロープ。トラック／エフェクトのオートメーションレーンはなし | + — ボリューム、パン、エフェクトパラメータ |
| 自動化モード | + — read、trim、touch、latch、write | + — read、trim、touch、latch、write | / | ~ — read、write、latch、touch、trimなし |
| カーブ形状 | + — line、hold、curve | + — line、hold、curve | ~ — クリップゲインエンベロープのみ | + — linearとspline |
| トラックフリーズ | + — 状態を失わずにフリーズ、アンフリーズ、コミット | + — 状態を失わずにフリーズ、アンフリーズ、コミット | / | ~ — 新しいトラックにバウンス |

## メータリングと分析

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| ラウドネスメーター | + — EBU R 128方式、履歴付き | + — EBU R 128方式、履歴付き | / — ラウドネス正規化エフェクトはあるがメーターはない | + — ITU-R BS.1770準拠のラウドネスレーダー |
| 位相および相関メーター | + | + | / | + — 位相メーターおよび解析 |
| サラウンドメーターリング | + | + | / | ~ — 最大5.1 |
| スペクトルプロット | + — Plot Spectrum | + — Plot Spectrum | ~ — 登録されているが、固定ビルドではAnalyzeメニューからコメントアウトされている | + — 周波数解析 |
| ウェーブフォーム内のクリッピングとRMS | + — プロジェクト全体の切り替えとトラック別 RMS 上書き | + — プロジェクト全体の切り替えとトラック別 RMS 上書き | + — 両方あり、プロジェクトごとに切り替え可能 | ~ — クリップインジケーター、Amplitude Statistics内のRMS |
| 音声知覚性コントラスト | + — Contrastアナライザー | + — Contrastアナライザー | ~ — 登録されているが、固定ビルドではAnalyzeメニューからコメントアウトされている | / |

Soundscaper では、トラックの **トラック表示** メニューを開き、**半波形** または **波形に RMS を表示** を切り替えます。既定の表示、3 バンドクロスオーバー周波数、スペクトログラムの設定は **編集 → 環境設定 → トラック表示** にあります。

## チャンネルとイマーシブオーディオ

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| ファイルごとのチャンネル数 | + — PCM形式で最大32 | + — PCM形式で最大32 | ~ — モノおよびステレオトラック | + — ウェーブフォームエディターで最大32 |
| サラウンドミキシング | + — 最大7.1.4のベッド | + — 最大7.1.4のベッド | / | ~ — 最大5.1 |
| オブジェクトベースオーディオ | + — ベッドと並行してオブジェクト | + — ベッドと並行してオブジェクト | / | / |
| ADM作成とパススルー | + — 適合性チェック付きのBW64/ADM | + — 適合性チェック付きのBW64/ADM | / | / |
| バイノーラルレンダリング | + — 名前付きバイノーラルモデル | + — 名前付きバイノーラルモデル | / | ~ — アンビソニクス用バイノーライザー |
| アンビソニクス | / | / | / | + — 1次、VRパンナー付き |

## ファイル形式の対応状況 {#file-format-support}

`+` は読み込みと書き出しに対応、`~` は読み込みのみまたは書き出しのみを意味します。方向、コーデックの制限、追加で必要なソフトウェアを確認するにはカーソルを合わせます。
`/` は、レビューしたワークフローでは利用できないことを示します。`?` は、正確なコーデックまたはコンテナが未確認であることを示します。

| 形式 | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — 読み込み | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — 読み込み | ~ — macOS で読み込み | + — :: 読み込みと書き込みは、プラットフォームとファイルのメタデータに依存します。 | / | ~ — macOS で読み込み | / | / | ~ — macOS で読み込み | / | ? — SD2 | / |
| BWF | + | + | ~ — 読み込み :: BWF 音声を読み込みます。通常の WAV 書き出しでは放送メタデータを書き込みません。 | + | + — :: 公式バイナリは BWF を読み込み、WAV 書き出しに放送メタデータを書き込めます。 | + | + | + | + — :: WAV のバウンスには Broadcast Wave の時間参照が含まれます。 | / | + — :: 大容量ファイルを含む Broadcast Wave の読み込みと書き出しに対応しています。 | / | + | + |
| RF64 | + | + | + — :: 「その他の非圧縮ファイル」から利用できます。 | + | ~ — 読み込み :: 確認済みの音声書き出し一覧では WAV と W64 に対応しています。Ardour は RF64 にも録音できます。 | + | / | + | + | / | + — :: RF64 を含む 4 GB 超の音声ファイルを読み込み、書き出します。 | / | / — :: CAF / ADM が代替形式です。通常の PCM バウンスでは汎用 RF64 出力は文書化されていません。 | + |
| BW64 | + | + | ~ — FFmpeg :: インポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | / | / | + | / | ~ — 読み込み :: 汎用 BW64 入力に対応しています。ADM BWF は別の行に記載されています。 | ~ — 読み込み :: 大容量ファイルの出力には RF64 を使用します。 | / | / | / | / — :: ADM BWF は別途記載されています。 | / — :: ADM BWF は別途記載されています。 |
| ADM BWF | + | + | / | / | / | / — 外部プラグイン | / | + — :: Dolby Atmos ADM マスターの読み込みと書き出しに対応しています。 | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — 読み込み | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio は WavPack を読み込み、同梱の Edison エディターから書き出せます。 | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — 読み込み :: 確認済みの形式一覧では MP2 の読み込みに対応しています。 | + | / | ~ — 読み込み | / | / | / | / | ~ — 読み込み |
| MP3 | + | + | + | + | + — :: 公式バイナリにはエンコード機能があります。ソース版や配布版では libsndfile または FFmpeg の設定によって異なります。 | + | + | + | ~ — 読み込み | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: 公式バイナリでは Ogg Opus の書き出しが有効です。他のビルドでは適切なバージョンの libsndfile が必要です。 | + | + | / | ~ — 読み込み | / | / | ~ — 書き出し :: Bitwig は Opus 出力を文書化しています。読み込み一覧に Opus はありません。 | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — 読み込み | + | ~ — 読み込み | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: インポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | ? — MPC :: Adobe は MPC を掲載しています。旧形式ガイドでは、この拡張子を Akai MPC サンプラーの音声を読み込む libsndfile に関連付けています。 | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: オプションの FFmpeg ライブラリーが必要です。 | ~ — 読み込み :: スタンドアロン書き出しには Adobe Media Encoder への別途引き渡しが必要です。 | ~ — FFmpeg :: インポートのみ。 | + — :: OS / FFmpeg エンコーダー。利用できるエンコーダーとコンテナは、プラットフォームと設定された動画 / FFmpeg バックエンドによって異なります。 | + | + — Mac :: macOS での M4A 書き出しが文書化されています。MOV ファイル内の AAC は別の動画バウンス機能です。 | ~ — 読み込み | + | ~ — macOS で読み込み :: 書き出した動画の AAC 音声は別のワークフローです。 | ~ — 読み込み | + | ~ — 読み込み :: Cubase は M4A を読み込みます。同梱の SpectraLayers Go 拡張機能から AAC を書き出せます。 |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — 読み込み | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — 読み込み | ? — ADTS | ~ — 読み込み | ~ — 読み込み | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — 読み込み :: ブラウザーの AAC デコーダーに依存します。 | + | ~ — FFmpeg :: インポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | ~ — 読み込み | ~ — FFmpeg :: インポートのみ。 | ~ — FFmpeg :: インポートのみ。 | ~ — 書き出し | ? — HE-AAC | ~ — 読み込み · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — 読み込み |
| AC-3 | + | + | + — FFmpeg | ~ — 読み込み | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MP4 / Matroska。 | / | / | ~ — 読み込み | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — 読み込み | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MP4 / Matroska。 | / | / | ~ — 読み込み · 5.1 | / | / | / | ~ — 書き出し · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — 書き出し :: 再生確認用の空間オーディオミックスを書き出します。 | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MP4 / Matroska。 | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: インポートのみ。 互換性のある外部 FFmpeg インストールが必要です。 | ~ — FFmpeg :: インポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | / | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MP4。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MP4 / Matroska。 | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: Matroska。 | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MP4。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MP4 / Matroska。 | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Windows で読み込み | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — 読み込み | / | / | / | / | / | ~ — 読み込み | / | ~ — Windows で読み込み |
| WMA Lossless / Voice / Professional | ~ — 読み込み :: 保護されていないファイルのみ。 | ~ — 読み込み :: 保護されていないファイルのみ。 | ~ — FFmpeg :: インポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | ? — Windows DLMS | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 | / | / | / | / | / | ? — WMA | / | ~ — Windows で読み込み · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: 利用できるモードは FFmpeg ビルドによって異なります。 | / | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: MOV。 | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — 読み込み :: オプトインのデスクトップ開発用デコーダーは、raw `.wb+` モノラルコア音声に対応しています。 | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: 「その他の非圧縮ファイル」から利用できます。 | ~ — 読み込み · libsndfile | ~ — 読み込み · libsndfile | ~ — 読み込み · μ-law WAV | ? — G.711 | / | ~ — 読み込み | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — 書き出し :: 書き出す場合は、「その他の非圧縮ファイル」で RAW と VOX ADPCM を選択します。 | ~ — 読み込み | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: WAV。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: Matroska。 | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: エクスポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | / | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: WAV。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: Matroska。 | / | / | / | / | / | / | / | / |
| G.729 | ~ — 読み込み | ~ — 読み込み | ~ — FFmpeg :: インポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | / | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: WAV。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: インポートのみ。 対応コンテナ形式: Matroska。 | / | / | / | / | / | / | / | / |
| ATRAC | ~ — 読み込み :: AEA の ATRAC1、および WAV と OMA の ATRAC3 または ATRAC3plus。 | ~ — 読み込み :: AEA の ATRAC1、および WAV と OMA の ATRAC3 または ATRAC3plus。 | ~ — FFmpeg :: インポートのみ。 オプションの FFmpeg ライブラリーが必要です。 | / | ~ — FFmpeg :: インポートのみ。 ファイルマネージャーからファイルをドラッグして、プロジェクトにコピーします。この方法では FFmpeg を使用します。 | ~ — FFmpeg :: AVI内のATRAC3をインポートします。 | / | / | / | / | / | / | / | / |
| Matroska オーディオ | ~ — 読み込み :: 単独の `.mka` は利用可能なブラウザーデコーダーに依存します。 | ~ — FFmpeg :: インポートのみ。 単独の `.mka` には互換性のある外部 FFmpeg が必要です。 | + — FFmpeg | / | / | ~ — FFmpeg :: 単独の`.mka`ファイルをインポートします。 | / | / | ~ — 読み込み | / | / | / | / | / |
| REX / REX2 | ~ — 読み込み :: モノラルおよびステレオのループ（`.rex`, `.rcy`, `.rx2`, `.rex2`）を読み込むと、元のテンポが保持されます。**ソースモニター**にはクリップの波形上に読み取り専用のスライスガイドが表示されます。 | ~ — 読み込み :: モノラルおよびステレオのループ（`.rex`, `.rcy`, `.rx2`, `.rex2`）を読み込むと、元のテンポが保持されます。**ソースモニター**にはクリップの波形上に読み取り専用のスライスガイドが表示されます。 | / | / | / | ~ — 読み込み | / | ~ — 読み込み | / | ~ — 読み込み | ~ — 読み込み | / | ? — REX :: 旧バージョンの Logic では ReCycle の読み込みが案内されていました。Logic Pro 13 での対応は未確認です。 | ~ — 読み込み :: REX Shared Library が必要です。 |

**Soundscaper Web (M4A).** AAC-LC のエンコードにはブラウザーの WebCodecs 対応が必要です。

コーデックとコンテナの制限については、[書き出し形式のリファレンス](/reference/generated/formats/)を参照してください。

形式の情報源には、[Audacity の FFmpeg ガイド](https://www.audacityteam.org/manual/installing-ffmpeg/)、[Audition の読み込みリファレンス](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html)、[REAPER の読み書き対応形式](https://www.reaper.fm/about.php)、[Bitwig の機能一覧](https://www.bitwig.com/feature-list/)があります。
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## エクスポートと配信

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| カスタムエンコーダー設定 | ~ — 形式ごとの設定あり。FFmpeg 引数のカスタマイズは不可 | ~ — 形式ごとの設定あり。FFmpeg 引数のカスタマイズは不可 | + — カスタムFFmpegターゲット | + — 形式別オプション |
| エクスポートキュー | + — 一時停止、キャンセル、再試行、並べ替え | + — 一時停止、キャンセル、再試行、並べ替え | / — Export Multiple は順次実行する単一の操作で、ジョブキューではありません | ~ — キュー制御なしのバッチ処理 |
| 1パスでのステムと代替音源 | + — ミックスとまとめてキューイング | + — ミックスとまとめてキューイング | ~ — Export Multiple は各トラックを個別に書き出しますが、ミックスと別レンダーをまとめてキューに追加しません | ~ — ステムごとに1回のミックスダウン |
| リージョンごとの配信 | + — リージョンごとのメタデータ、ギャップ、フェード付きのマスタリングシーケンス | + — リージョンごとのメタデータ、ギャップ、フェード付きのマスタリングシーケンス | + — Export Multiple はラベル付き領域ごとに個別ファイルへ書き出します | + — マーカーを個別ファイルにエクスポート |
| エクスポート時のラウドネス正規化 | + — 配信計画の一部 | + — 配信計画の一部 | ~ — まずエフェクトを実行 | + — Match Loudness |
| ディザとチャンネルマッピング | + — 明示的なコントロール | + — 明示的なコントロール | ~ — 設定内のディザ | + — 明示的なコントロール |
| 配信レポート | + — ジョブごとに項目化 | + — ジョブごとに項目化 | / | / |
| 再起動後もレンダリングキューが維持される | / — レンダーを永続的に復旧するには Desktop が必要 | + — クラッシュジャーナルを使い、バイト 0 から再開 | / | / |

Soundscaper Desktop は、対応する書き出し形式で設定済みの FFmpeg を使用できます。現在のエディターでは任意の FFmpeg 引数やすべての FFmpeg エンコーダーは利用できません。登録済みの出力先は[書き出し形式](/reference/generated/formats/)を参照してください。Audacity の[書き出し手順](https://www.audacityteam.org/manual/getting-started/export-your-audio/)では、オプションの FFmpeg をインストールして形式を追加できます。Audition は固定のファイル書き込み形式と [Adobe Media Encoder への転送](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html)に対応します。

## 他のツールとの相互運用

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Audacity プロジェクト | + — AUP、AUP3、AUP4 を読み込み、互換性レポート付きで AUP3 と AUP4 を書き出し | + — AUP、AUP3、AUP4 を読み込み、互換性レポート付きで AUP3 と AUP4 を書き出し | + — AUP、AUP3、AUP4 の読み込み、AUP4 の書き出し（AUP3 の書き出しなし） | / |
| Audition セッション | / — SESX の読み込みには Desktop が必要 | ~ — `.sesx` 音声を読み込み、省略項目をレポート。書き出しなし | / — 固定されたビルドでは SESX を読み込めません | + — 標準対応 |
| EDL | ~ — CMX3600 クラスのエクスポートのみ、インポートなし | ~ — CMX3600 クラスのエクスポートのみ、インポートなし | / | / |
| OpenTimelineIO | ~ — エクスポートのみ | ~ — エクスポートのみ | / | / |
| FCPXML | ~ — エクスポートのみ | ~ — エクスポートのみ | / | + — インポートとエクスポート |
| DAWproject | + — インポートとエクスポート、交換レポート付き | + — インポートとエクスポート、交換レポート付き | / | / |
| OMF | / | / | / | ~ — インポートとエクスポート |
| 動画編集ソフトとの往復 | ~ — メディアのコピーなしで同じプロジェクトを Framescaper に引き渡す | ~ — メディアのコピーなしで同じプロジェクトを Framescaper に引き渡す | / | + — Premiere Pro との Dynamic Link |
| ラベルとマーカーの交換 | + — インポートとエクスポート | + — インポートとエクスポート | + — インポートとエクスポート | + — マーカーリスト |

Audition の `.sesx` を読み込む場合、どの音声設定が引き継がれ、レポートで何が省略扱いになるかは[プロジェクトファイル](/projects-and-data/project-files/)を参照してください。

## 動画

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 参照用動画のインポート | + — タイムライン上で、リンクされたオーディオ付き | + — タイムライン上で、リンクされたオーディオ付き | / | ~ — 1 つの動画トラック、プレビューのみ |
| 動画タイムライン編集 | ~ — 基本的な編集、完全な機能は Framescaper にある | ~ — 基本的な編集、完全な機能は Framescaper にある | / | / |
| 動画エクスポート | ~ — ブラウザーの WebCodecs が必要なコーデックに対応する環境で MP4 と WebM | + — 検証済みのデスクトップコーデックプロバイダーによる MP4 と WebM | / | / — オーディオのみ |
| コンポジット、グレーディング、エフェクト | ~ — Framescaper 内で、同じプロジェクト上で | ~ — Framescaper 内で、同じプロジェクト上で | / | / |

## マシン支援

オプションのモデルウェイトと対応するネイティブエンジンをインストールすると Desktop の支援機能を利用できます。これらのワークフローは Web では利用できません。Model Manager は両方をインストールします。利用可能なワークフローとモデルは[ローカル支援](/reference/generated/local-assistance/)を参照してください。

| 機能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 音声強化 | / — Desktop のみで支援機能を利用可能 | + — オプションのモデルとエンジンをインストールして利用 | / | + — Enhance Speech |
| 文字起こしと話者分離 | / — Desktop のみで支援機能を利用可能 | + — オプションのモデルとエンジンをインストールして利用 | / | / — 文字起こしは Premiere Pro にある |
| ソース分離によるステム化 | / — Desktop のみで支援機能を利用可能 | + — オプションのモデルとエンジンをインストールして利用 | / | / |
| 自動ダッキング | + — Auto Duck エフェクト | + — Auto Duck エフェクト | + — Auto Duck エフェクト | + — Essential Sound ダッキング |
| ビートとショットの検出 | / — ビート検出には Desktop が必要。ショット検出は Framescaper にあります | ~ — オプションのモデルによるビート検出。ショット検出は Framescaper にあります | / | ~ — Remix が音楽を自動的にリタイムする |
| 完全にローカルマシンで動作 | + — ブラウザーでローカル処理。モデル推論なし | + — モデルのインストール後にローカル処理とオフライン推論 | + — 推論なし | ~ — 一部の機能は Adobe のクラウドで処理される |
| モデルは任意で削除可能 | / — Web ではモデルをインストールしません | + — 個別にダウンロード、ダイジェスト固定、削除可能 | + — インストール不要 | / — アプリケーションにバンドルされている |

## 違いがもたらすもの

Audacity 4 はシングルパスのエディターです。固定されたビルドにはバス、センド、トラックやエフェクトのオートメーションレーン、マクロはありません。クリップゲインエンベロープを使うと、クリップ内の音量を自動化できます。Soundscaper はこの編集モデルを保ちつつ、トラック／エフェクトのオートメーション、ミキシング、納品と、Audacity が扱わない録音、ビデオ、データ交換機能を追加します。

Audition は修復機能の幅、Premiere Pro との連携、アンビソニックス音声で引き続き優れています。Soundscaper は没入型の納品、プロジェクト管理、他の 2 つが対応しないハードウェア上でブラウザーから実行できる点が強みです。

すでに Audacity をお使いの場合は、プロジェクトの移行方法について[プロジェクトファイルと Audacity とのデータ交換](/projects-and-data/project-files/)を参照してください。
