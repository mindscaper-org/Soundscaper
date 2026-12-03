---
title: "Comparación de Soundscaper"
description: "Compara Soundscaper Web e Desktop con Audacity 4 e Adobe Audition en gravación, edición, mestura, entrega e intercambio."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"qwen3.8:latest","modelDigest":"22130167c4c20e20c7b71454612966ca8e8171e9b3cc8ab6ce8aa6cbfec79643"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"gl"} -->

Soundscaper volve implementar Audacity 4 na web e engade unha capa de produción. Adobe Audition é a ferramenta comercial de posprodución coa que se adoitan comparar ambos. Esta páxina compara Soundscaper Web e Desktop, Audacity 4 e Audition para que poidas ver que edición xa fai o que necesitas.

## Como ler esta páxina

Cada cela comeza cun símbolo de cor, seguido da explicación correspondente:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — admitido ou aplicable
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — alcance limitado, depende da plataforma ou require unha solución alternativa
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — non dispoñible ou non aplicable

Le as notas xunto cos símbolos. Instalar un complemento, modelo ou códec opcional non limita por si só unha capacidade admitida no escritorio; a nota indica o que cómpre instalar. Web e Desktop teñen columnas separadas, así que unha limitación do navegador non reduce a valoración de Desktop.

As filas describen capacidades, non comandos de menú. Para o inventario exacto
de comandos, consulta [Comandos e atallos](/reference/generated/commands/), e para o que cada
produto permite, consulta
[Capacidades do produto](/reference/generated/product-capabilities/).

### De onde proceden estas afirmacións

- As filas de **Soundscaper** proceden deste repositorio: os perfís de capacidades do produto, o manifesto de accións en tempo de execución, o rexistro de formatos de exportación e as comprobacións dos códecs de navegador e escritorio.
  CI do repositorio ou o empaquetado do destino xeran as cargas nativas de escritorio. Un paquete activa unha capacidade só despois de preparar e verificar o resultado exacto correspondente; as filas indican cando aínda se precisa esa carga.
