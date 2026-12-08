import { removeBackground } from "@imgly/background-removal";
import { loadPixels, borderColour, distanceMap, keyOut, toBlob, hex, fromHex } from "./logo.js";

// Model chunks are stored as base64 .txt files (some hosts only serve text-ish types).
// On first load each chunk is fetched, decoded to bytes and saved in Cache Storage, so
// later visits read the decoded model straight from disk: no network, no decoding.
// Chunk names are content hashes, so a cached chunk never goes stale.
const MODEL_CACHE = "bg-remover-model-v1";
const CHUNK_RE = /\/data\/([0-9a-f]{64})\.txt(\?|$)/;
{
  const realFetch = window.fetch.bind(window);
  const decode = (s) => {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
    const bin = atob(s), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  const openCache = async () => {
    try { return self.caches ? await caches.open(MODEL_CACHE) : null; } catch { return null; }
  };
  const asResponse = (bytes) => new Response(bytes, {
    status: 200,
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.byteLength) },
  });
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url || String(input);
    if (!CHUNK_RE.test(url)) return realFetch(input, init);
    const key = url.split("?")[0];
    const cache = await openCache();
    if (cache) {
      try {
        const hit = await cache.match(key);
        if (hit) return hit;
      } catch {}
    }
    const res = await realFetch(input, init);
    if (!res.ok) return res;
    const bytes = decode((await res.text()).trim());
    if (cache) {
      try { await cache.put(key, asResponse(bytes)); } catch {} // full disk or blocked: just carry on
    }
    return asResponse(bytes);
  };

  // Drop chunks from older models that the current resources.json no longer lists.
  window.pruneModelCache = async (publicPath) => {
    try {
      const cache = await openCache();
      if (!cache) return;
      const res = await realFetch(new URL("resources.json", publicPath));
      const wanted = new Set(Object.values(await res.json()).flatMap((v) => v.chunks.map((c) => c.hash.replace(/\.txt$/, ""))));
      for (const req of await cache.keys()) {
        const m = req.url.match(CHUNK_RE);
        if (!m || !wanted.has(m[1])) await cache.delete(req);
      }
    } catch {}
  };
}

