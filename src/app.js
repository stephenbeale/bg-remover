import { removeBackground } from "@imgly/background-removal";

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
    dl = $("dl"), copy = $("copy"), again = $("again"), color = $("color"), note = $("note");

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

  let items = [], current = null, bg = "none", busy = false;

  function setProgress(f, text) {
    bar.hidden = false;
    barFill.style.width = Math.round(f * 100) + "%";
    if (text) status.textContent = text;
  }

  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

  async function handleFile(file) {
    if (!file || !file.type.startsWith("image/") || busy) {
      if (file && !file.type.startsWith("image/")) status.textContent = "That file isn't an image. Try a JPG, PNG or WebP.";
      return;
    }
    busy = true;
    document.body.classList.add("working");
    const srcUrl = URL.createObjectURL(file);
    const item = { name: file.name.replace(/\.[^.]+$/, "") || "image", src: srcUrl, out: null, blob: null };
    showItem(item, true);
    status.textContent = "Getting ready…";
    await nextFrame();
    try {
      const t0 = performance.now();
      const blob = await removeBackground(file, {
        ...config,
        progress: (k, c, t) => {
          config.progress(k, c, t);
          if (k.startsWith("compute:")) setProgress(1, "Finding the subject and cutting it out…");
        },
      });
      item.blob = blob;
      item.out = URL.createObjectURL(blob);
      items.unshift(item);
      if (items.length === 1) window.pruneModelCache?.(publicPath);
      showItem(item, false);
      status.textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s. Drag the slider to compare.`;
    } catch (e) {
      console.error(e);
      status.textContent = "Something went wrong cutting this one out. Try another image, or reload the page.";
      stage.classList.remove("has");
    } finally {
      bar.hidden = true;
      busy = false;
      document.body.classList.remove("working");
      renderStrip();
    }
  }

  function showItem(item, pending) {
    current = item;
    stage.classList.add("has");
    before.src = item.src;
    after.src = item.out || "";
    cmp.classList.toggle("pending", pending);
    controls.hidden = pending;
    setSplit(pending ? 100 : 50);
    applyBg();
  }

  function renderStrip() {
    strip.innerHTML = "";
    strip.hidden = items.length < 2;
    for (const it of items) {
      const b = document.createElement("button");
      b.className = "thumb" + (it === current ? " on" : "");
      b.title = it.name;
      const img = document.createElement("img");
      img.src = it.out; img.alt = it.name;
      b.append(img);
      b.onclick = () => { showItem(it, false); renderStrip(); };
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
  cmp.addEventListener("pointerdown", (e) => { if (cmp.classList.contains("pending")) return; dragging = true; cmp.setPointerCapture(e.pointerId); moveTo(e); });
  cmp.addEventListener("pointermove", (e) => dragging && moveTo(e));
  cmp.addEventListener("pointerup", () => (dragging = false));
  handle.addEventListener("keydown", (e) => {
    const v = parseFloat(getComputedStyle(cmp).getPropertyValue("--x")) || 50;
    if (e.key === "ArrowLeft") setSplit(v - 5);
    if (e.key === "ArrowRight") setSplit(v + 5);
  });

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
