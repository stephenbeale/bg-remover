# bg-remover

Background removal tool, ideal for YouTube thumbnails and the like.

**Live site:** https://stephenbeale.github.io/bg-remover/

Drop, pick or paste an image and the background is removed in your browser. Nothing is uploaded.

- **Photo mode** uses the open-source IMG.LY background-removal model (ISNet, fp16 "medium") to find the subject. The ~90 MB model downloads once and is kept in Cache Storage.
- **Logo or graphic mode** removes one background colour, with no download. The colour is detected from the image's border, or you can pick it from the image. Tolerance and edge-softness sliders control the cut, edge pixels are un-mixed from the old background so there's no halo, and "Keep enclosed areas" only removes background connected to the edges.

- `index.html`, `app.js`, `data/` are the deployable site (served by GitHub Pages from the repo root).
- `src/` holds the source: `src/app.js` (UI and photo mode) and `src/logo.js` (colour-key logo mode), bundled into `app.js` with esbuild.
- Model and WASM chunks in `data/` are stored as base64 `.txt` files and decoded in the browser.

## Rebuild

```bash
npm install
npx esbuild src/app.js --bundle --minify --format=iife --target=es2020 --outfile=app.js && cp src/index.html index.html
```

## Licence

The code in `src/`, `index.html` and the build setup is MIT (see `LICENSE`).
The bundled `app.js` includes the [@imgly/background-removal](https://github.com/imgly/background-removal-js) library, and `data/` holds its model and ONNX Runtime files. Both are © IMG.LY and licensed **AGPL-3.0**, so that licence applies to the deployed site as a whole.