{
  const $ = (id) => document.getElementById(id);
  const drop = $("drop"), pick = $("pick"), stage = $("stage"), status = $("status"),
    bar = $("bar"), barFill = $("barFill"), cmp = $("cmp"), before = $("before"),
    after = $("after"), handle = $("handle"), controls = $("controls"), strip = $("strip"),
    dl = $("dl"), copy = $("copy"), again = $("again"), color = $("color"), note = $("note"),
    logoCtl = $("logoCtl"), keySw = $("keySw"), keyInput = $("keyInput"), eyedrop = $("eyedrop"),
    tol = $("tol"), soft = $("soft"), edgesOnly = $("edgesOnly"), tolOut = $("tolOut"), softOut = $("softOut"),
    resetLogo = $("resetLogo"), hint = $("hint");

  const publicPath = new URL("./data/", location.href).href;
  const totals = {};
  const config = {
    publicPath, model: "medium", proxyToWorker: false,
    output: { format: "image/png" },
    progress: (key, cur, total) => {
      if (!key.startsWith("fetch:")) return;
      totals[key] = [cur, total];
      let c = 0, t = 0;
      for (const [a, b] of Object.values(totals)) { c += a; t += b; }
      setProgress(c / t, `Loading the model — ${(c / 1048576).toFixed(0)} of ${(t / 1048576).toFixed(0)} MB (downloaded once, then kept on this device)`);
    },
  };

  let items = [], current = null, bg = "none", busy = false, picking = false;
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
                  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  let mode = store.get("bgr-mode") === "logo" ? "logo" : "photo";
  const LOGO_DEFAULTS = { tolerance: 12, softness: 8, edgesOnly: false };

  function setProgress(f, text) {
    bar.hidden = false;
    barFill.style.width = Math.round(f * 100) + "%";
    if (text) status.textContent = text;
  }

  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

  async function handleFile(file) {
    if (!file || busy) return;
    if (!file.type.startsWith("image/")) { status.textContent = "That file isn't an image. Try a JPG, PNG or WebP."; return; }
    const item = { name: file.name.replace(/\.[^.]+$/, "") || "image", file, src: URL.createObjectURL(file),
                   out: null, blob: null, ai: null, logo: null };
    items.unshift(item);
    await process(item);
  }

  // Run the current mode on an item (results for each mode are kept, so switching back is instant).
  async function process(item) {
    if (busy) return;
    busy = true;
    document.body.classList.add("working");
    hint.hidden = true;
    const had = mode === "photo" ? item.ai : item.logo;
    showItem(item, !had);
    await nextFrame();
    const t0 = performance.now();
    try {
      if (mode === "photo") {
        if (!item.ai) {
          status.textContent = "Getting ready…";
          const blob = await removeBackground(item.file, {
            ...config,
            progress: (k, c, t) => {
              config.progress(k, c, t);
              if (k.startsWith("compute:")) setProgress(1, "Finding the subject and cutting it out…");
            },
          });
          item.ai = { blob, out: URL.createObjectURL(blob) };
          if (items.length === 1) window.pruneModelCache?.(publicPath);
          status.textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s. Drag the slider to compare.`;
          suggestLogo(item);
        } else status.textContent = "Photo mode. Drag the slider to compare.";
      } else {
        if (!item.logo) {
          status.textContent = "Reading the image…";
          const pixels = await loadPixels(item.file);
          const b = borderColour(pixels);
          item.logo = { pixels, key: b.rgb, auto: b.rgb, dist: distanceMap(pixels, b.rgb), ...LOGO_DEFAULTS, blob: null, out: null };
          await renderLogo(item);
          status.textContent = b.alreadyTransparent
            ? "This image's edges are already transparent. Pick the colour to remove from the image."
            : `Removed the background colour ${hex(b.rgb)}. Adjust below, or pick another colour from the image.`;
        } else status.textContent = "Logo mode. Adjust the sliders to fine-tune.";
      }
      useResult(item);
      showItem(item, false);
    } catch (e) {
      console.error(e);
      status.textContent = "Something went wrong with this one. Try another image, or reload the page.";
      if (!item.out) { items = items.filter((i) => i !== item); stage.classList.toggle("has", !!items.length); }
    } finally {
      bar.hidden = true;
      busy = false;
      document.body.classList.remove("working");
      renderStrip();
    }
  }

  function useResult(item) {
    const r = mode === "photo" ? item.ai : item.logo;
    item.blob = r?.blob || null;
    item.out = r?.out || null;
  }

  async function suggestLogo(item) {
    try {
      const b = borderColour(item.logo?.pixels || await loadPixels(item.file));
      hint.hidden = !(b.uniformity > 0.9 && !b.alreadyTransparent) || item !== current;
    } catch {}
  }

  // Re-key the logo cut-out. Coalesces rapid slider moves: at most one render in flight.
  let rendering = null, again2 = false;
  async function renderLogo(item) {
    if (rendering) { again2 = true; return rendering; }
    rendering = (async () => {
      do {
        again2 = false;
        const L = item.logo;
        const blob = await toBlob(keyOut(L.pixels, L.dist, L.key, L));
        if (L.out) URL.revokeObjectURL(L.out);
        L.blob = blob; L.out = URL.createObjectURL(blob);
        if (item === current && mode === "logo") { useResult(item); after.src = item.out; }
      } while (again2);
    })();
    try { await rendering; } finally { rendering = null; renderStrip(); }
  }

  function syncLogoCtl() {
    const L = current?.logo;
    logoCtl.hidden = mode !== "logo" || !L;
    if (!L) return;
    tol.value = L.tolerance; tolOut.textContent = L.tolerance;
    soft.value = L.softness; softOut.textContent = L.softness;
    edgesOnly.checked = L.edgesOnly;
    keySw.style.background = keyInput.value = hex(L.key);
  }

  function setMode(m) {
    mode = m;
    store.set("bgr-mode", m);
    for (const b of document.querySelectorAll(".mode")) b.setAttribute("aria-checked", b.dataset.mode === m);
    document.body.dataset.mode = m;
    setPicking(false);
    if (current) process(current);
  }

  function setPicking(on) {
    picking = on;
    cmp.classList.toggle("picking", on);
    eyedrop.setAttribute("aria-pressed", on);
    if (on) { setSplit(100); status.textContent = "Click the colour you want to remove."; }
  }

  async function setKey(rgb) {
    const L = current.logo;
    L.key = rgb;
    L.dist = distanceMap(L.pixels, rgb);
    syncLogoCtl();
    await renderLogo(current);
  }

  function showItem(item, pending) {
    current = item;
    stage.classList.add("has");
    before.src = item.src;
    after.src = item.out || "";
    cmp.classList.toggle("pending", pending);
    controls.hidden = pending;
    if (pending || !picking) setSplit(pending ? 100 : 50);
    syncLogoCtl();
    applyBg();
  }

  function renderStrip() {
    strip.innerHTML = "";
    strip.hidden = items.length < 2;
    if (strip.hidden) return;
    for (const it of items) {
      const b = document.createElement("button");
      b.className = "thumb" + (it === current ? " on" : "");
      b.title = it.name;
      const img = document.createElement("img");
      img.src = it.out || it.src; img.alt = it.name;
      b.append(img);
      b.onclick = () => { hint.hidden = true; process(it); };
      strip.append(b);
    }
  }

  function setSplit(p) {
    p = Math.max(0, Math.min(100, p));
    cmp.style.setProperty("--x", p + "%");
    handle.setAttribute("aria-valuenow", Math.round(p));
  }

  function applyBg() {
    cmp.dataset.bg = bg;
    cmp.style.setProperty("--fill", bg.startsWith("#") ? bg : "transparent");
    cmp.style.setProperty("--blursrc", current ? `url("${current.src}")` : "none");
    for (const b of document.querySelectorAll(".sw")) b.setAttribute("aria-pressed", b.dataset.bg === bg || (b.dataset.bg === "custom" && bg === color.value));
  }

  async function composite() {
    if (bg === "none") return current.blob;
    const img = await createImageBitmap(current.blob);
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const x = c.getContext("2d");
    if (bg === "blur") {
      const src = await createImageBitmap(await (await fetch(current.src)).blob());
      const r = Math.max(8, Math.round(Math.max(c.width, c.height) / 60));
      x.filter = `blur(${r}px)`;
      x.drawImage(src, -r * 2, -r * 2, c.width + r * 4, c.height + r * 4);
      x.filter = "none";
    } else { x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); }
    x.drawImage(img, 0, 0);
    const type = bg === "blur" || bg.startsWith("#") ? "image/jpeg" : "image/png";
    return new Promise((r) => c.toBlob(r, type, 0.92));
  }

  // Input wiring
  pick.onchange = () => { handleFile(pick.files[0]); pick.value = ""; };
  for (const el of [drop, stage]) {
    el.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("over"); });
    el.addEventListener("dragleave", () => document.body.classList.remove("over"));
    el.addEventListener("drop", (e) => { e.preventDefault(); document.body.classList.remove("over"); handleFile(e.dataTransfer.files[0]); });
  }
  window.addEventListener("paste", (e) => {
    const f = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
    if (f) handleFile(f);
  });
  again.onclick = () => pick.click();

  // Slider
  let dragging = false;
  const moveTo = (e) => { const r = cmp.getBoundingClientRect(); setSplit(((e.clientX - r.left) / r.width) * 100); };
  cmp.addEventListener("pointerdown", (e) => {
    if (cmp.classList.contains("pending")) return;
    if (picking && current?.logo) {
      const r = before.getBoundingClientRect(), P = current.logo.pixels;
      const x = Math.min(P.width - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * P.width)));
      const y = Math.min(P.height - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * P.height)));
      const i = (y * P.width + x) * 4;
      setPicking(false);
      setSplit(50);
      setKey([P.data[i], P.data[i + 1], P.data[i + 2]]).then(() => { status.textContent = `Removing ${hex(current.logo.key)}. Adjust below if needed.`; });
      return;
    } dragging = true; cmp.setPointerCapture(e.pointerId); moveTo(e); });
  cmp.addEventListener("pointermove", (e) => dragging && moveTo(e));
  cmp.addEventListener("pointerup", () => (dragging = false));
  handle.addEventListener("keydown", (e) => {
    const v = parseFloat(getComputedStyle(cmp).getPropertyValue("--x")) || 50;
    if (e.key === "ArrowLeft") setSplit(v - 5);
    if (e.key === "ArrowRight") setSplit(v + 5);
  });

  // Mode + logo controls
  for (const b of document.querySelectorAll(".mode")) b.onclick = () => { if (!busy && b.dataset.mode !== mode) setMode(b.dataset.mode); };
  document.body.dataset.mode = mode;
  for (const b of document.querySelectorAll(".mode")) b.setAttribute("aria-checked", b.dataset.mode === mode);
  $("tryLogo").onclick = () => { hint.hidden = true; setMode("logo"); };
  const onSlide = () => {
    const L = current?.logo; if (!L) return;
    L.tolerance = +tol.value; L.softness = +soft.value; L.edgesOnly = edgesOnly.checked;
    tolOut.textContent = L.tolerance; softOut.textContent = L.softness;
    renderLogo(current);
  };
  tol.oninput = soft.oninput = edgesOnly.onchange = onSlide;
  eyedrop.onclick = () => setPicking(!picking);
  keySw.onclick = () => keyInput.click();
  keyInput.oninput = () => current?.logo && setKey(fromHex(keyInput.value));
  resetLogo.onclick = () => {
    const L = current?.logo; if (!L) return;
    Object.assign(L, LOGO_DEFAULTS);
    setKey(L.auto);
  };
  window.addEventListener("keydown", (e) => { if (e.key === "Escape" && picking) { setPicking(false); setSplit(50); } });

  // Background swatches
  for (const b of document.querySelectorAll(".sw")) {
    b.onclick = () => {
      if (b.dataset.bg === "custom") { color.click(); return; }
      bg = b.dataset.bg; applyBg();
    };
  }
  color.oninput = () => { bg = color.value; $("customDot").style.background = color.value; applyBg(); };

  // Output
  let downloads = null;
  window.claude?.use?.("downloads").then((d) => { downloads = d; }).catch(() => {});

  dl.onclick = async () => {
    if (!current?.blob) return;
    const blob = await composite();
    const ext = blob.type === "image/jpeg" ? "jpg" : "png";
    const filename = `${current.name}-no-bg.${ext}`;
    if (downloads) {
      try { await downloads.save({ filename, data: blob }); note.textContent = "Saved."; return; }
      catch (e) { if (e?.code === "declined") { note.textContent = "Save cancelled."; return; } }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    note.textContent = "If nothing downloaded, right-click the result and choose “Save image as”.";
  };

  copy.onclick = async () => {
    if (!current?.blob) return;
    try {
      let blob = await composite();
      if (blob.type !== "image/png") {
        const img = await createImageBitmap(blob), c = new OffscreenCanvas(img.width, img.height);
        c.getContext("2d").drawImage(img, 0, 0);
        blob = await c.convertToBlob({ type: "image/png" });
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      note.textContent = "Copied — paste it anywhere.";
    } catch { note.textContent = "Your browser blocked copying. Use Download instead."; }
  };
}