- As filas de **Audacity 4** parten do inventario upstream fixado neste repositorio, a versión `4.0.0` no commit `4c177d43`, e inclúen os cambios visibles ata a [versión oficial `4.0.1`](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt) no commit `d82386ce`. Indícanse as capacidades que upstream rexistra pero mantén desactivadas ou exclúe do menú con comentarios. Se non aparecen no inventario auditado nin nas notas da versión, dicimos que non están presentes neles, non que estean ausentes permanentemente. O debuxo de mostras, as envolventes de ganancia do clip e a importación de proxectos antigos tamén se documentan no [rexistro oficial de cambios de 4.0](https://www.audacityteam.org/changelog/) e no [manual da ganancia do clip](https://www.audacityteam.org/manual/clips/clip-gain/).
- As filas de **Audition** proceden da documentación publicada por Adobe para a
  versión actual. Non se verifican contra unha compilación en execución.

## Plataforma e termos

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Licenza | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, código aberto | / — propietario e pechado |
| Custo | + — gratuíto | + — gratuíto | + — gratuíto | / — subscrición de Creative Cloud |
| Funciona nun navegador | + — Chromium, Firefox e WebKit | / — aplicación empaquetada | / — só escritorio | / — só escritorio |
| Compilacións de escritorio | / — usa a edición para navegador | + — Windows e Linux en x64 e ARM64, macOS en ARM64 | + — Windows (instalador ou portátil), macOS e Linux | ~ — Windows e macOS, sen Linux |
| Funciona sen conta | + — non existe conta | + — non existe conta | + — só inicio de sesión para audio.com | / — requírese subscrición con inicio de sesión |
| Almacenamento de proxectos na nube | / — excluído polo deseño local primeiro | / — excluído polo deseño local primeiro | + — gardar e compartir a través de audio.com | ~ — ficheiros de Creative Cloud, as sesións non se sincronizan |
| Requisitos do sistema | + — funciona onde funcione un navegador actual | + — Windows, Linux ou macOS nas arquitecturas de escritorio admitidas | ~ — aumentou substancialmente respecto a Audacity 3 | ~ — clase de estación de traballo profesional |

## Modelo de proxecto e sesión

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Formato de proxecto nativo | + — `.sscape`, un arquivo portátil sen perda | + — `.sscape`, un arquivo portátil sen perda | + — `.aup4` | + — `.sesx` |
| Abre proxectos de Audacity | + — importa AUP, AUP3 e AUP4; exporta AUP3 e AUP4 | + — importa AUP, AUP3 e AUP4; exporta AUP3 e AUP4 | + — importa AUP, AUP3 e AUP4; exporta AUP4, non AUP3 | / |
| Liña de tempo de clips non destructiva | + | + | + | + — editor multirrastre |
| Editor de ficheiro único dedicado | + — editor da forma de onda fonte en Propiedades do clip | + — editor da forma de onda fonte en Propiedades do clip | ~ — as edicións aplícanse no sitio na liña de tempo | + — editor de forma de onda |
| Contido mono e estéreo nunha pista | + — unha pista contén calquera | + — unha pista contén calquera | / — unha pista é mono ou estéreo | / — o formato de canal está fixado por pista |
| Cartas de pistas anidadas | + — calquera profundidade, desfacible, con enrutamento | + — calquera profundidade, desfacible, con enrutamento | / | ~ — só buses de submix, sen pistas de carta |
| Caixa de proxecto | + — organiza ficheiros e serve como portapapeis | + — organiza ficheiros e serve como portapapeis | / | ~ — o panel Ficheiros lista os ficheiros abertos |
| Autogardado e recuperación de erros | + — autogardado, bloqueos e envoltorios de recuperación | + — autogardado, bloqueos e envoltorios de recuperación | + | + |
| Marcadores e rexións nomeadas | + — de primeira clase, con navegación e comportamento de fluxo | + — de primeira clase, con navegación e comportamento de fluxo | ~ — pistas de etiquetas | + — marcadores e rangos |
| Mapas de tempo e clave | + — mapas ordenados resoltos con precisión de mostra | + — mapas ordenados resoltos con precisión de mostra | ~ — un tempo e clave de proxecto | ~ — un tempo de sesión |

## Gravación

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Gravación multirrastre | + — varias fontes á vez | + — varias fontes á vez | ~ — un dispositivo de entrada á vez | + — interfaces de múltiples entradas e multicanal |
| Micrófono e audio de escritorio xuntos | ~ — integrado cando o navegador e o sistema operativo ofrecen audio da pantalla | + — micrófono e retorno de audio do escritorio en Windows; os demais sistemas usan unha entrada de retorno | / | ~ — require un dispositivo de retroalimentación do sistema operativo |
| Gravación temporizada | + | + | + | / |
| Gravación activada por son | + — cun limiar axustable | + — cun limiar axustable | + — cun limiar axustable | / |
| Conteo antes da toma | + — consciente do mapa de tempo, manexa compás composto | + — consciente do mapa de tempo, manexa compás composto | ~ — gravación de introdución | ~ — pre-roll como parte de punch and roll |
| Gravación punch | + — unha transacción, captura predeterminada e enrutada | + — unha transacción, captura predeterminada e enrutada | / | + — punch and roll |
| Gravación en bucle en tomas | + — un carril por pasada, engadido ao mesmo grupo | + — un carril por pasada, engadido ao mesmo grupo | / | ~ — tomas nun clip, escollidas dunha lista |
| Comping de tomas | + — audición, promoción, edición de rexións de comp, achatar como unha edición desfacible | + — audición, promoción, edición de rexións de comp, achatar como unha edición desfacible | / | / — sen editor de comp |
| Monitorización e medición de entrada | + | + | + | + |

## Edición da liña de tempo

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Variantes de edición en cascada | + — por clip, por pista e todas as pistas, ao cortar e eliminar | + — por clip, por pista e todas as pistas, ao cortar e eliminar | + — as mesmas tres, ao cortar e eliminar | ~ — eliminación en cascada nunha selección ou espazo |
| Dividir, unir e dividir en silencios | + | + | + | ~ — dividir e recortar, sen unir clips |
| Grupos de clips | + | + | + | + |
| Ganancia de clip | + | + | + | + |
| Ton e velocidade por clip | + — axustar, renderizar ou reiniciar | + — axustar, renderizar ou reiniciar | + — axustar, renderizar ou reiniciar | ~ — o estiramento permanece editable, o ton é un efecto |
| Seguir cambios de tempo | + — os clips estíranse cando o mapa se move | + — os clips estíranse cando o mapa se move | + | / |
| Cuantización e groove conscientes do compás | + — mapas de deformación con forza de groove axustable | + — mapas de deformación con forza de groove axustable | / | / |
| Axustar a cruces por cero | + | + | + | + |
| Dibuño a nivel de mostra | + | + | + — dispoñible ao ampliar ata as mostras individuais | + — no editor de forma de onda |
| Edición só con teclado | + — cada primitiva de edición ten unha acción de navegación | + — cada primitiva de edición ten unha acción de navegación | + — as accións de edición, a liña de tempo e as regras verticais das pistas pódense percorrer co teclado | ~ — atallos extensos, algúns paneis necesitan o rato |

## Traballo espectral e restauración

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Vista de espectrograma | + — con axustes por pista | + — con axustes por pista | + — con axustes por pista | + — mostraxes de frecuencia e ton |
| Selección con límites de frecuencia | + | + | + | + — lazo e lazo de selección |
| Pincel espectral | + | + | + | + — pincel e curación de puntos |
| Eliminar ou amplificar unha rexión espectral | + — ambas como accións directas | + — ambas como accións directas | + — ambas como accións directas | ~ — aplicar un efecto á selección |
| Reparar dano curto | + — Reparar | + — Reparar | + — Reparar | + — Curación automática e Pincel de curación de puntos |
| Redución de ruído de banda ancha | + — cun perfil capturado | + — cun perfil capturado | + — cun perfil capturado | + — Redución de ruído, Redución adaptativa de ruído, DeNoise |
| Desreverberación | / — asistencia só en Desktop | + — Reduce Reverb coa instalación do modelo e do motor opcionais | / | + — DeReverb |
| Ferramentas de clics, zumbidos e sibilancia | ~ — eliminación de clics e De-esser; sen eliminador de zumbido dedicado | ~ — eliminación de clics e De-esser; sen eliminador de zumbido dedicado | ~ — só Eliminación de clics | + — DeClicker, DeHummer, DeEsser, Eliminador de clics/pops |
| Panel de diagnóstico | ~ — Buscar recortes como analizador | ~ — Buscar recortes como analizador | ~ — Buscar recortes como analizador | + — diagnóstico con reparación por problema |

## Efectos e complementos

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Suite de efectos integrados | + — efectos derivados de Audacity, complementos Nyquist incluídos e efectos propios como Bitcrusher e De-esser | + — efectos derivados de Audacity, complementos Nyquist incluídos e efectos propios como Bitcrusher e De-esser | + — 30 efectos integrados na versión fixada | + — arredor de cincuenta, incluíndo dinámica multibanda |
| Rack de efectos en tempo real por pista | + — un conxunto en tempo real máis amplo que a montante | + — un conxunto en tempo real máis amplo que a montante | + | + — dezaseis slots por clip, pista e mestre |
| EQ paramétrico | + — un novo EQ paramétrico con bandas automatizables | + — un novo EQ paramétrico con bandas automatizables | ~ — Curva de filtro e EQ gráfico | + — filtros paramétricos, gráficos e FFT |
| Presets de efectos | + — aplicar, gardar, importar, exportar | + — aplicar, gardar, importar, exportar | + — aplicar, gardar, importar, exportar | + |
| Macros e cadeas por lotes | + — biblioteca de macros gardadas con modelos | + — biblioteca de macros gardadas con modelos | / — a versión fixada comenta o menú Macros | + — Favoritos e Proceso por lotes |
| Formatos de complementos de terceiros | / — os complementos nativos requiren Desktop | + — VST3, CLAP, AU, LV2, LADSPA de Linux e Vamp; específicos da plataforma, con consentimento e illamento | + — VST3, AU, LV2 e Nyquist, cun xestor de complementos | ~ — VST3 e AU en macOS, sen CLAP nin LV2 |
| Scripting Nyquist | + — complementos empaquetados e o prompt Nyquist | + — complementos empaquetados e o prompt Nyquist | + — complementos empaquetados e o prompt Nyquist | / |
| Paquetes de efectos en sandbox | ~ — paquetes WebAssembly revisados, un se distribúe e os externos están illados | ~ — paquetes WebAssembly revisados, un se distribúe e os externos están illados | / | / |
| Instrumentos virtuais | / | / | / | / |

## Mezcla, enrutamento e automatización

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mezclador con tiras de canal | + | + | ~ — controis de pista e unha pista mestra | + |
| Barras e submezclas | + — anidadas, con validación de ciclo | + — anidadas, con validación de ciclo | / | + — pistas de barra |
| Envolventes | + — pre e post fader, múltiples asignacións | + — pre e post fader, múltiples asignacións | / | + — pre e post fader |
| Grupos VCA | + | + | / | / |
| Entrada de cadea lateral | + | + | / | + — a través de envolventes |
| Mezclas de pista e sala de control | + | + | / | / |
| Compensación de atraso de complementos | + — reprodución, monitorización, barras, cadeas laterais, renderizado e conxelación | + — reprodución, monitorización, barras, cadeas laterais, renderizado e conxelación | ~ — non exposto nas fontes fixadas | + |
| Carrís de automatización | + — ganancia, panorámica, silencio, envolventes, barras e parámetros de complementos | + — ganancia, panorámica, silencio, envolventes, barras e parámetros de complementos | ~ — envolventes de ganancia do clip; sen pistas de automatización de pista ou efectos | + — volume, panorámica e parámetros de efectos |
| Modos de automatización | + — ler, recortar, tocar, retención e escribir | + — ler, recortar, tocar, retención e escribir | / | ~ — ler, escribir, retención e tocar, sen recortar |
| Formas de curva | + — liña, manter e curva | + — liña, manter e curva | ~ — só envolventes de ganancia do clip | + — lineal e spline |
| Conxelación de pista | + — conxelar, desconxelar e confirmar sen perder estado | + — conxelar, desconxelar e confirmar sen perder estado | / | ~ — rebotar a unha nova pista |

## Medición e análise

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Medidor de sonoridade | + — estilo EBU R 128, con histórico | + — estilo EBU R 128, con histórico | / — un efecto de Normalización de sonoridade pero sen medidor | + — Radar de sonoridade a ITU-R BS.1770 |
| Medidor de fase e correlación | + | + | / | + — medidor de fase e análise |
| Medición de son envolvente | + | + | / | ~ — ata 5.1 |
| Gráfico de espectro | + — Gráfico de espectro | + — Gráfico de espectro | ~ — rexistrado, pero a versión fixada coméntao no menú Analizar | + — Análise de frecuencia |
| Recortes e RMS na forma de onda | + — alternadores do proxecto con sobrescrituras RMS por pista | + — alternadores do proxecto con sobrescrituras RMS por pista | + — ambos, conmutados por proxecto | ~ — indicadores de recorte, RMS en Estatísticas de amplitude |
| Contraste de intelixibilidade da fala | + — Analizador de contraste | + — Analizador de contraste | ~ — rexistrado, pero a versión fixada coméntao no menú Analizar | / |

En Soundscaper, abre o menú **Visualización da pista** dunha pista para activar ou desactivar **Media onda** ou **Mostrar RMS na forma de onda**. A vista predeterminada, as frecuencias de corte de 3 bandas e os axustes do espectrograma están en **Editar → Preferencias → Visualización da pista**.

## Canais e son inmersivo

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Canais por ficheiro | + — ata 32 para formatos PCM | + — ata 32 para formatos PCM | ~ — pistas mono e estéreo | + — ata 32 no editor de forma de onda |
| Mezcla envolvente | + — leitos ata 7.1.4 | + — leitos ata 7.1.4 | / | ~ — ata 5.1 |
| Audio baseado en obxectos | + — obxectos xunto con leitos | + — obxectos xunto con leitos | / | / |
| Creación e passthrough de ADM | + — BW64/ADM con comprobacións de conformidade | + — BW64/ADM con comprobacións de conformidade | / | / |
| Render binaural | + — un modelo binaural nomeado | + — un modelo binaural nomeado | / | ~ — binauralizador para ambisonics |
| Ambisonics | / | / | / | + — primeira orde, cun panner VR |

## Compatibilidade cos formatos de ficheiro {#file-format-support}

`+` significa importación e exportación. `~` significa só importación ou só exportación. Pasa o cursor para ver a dirección, os límites do códec e o software adicional necesario.
`/` significa que non está dispoñible nos fluxos de traballo revisados. `?` significa que o códec ou contedor exacto aínda non se verificou.

| Formato | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — Importar | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — Importar | ~ — Importación en macOS | + — :: A lectura e a escritura dependen da plataforma e dos metadatos do ficheiro. | / | ~ — Importación en macOS | / | / | ~ — Importación en macOS | / | ? — SD2 | / |
| BWF | + | + | ~ — Importar :: Le audio BWF. A exportación WAV xenérica non escribe metadatos de radiodifusión. | + | + — :: Os binarios oficiais len BWF e poden escribir metadatos de radiodifusión nas exportacións WAV. | + | + | + | + — :: As mesturas WAV inclúen unha referencia temporal Broadcast Wave. | / | + — :: Importa e exporta Broadcast Wave, incluídos ficheiros de audio grandes. | / | + | + |
| RF64 | + | + | + — :: Dispoñible a través de Outros ficheiros sen comprimir. | + | ~ — Importar :: O rexistro de exportación de audio revisado ofrece WAV e W64. Ardour tamén pode gravar en RF64. | + | / | + | + | / | + — :: Importa e exporta ficheiros de audio de máis de 4 GB, incluído RF64. | / | / — :: Alternativas CAF / ADM. A mestura PCM normal non documenta unha saída RF64 xenérica. | + |
| BW64 | + | + | ~ — FFmpeg :: Só importación. Precisa a biblioteca FFmpeg opcional. | / | / | + | / | ~ — Importar :: Admítese a entrada BW64 xenérica. ADM BWF ten unha fila propia. | ~ — Importar :: A saída de ficheiros grandes usa RF64. | / | / | / | / — :: ADM BWF trátase por separado. | / — :: ADM BWF trátase por separado. |
| ADM BWF | + | + | / | / | / | / — Complementos externos | / | + — :: Importación e exportación do máster Dolby Atmos ADM. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — Importar | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio le WavPack e expórtao desde o editor Edison incluído. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — Importar :: A lista de formatos revisada documenta a lectura de MP2. | + | / | ~ — Importar | / | / | / | / | ~ — Importar |
| MP3 | + | + | + | + | + — :: Os binarios oficiais inclúen compatibilidade coa codificación; as versións de código fonte/distribución dependen da configuración de libsndfile ou FFmpeg. | + | + | + | ~ — Importar | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: A exportación Ogg Opus está activada nos binarios oficiais; outras versións precisan unha versión axeitada de libsndfile. | + | + | / | ~ — Importar | / | / | ~ — Exportar :: Bitwig documenta a saída Opus. A súa lista de importación non inclúe Opus. | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — Importar | + | ~ — Importar | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: Só importación. Precisa a biblioteca FFmpeg opcional. | ? — MPC :: Adobe inclúe MPC. A súa guía de formatos anterior relaciona a extensión con libsndfile, que le audio de samplers Akai MPC. | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: Precisa a biblioteca FFmpeg opcional. | ~ — Importar :: A exportación independente precisa unha transferencia separada a Adobe Media Encoder. | ~ — FFmpeg :: Só importación. | + — :: Códec do SO / FFmpeg. Os códecs e contedores dispoñibles dependen da plataforma e do backend de vídeo/FFmpeg configurado. | + | + — Mac :: A exportación M4A está documentada en macOS; AAC nun ficheiro MOV é unha opción separada de mestura de vídeo. | ~ — Importar | + | ~ — Importación en macOS :: O son AAC no vídeo exportado é un fluxo de traballo separado. | ~ — Importar | + | ~ — Importar :: Cubase le M4A. A extensión SpectraLayers Go incluída ofrece exportación AAC. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — Importar | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — Importar | ? — ADTS | ~ — Importar | ~ — Importar | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — Importar :: Depende do descodificador AAC do navegador. | + | ~ — FFmpeg :: Só importación. Precisa a biblioteca FFmpeg opcional. | ~ — Importar | ~ — FFmpeg :: Só importación. | ~ — FFmpeg :: Só importación. | ~ — Exportar | ? — HE-AAC | ~ — Importar · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — Importar |
| AC-3 | + | + | + — FFmpeg | ~ — Importar | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MP4 / Matroska. | / | / | ~ — Importar | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — Importar | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MP4 / Matroska. | / | / | ~ — Importar · 5.1 | / | / | / | ~ — Exportar · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — Exportar :: Exporta unha mestura de audio espacial para comprobar a reprodución. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MP4 / Matroska. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: Só importación. Precisa unha instalación externa compatible de FFmpeg. | ~ — FFmpeg :: Só importación. Precisa a biblioteca FFmpeg opcional. | / | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MP4. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MP4 / Matroska. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense Matroska. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MP4. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MP4 / Matroska. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Importación en Windows | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — Importar | / | / | / | / | / | ~ — Importar | / | ~ — Importación en Windows |
| WMA Lossless / Voice / Professional | ~ — Importar :: Só ficheiros sen protección. | ~ — Importar :: Só ficheiros sen protección. | ~ — FFmpeg :: Só importación. Precisa a biblioteca FFmpeg opcional. | ? — Windows DLMS | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. | / | / | / | / | / | ? — WMA | / | ~ — Importación en Windows · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: Os modos dispoñibles dependen da compilación de FFmpeg. | / | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense MOV. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — Importar :: O descodificador de desenvolvemento de escritorio optativo admite audio mono central raw `.wb+`. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: Dispoñible a través de Outros ficheiros sen comprimir. | ~ — Importar · libsndfile | ~ — Importar · libsndfile | ~ — Importar · μ-law WAV | ? — G.711 | / | ~ — Importar | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — Exportar :: Para exportar, selecciona RAW e VOX ADPCM en Outros ficheiros sen comprimir. | ~ — Importar | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense WAV. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense Matroska. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: Só exportación. Precisa a biblioteca FFmpeg opcional. | / | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense WAV. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense Matroska. | / | / | / | / | / | / | / | / |
| G.729 | ~ — Importar | ~ — Importar | ~ — FFmpeg :: Só importación. Precisa a biblioteca FFmpeg opcional. | / | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense WAV. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Só importación. Entre os contedores compatibles inclúense Matroska. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — Importar :: ATRAC1 en AEA e ATRAC3 ou ATRAC3plus en WAV e OMA. | ~ — Importar :: ATRAC1 en AEA e ATRAC3 ou ATRAC3plus en WAV e OMA. | ~ — FFmpeg :: Só importación. Precisa a biblioteca FFmpeg opcional. | / | ~ — FFmpeg :: Só importación. Copia o ficheiro no proxecto arrastrándoo desde o xestor de ficheiros. Esta vía usa FFmpeg. | ~ — FFmpeg :: Importa ATRAC3 en ficheiros AVI. | / | / | / | / | / | / | / | / |
| Audio Matroska | ~ — Importar :: O `.mka` independente depende do descodificador dispoñible no navegador. | ~ — FFmpeg :: Só importación. O `.mka` independente precisa FFmpeg externo compatible. | + — FFmpeg | / | / | ~ — FFmpeg :: Importa ficheiros `.mka` independentes. | / | / | ~ — Importar | / | / | / | / | / |
| REX / REX2 | ~ — Importar :: A importación de bucles mono e estéreo (`.rex`, `.rcy`, `.rx2`, `.rex2`) conserva o tempo da fonte. O **Monitor de fonte** amosa guías de corte de só lectura na forma de onda do clip. | ~ — Importar :: A importación de bucles mono e estéreo (`.rex`, `.rcy`, `.rx2`, `.rex2`) conserva o tempo da fonte. O **Monitor de fonte** amosa guías de corte de só lectura na forma de onda do clip. | / | / | / | ~ — Importar | / | ~ — Importar | / | ~ — Importar | ~ — Importar | / | ? — REX :: As versións antigas de Logic documentaban a importación de ReCycle. A compatibilidade con Logic Pro 13 non está verificada. | ~ — Importar :: Require a biblioteca compartida REX. |

**Soundscaper Web (M4A).** A codificación AAC-LC precisa compatibilidade do navegador con WebCodecs.

Consulta a [referencia dos formatos de exportación](/reference/generated/formats/) para ver os límites dos códecs e contedores.

As fontes dos formatos inclúen a [guía de FFmpeg de Audacity](https://www.audacityteam.org/manual/installing-ffmpeg/), a [referencia de importación de Audition](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), os [formatos de lectura e escritura de REAPER](https://www.reaper.fm/about.php) e a [lista de funcións de Bitwig](https://www.bitwig.com/feature-list/).
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## Exportación e entrega

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Ajustes personalizados de codificador | ~ — controis por formato; non se admiten argumentos FFmpeg personalizados | ~ — controis por formato; non se admiten argumentos FFmpeg personalizados | + — un obxectivo FFmpeg personalizado | + — opcións por formato |
| Cola de exportación | + — pausar, cancelar, reintentar e reordenar | + — pausar, cancelar, reintentar e reordenar | / — Exportar varios é unha única operación secuencial, non unha cola de tarefas | ~ — Procesamento por lotes sen control de cola |
| Stems e alternativos nunha pasada | + — en cola xunto coa mestura | + — en cola xunto coa mestura | ~ — Exportar varios garda cada pista por separado, pero non pon a mestura e as renderizacións alternativas xuntas na cola | ~ — unha mestura por stem |
| Entrega rexión a rexión | + — secuencias de mestura con metadatos por rexión, espazos e fundidos | + — secuencias de mestura con metadatos por rexión, espazos e fundidos | + — Exportar varios garda cada rexión etiquetada nun ficheiro propio | + — exportación de marcadores a ficheiros separados |
| Normalización de sonoridade na exportación | + — parte do plan de entrega | + — parte do plan de entrega | ~ — executar o efecto primeiro | + — Match Loudness |
| Dither e mapeo de canais | + — controis explícitos | + — controis explícitos | ~ — dither nas preferencias | + — controis explícitos |
| Informe de entrega | + — detallado por traballo | + — detallado por traballo | / | / |
| A cola de render sobrevive a un reinicio | / — a recuperación persistente da renderización require Desktop | + — reinicia desde o byte cero cun diario de fallos | / | / |

Soundscaper Desktop pode usar FFmpeg configurado para os formatos de exportación admitidos; o editor actual non ofrece argumentos FFmpeg arbitrarios nin todos os codificadores de FFmpeg. Consulta [Formatos de exportación](/reference/generated/formats/) para ver os destinos rexistrados. O [fluxo de exportación](https://www.audacityteam.org/manual/getting-started/export-your-audio/) de Audacity engade formatos mediante unha instalación opcional de FFmpeg. Audition ofrece un conxunto fixo de escritores de ficheiros e unha [transferencia a Adobe Media Encoder](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html).

## Intercambio con outras ferramentas

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Proxectos de Audacity | + — importa AUP, AUP3 e AUP4; exporta AUP3 e AUP4 cun informe de compatibilidade | + — importa AUP, AUP3 e AUP4; exporta AUP3 e AUP4 cun informe de compatibilidade | + — importa AUP, AUP3 e AUP4; exporta AUP4, non AUP3 | / |
| Sesións de Audition | / — a importación de SESX require Desktop | ~ — importación de audio `.sesx` cun informe de omisións; sen exportación | / — non hai importación de SESX na versión fixada | + — nativo |
| EDL | ~ — exportación de clase CMX3600, sen importación | ~ — exportación de clase CMX3600, sen importación | / | / |
| OpenTimelineIO | ~ — só exportación | ~ — só exportación | / | / |
| FCPXML | ~ — só exportación | ~ — só exportación | / | + — importación e exportación |
| DAWproject | + — importación e exportación, cun informe de intercambio | + — importación e exportación, cun informe de intercambio | / | / |
| OMF | / | / | / | ~ — importación e exportación |
| Ida e volta cun editor de vídeo | ~ — pasa o mesmo proxecto a Framescaper sen copiar medios | ~ — pasa o mesmo proxecto a Framescaper sen copiar medios | / | + — Dynamic Link con Premiere Pro |
| Intercambio de etiquetas e marcadores | + — importación e exportación | + — importación e exportación | + — importación e exportación | + — listas de marcadores |

Para importar un `.sesx` de Audition, consulta [Ficheiros de proxecto](/projects-and-data/project-files/) para saber que axustes de audio se transfiren e que marca o informe como omitido.

## Vídeo

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Importar vídeo para referencia | + — na liña de tempo, con audio vinculado | + — na liña de tempo, con audio vinculado | / | ~ — unha pista de vídeo, só previsualización |
| Edición da liña de tempo de vídeo | ~ — edición básica, a superficie completa é Framescaper | ~ — edición básica, a superficie completa é Framescaper | / | / |
| Exportación de vídeo | ~ — MP4 e WebM cando os WebCodecs do navegador admiten os códecs necesarios | + — MP4 e WebM cun provedor de códecs de escritorio verificado | / | / — só audio |
| Composición, corrección de cor e efectos | ~ — en Framescaper, no mesmo proxecto | ~ — en Framescaper, no mesmo proxecto | / | / |

## Axuda da máquina

A asistencia de escritorio está dispoñible tras instalar pesos de modelo opcionais e un motor nativo correspondente; estes fluxos de traballo non están dispoñibles en Web. O xestor de modelos instala ambos. Consulta [Asistencia local](/reference/generated/local-assistance/) para ver os fluxos de traballo e modelos dispoñibles.

| Capacidade | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mellora da fala | / — asistencia só en Desktop | + — co modelo e o motor opcionais instalados | / | + — Enhance Speech |
| Transcripción e diarización | / — asistencia só en Desktop | + — cos modelos e motores opcionais instalados | / | / — as transcripcións están en Premiere Pro |
| Separación de fontes en stems | / — asistencia só en Desktop | + — co modelo e o motor opcionais instalados | / | / |
| Ducking automático | + — efecto Auto Duck | + — efecto Auto Duck | + — efecto Auto Duck | + — ducking de Essential Sound |
| Detección de compás e disparos | / — a detección do ritmo require Desktop; a detección de planos está en Framescaper | ~ — detección do ritmo cun modelo opcional; detección de planos en Framescaper | / | ~ — Remix retemporiza a música automaticamente |
| Funciona por completo na túa máquina | + — procesamento local no navegador; sen inferencia de modelos | + — procesamento local e inferencia sen conexión tras instalar o modelo | + — sen inferencia en absoluto | ~ — algúns recursos procesan na nube de Adobe |
| Os modelos son opcionais e eliminables | / — non se instalan modelos en Web | + — descargados separadamente, fixados por resumo, eliminables | + — nada que instalar | / — incluídos coa aplicación |

## A que se suman as diferenzas

Audacity 4 é un editor dunha soa pasada. Na versión fixada non hai buses, envíos, pistas de automatización de pista ou efectos nin macros. As envolventes de ganancia do clip permiten automatizar o volume dentro dun clip. Soundscaper mantén ese modelo de edición e engade automatización de pistas e efectos, mestura e entrega, ademais de funcións de gravación, vídeo e intercambio que Audacity non aborda.

Audition segue destacando pola profundidade da restauración, os intercambios con Premiere Pro e o audio ambisónico. Soundscaper destaca pola entrega inmersiva, a xestión de proxectos e a posibilidade de funcionar nun navegador en hardware que os outros dous non admiten.

Se xa traballas con Audacity, consulta [Ficheiros de proxecto e intercambio con Audacity](/projects-and-data/project-files/) para saber como trasladar un proxecto.
