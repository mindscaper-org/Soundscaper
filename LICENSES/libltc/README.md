# libltc WebAssembly corresponding source

`libltc-1.3.2-source.zip` contains the exact libltc upstream archive, licenses,
and the application wrapper and recipe. To build it, extract the ZIP on a
Unix host with Docker, Node.js and tar. Run these commands from its root.

```sh
mkdir build
cp libltc-1.3.2.tar.gz build
docker run --rm --network=none --user "$(id -u):$(id -g)" \
  --volume "$PWD:/work:ro" --volume "$PWD/build:/build" --workdir /build \
  --env EM_CACHE=/build/cache \
  emscripten/emsdk@sha256:8847dad4171ebc8a53d9ae5cda86a2546ef5b2e68834c14dc1ba2b2962e125cc \
  sh /work/src/common/editor/ltc/native/build.sh
node --input-type=module -e 'import { readFileSync } from "node:fs"; console.log("export const ltcWasmBase64 = " + JSON.stringify(readFileSync("build/ltc.wasm").toString("base64")) + ";")'
```

To use a modified build, replace the payload in
`src/common/editor/ltc/native/ltc-wasm.mjs` in the matching application source
checkout. Update the source manifest and license records and rebuild the
application. Access to the application source is described in the application's
license and third-party notices.
