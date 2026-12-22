/* PDF to Image Converter: converts local PDF pages into high-quality JPG or PNG
   images entirely in the browser using pdf.js + HTML5 Canvas + JSZip. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const DPI_CHOICES = [72, 100, 150, 200, 250, 300];
  const FORMATS = [
    { id: "JPG", label: "JPG", mime: "image/jpeg", ext: "jpg" },
    { id: "PNG", label: "PNG", mime: "image/png", ext: "png" },
  ];
  const DEFAULT_SETTINGS = { format: "JPG", quality: 90, dpi: 150, pageMode: "all", view: "grid" };

  let pdfDoc = null;
  let pdfName = "";
  let pdfSize = 0;
  let pdfEncrypted = false;
  let pageCount = 0;
  let pages = [];          // [{num, width, height}]
  let selected = new Set();
  let anchorPage = null;
  let converted = [];      // [{pageNum, filename, blob, url, format, width, height, size}]
  let pane = "preview";    // "preview" | "gallery"
  let busy = false;
  let resetToken = 0;
  let job = null;
  let observer = null;
  const thumbMap = new Map();

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("pdf2img", {}));
  const saveSettings = () => MF.store.set("pdf2img", settings);

  function safeStem(filename) {
    const stem = MF.stem(filename || "document").trim() || "document";
    return stem.replace(/[^\w\-]+/g, "_").replace(/^[._]+|[._]+$/g, "").slice(0, 80) || "document";
  }

  function parsePageRange(expr, maxPages) {
    const text = (expr || "").trim();
    if (!text) throw new Error("Enter a page range, for example: 1, 3, 5-8");
    const out = [];
    const seen = new Set();
    for (const raw of text.split(",")) {
      const part = raw.trim();
      if (!part) throw new Error("Empty entry in page range. Use a format like 1, 3, 5-8.");
      if (part.includes("-")) {
        const bounds = part.split("-");
        if (bounds.length !== 2 || !bounds[0].trim() || !bounds[1].trim()) {
          throw new Error(`'${part}' is not a valid range. Use a form like 5-8.`);
        }
        const a = parsePageNum(bounds[0], maxPages);
        const b = parsePageNum(bounds[1], maxPages);
        if (a > b) throw new Error(`Range ${a}-${b} is backwards. Put the smaller page first.`);
        for (let n = a; n <= b; n++) {
          if (!seen.has(n)) { seen.add(n); out.push(n); }
        }
      } else {
        const n = parsePageNum(part, maxPages);
        if (!seen.has(n)) { seen.add(n); out.push(n); }
      }
    }
    if (!out.length) throw new Error("Select at least one page.");
    return out;
  }

  function parsePageNum(token, maxPages) {
    const t = token.trim();
    if (!/^\d+$/.test(t)) throw new Error(`'${t}' is not a valid page number.`);
    const n = Number(t);
    if (n < 1 || n > maxPages) throw new Error(`Page ${n} is outside this PDF (1–${maxPages}).`);
    return n;
  }

  /* ---------------------------------------------------------------- open PDF */
  function promptPassword(filename, message) {
    return new Promise((resolve) => {
      const input = el("input", {
        class: "field",
        type: "password",
        placeholder: "Enter PDF password",
        autocomplete: "off",
      });
      const errEl = el("p", { class: "hint", style: { color: "var(--danger)", marginTop: "8px" } }, message || "");
      let closeModal = null;
      const submit = () => {
        const val = input.value;
        if (closeModal) closeModal();
        resolve(val);
      };
      const cancel = () => {
        if (closeModal) closeModal();
        resolve(null);
      };
      const body = el("div", {}, [
        el("p", { style: { margin: "0 0 10px", color: "var(--text-2)" } },
          `"${filename}" is password-protected. Enter the password to unlock and preview pages locally.`),
        input,
        errEl,
        el("div", { class: "row", style: { marginTop: "14px", justifyContent: "flex-end" } }, [
          el("button", { class: "btn small", type: "button", onclick: cancel }, "Cancel"),
          el("button", { class: "btn primary small", type: "button", onclick: submit }, "Unlock PDF"),
        ]),
      ]);
      closeModal = MF.modal("Password-Protected PDF", body);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
      setTimeout(() => input.focus(), 40);
    });
  }

  async function openPdfFile(files) {
    if (busy) return;
    const file = (files || [])[0];
    if (!file) return;
    if (!MF.isPdf(file)) {
      toast("Invalid file. Please select a valid .pdf document.", "err");
      return;
    }
    if (file.size === 0) {
      toast("The selected PDF file is empty.", "err");
      return;
    }

    setStatus(`Inspecting ${file.name}…`);
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      toast("Could not read the selected file.", "err");
      setStatus("");
      return;
    }

    // Quick header check
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 1024));
    if (!head.includes("%PDF")) {
      toast("This file is not a valid PDF document.", "err");
      setStatus("");
      return;
    }

    let password = "";
    let encrypted = false;
    let doc = null;

    while (true) {
      try {
        const task = pdfjsLib.getDocument({
          data: bytes.slice(),
          password: password || undefined,
          isEvalSupported: false,
        });
        doc = await task.promise;
        break;
      } catch (err) {
        if (err && err.name === "PasswordException") {
          encrypted = true;
          const msg = err.code === 2 ? "Incorrect password. Please try again." : "";
          const pw = await promptPassword(file.name, msg);
          if (pw === null) {
            setStatus("Password entry cancelled.");
            return;
          }
          password = pw;
        } else {
          toast(`Could not open "${file.name}". It may be corrupted.`, "err");
          setStatus("Failed to load PDF.");
          return;
        }
      }
    }

    if (!doc || doc.numPages < 1) {
      if (doc) doc.destroy();
      toast("This PDF contains no pages.", "err");
      setStatus("");
      return;
    }

    clearLoadedPdf();
    pdfDoc = doc;
    pdfName = file.name;
    pdfSize = file.size;
    pdfEncrypted = encrypted;
    pageCount = doc.numPages;
    pages = Array.from({ length: pageCount }, (_, i) => ({ num: i + 1 }));
    selected = new Set(pages.map((p) => p.num));
    pane = "preview";

    renderAll();
    setStatus(`Loaded ${pdfName} · ${pageCount} page${pageCount === 1 ? "" : "s"} (${formatSize(pdfSize)}).`);
    toast(`Loaded ${pdfName} (${pageCount} pages).`, "ok");
  }

  /* ---------------------------------------------------------------- cleanup */
  function revokeConverted() {
    for (const item of converted) {
      if (item.url) URL.revokeObjectURL(item.url);
    }
    converted = [];
  }

  function clearLoadedPdf() {
    if (pdfDoc) {
      try { pdfDoc.destroy(); } catch (e) {}
      pdfDoc = null;
    }
    revokeConverted();
    pdfName = "";
    pdfSize = 0;
    pdfEncrypted = false;
    pageCount = 0;
    pages = [];
    selected.clear();
    anchorPage = null;
    thumbMap.clear();
    if ($("#p2i-pages")) $("#p2i-pages").replaceChildren();
    if ($("#p2i-gallery")) $("#p2i-gallery").replaceChildren();
  }

  function resetAll() {
    resetToken++;
    if (job) job.stop();
    busy = false;
    clearLoadedPdf();
    Object.assign(settings, DEFAULT_SETTINGS);
    saveSettings();
    const rangeInput = $("#p2i-range");
    if (rangeInput) rangeInput.value = "";
    $("#p2i-bar").style.width = "0%";
    pane = "preview";
    renderAll();
    setStatus("Ready. Upload or drop a PDF to convert pages to JPG or PNG.");
  }

  /* ---------------------------------------------------------------- render */
  function renderAll() {
    paintStats();
    paintFileCard();
    paintSettings();
    paintPaneTabs();
    paintWorkspaceBody();
  }

  function paintStats() {
    $("#p2i-stat-pages").textContent = pdfDoc ? `${pageCount}` : "0";
    $("#p2i-stat-sel").textContent = `${selected.size}`;
    $("#p2i-stat-preset").textContent = `${settings.format} · ${settings.dpi}`;
    $("#p2i-stat-out").textContent = `${converted.length}`;
  }

  function paintFileCard() {
    const emptyBox = $("#p2i-file-empty");
    const infoBox = $("#p2i-file-info");
    emptyBox.hidden = !!pdfDoc;
    infoBox.hidden = !pdfDoc;
    if (pdfDoc) {
      $("#p2i-fname").textContent = pdfName;
      $("#p2i-fmeta").textContent = `${formatSize(pdfSize)} · ${pageCount} page${pageCount === 1 ? "" : "s"} · ${pdfEncrypted ? "Unlocked" : "Standard PDF"}`;
    }
  }

  function paintSettings() {
    for (const c of document.querySelectorAll("#p2i-format .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.format);
    }
    const dpiSel = $("#p2i-dpi");
    if (dpiSel) dpiSel.value = String(settings.dpi);

    const qWrap = $("#p2i-quality-wrap");
    const qInput = $("#p2i-quality");
    const qVal = $("#p2i-quality-val");
    if (qInput) qInput.value = String(settings.quality);
    if (qVal) qVal.textContent = settings.format === "JPG" ? `${settings.quality}%` : "Lossless";
    if (qWrap) qWrap.classList.toggle("muted", settings.format !== "JPG");
    if (qInput) qInput.disabled = settings.format !== "JPG";

    for (const c of document.querySelectorAll("#p2i-pagemode .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.pageMode);
    }
    $("#p2i-range-wrap").hidden = settings.pageMode !== "range";
    validateRangeHint();

    const canConvert = !!pdfDoc && !busy && (
      settings.pageMode === "all" ||
      (settings.pageMode === "selected" && selected.size > 0) ||
      (settings.pageMode === "range" && isRangeValid())
    );
    $("#p2i-convert").disabled = !canConvert;
  }

  function isRangeValid() {
    if (!pdfDoc) return false;
    try {
      parsePageRange($("#p2i-range").value, pageCount);
      return true;
    } catch (e) {
      return false;
    }
  }

  function validateRangeHint() {
    const hint = $("#p2i-range-hint");
    if (!hint) return;
    if (settings.pageMode !== "range") { hint.textContent = ""; return; }
    const val = ($("#p2i-range").value || "").trim();
    if (!val) {
      hint.textContent = "Enter pages like: 1, 3, 5-8";
      hint.style.color = "var(--text-3)";
      return;
    }
    if (!pdfDoc) {
      hint.textContent = "Upload a PDF first to validate pages.";
      hint.style.color = "var(--text-3)";
      return;
    }
    try {
      const list = parsePageRange(val, pageCount);
      hint.textContent = `Matched ${list.length} page${list.length === 1 ? "" : "s"}: ${list.slice(0, 10).join(", ")}${list.length > 10 ? "…" : ""}`;
      hint.style.color = "var(--success)";
    } catch (err) {
      hint.textContent = err.message;
      hint.style.color = "var(--danger)";
    }
  }

  function paintPaneTabs() {
    $("#p2i-tab-preview").classList.toggle("on", pane === "preview");
    $("#p2i-tab-gallery").classList.toggle("on", pane === "gallery");
    $("#p2i-tab-preview").textContent = `PDF Pages (${selected.size}/${pageCount})`;
    $("#p2i-tab-gallery").textContent = `Converted Gallery (${converted.length})`;

    const previewCtrls = $("#p2i-preview-ctrls");
    const galleryCtrls = $("#p2i-gallery-ctrls");
    previewCtrls.hidden = !(pane === "preview" && pdfDoc);
    galleryCtrls.hidden = !(pane === "gallery" && converted.length > 0);
    if ($("#p2i-send")) $("#p2i-send").disabled = busy || !converted.length;

    for (const c of document.querySelectorAll("#p2i-view-chips .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.view);
    }
  }

  function paintWorkspaceBody() {
    const empty = $("#p2i-empty");
    const grid = $("#p2i-pages");
    const gallery = $("#p2i-gallery");

    if (pane === "gallery") {
      grid.hidden = true;
      if (!converted.length) {
        empty.hidden = false;
        $("#p2i-empty-title").textContent = "No converted images yet";
        $("#p2i-empty-sub").textContent = "Choose JPG or PNG, DPI, and page selection, then click Convert to Images.";
        $("#p2i-open2").hidden = !!pdfDoc;
        gallery.hidden = true;
      } else {
        empty.hidden = true;
        gallery.hidden = false;
        renderGallery(gallery);
      }
      return;
    }

    gallery.hidden = true;
    if (!pdfDoc) {
      empty.hidden = false;
      $("#p2i-empty-title").textContent = "Upload a PDF to preview pages";
      $("#p2i-empty-sub").textContent = "Drag & drop a PDF file here, or click Browse PDF. Everything runs locally in your browser.";
      $("#p2i-open2").hidden = false;
      grid.hidden = true;
      return;
    }

    empty.hidden = true;
    grid.hidden = false;
    grid.classList.toggle("list-view", settings.view === "list");

    const frag = document.createDocumentFragment();
    for (const p of pages) {
      let tile = thumbMap.get(p.num);
      if (!tile) {
        tile = makeThumbTile(p.num);
        thumbMap.set(p.num, tile);
      }
      tile.classList.toggle("sel", selected.has(p.num));
      const badge = tile.querySelector(".p2i-sel-pill");
      if (badge) {
        badge.textContent = selected.has(p.num) ? "Selected" : "Click to select";
        badge.className = "pill p2i-sel-pill " + (selected.has(p.num) ? "done" : "");
      }
      frag.append(tile);
    }
    grid.replaceChildren(frag);
  }

  function makeThumbTile(pageNum) {
    const inspectBtn = el("button", {
      class: "btn ghost small",
      type: "button",
      title: `Inspect Page ${pageNum}`,
      onclick: (e) => { e.stopPropagation(); inspectPageModal(pageNum); },
    }, "Inspect");

    const tile = el("div", { class: "ptile p2i-tile", "data-page": pageNum, tabindex: "0" }, [
      el("div", { class: "thumb" }, el("span", { style: { fontSize: "12px", color: "var(--text-3)" } }, `Page ${pageNum}`)),
      el("div", { class: "pfoot" }, [
        el("i", { class: "sdot", style: { "--c": "var(--c-pdf2img)" } }),
        el("b", {}, `Page ${pageNum}`),
        el("span", { class: "pill p2i-sel-pill" }, ""),
        inspectBtn,
      ]),
    ]);

    tile.addEventListener("click", (e) => togglePageSelection(pageNum, e));
    tile.addEventListener("dblclick", () => inspectPageModal(pageNum));
    observer.observe(tile);
    return tile;
  }

  async function drawThumb(tile) {
    if (!pdfDoc || tile.dataset.drawn) return;
    const pageNum = Number(tile.dataset.page);
    tile.dataset.drawn = "1";
    try {
      const page = await pdfDoc.getPage(pageNum);
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = (180 * dpr) / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale });
      const canvas = el("canvas", { width: Math.ceil(vp.width), height: Math.ceil(vp.height) });
      await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
      canvas.style.width = Math.round(vp.width / dpr) + "px";
      tile.querySelector(".thumb").replaceChildren(canvas);
    } catch (e) {
      tile.querySelector(".thumb").textContent = "?";
    }
  }

  function togglePageSelection(pageNum, e) {
    if (e && e.shiftKey && anchorPage != null) {
      const lo = Math.min(anchorPage, pageNum);
      const hi = Math.max(anchorPage, pageNum);
      if (!(e.ctrlKey || e.metaKey)) selected.clear();
      for (let n = lo; n <= hi; n++) selected.add(n);
    } else {
      if (selected.has(pageNum)) selected.delete(pageNum);
      else selected.add(pageNum);
      anchorPage = pageNum;
    }
    paintStats();
    paintSettings();
    paintPaneTabs();
    paintWorkspaceBody();
  }

  async function inspectPageModal(pageNum) {
    if (!pdfDoc) return;
    const holder = el("div", { style: { display: "grid", placeItems: "center", minWidth: "min(70vw, 680px)" } }, "Rendering high-res preview…");
    MF.modal(`PDF Page ${pageNum} · ${pdfName}`, holder);
    try {
      const page = await pdfDoc.getPage(pageNum);
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = Math.min((window.innerWidth * 0.78) / base.width, (window.innerHeight * 0.74) / base.height) * dpr;
      const vp = page.getViewport({ scale });
      const canvas = el("canvas", { width: Math.ceil(vp.width), height: Math.ceil(vp.height) });
      await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
      canvas.style.width = Math.round(vp.width / dpr) + "px";
      canvas.style.background = "#fff";
      canvas.style.borderRadius = "10px";
      holder.replaceChildren(
        canvas,
        el("p", { class: "hint", style: { marginTop: "10px" } },
          `Original PDF page size: ${Math.round(base.width)} × ${Math.round(base.height)} pt`)
      );
    } catch (e) {
      holder.textContent = "Could not render preview for this page.";
    }
  }

  /* ---------------------------------------------------------------- convert */
  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("Failed to encode image."))),
        mime,
        quality
      );
    });
  }

  async function startConversion() {
    if (busy || !pdfDoc) return;

    let targetPages = [];
    if (settings.pageMode === "all") {
      targetPages = pages.map((p) => p.num);
    } else if (settings.pageMode === "selected") {
      targetPages = Array.from(selected).sort((a, b) => a - b);
      if (!targetPages.length) {
        toast("Select at least one page to convert.", "err");
        return;
      }
    } else {
      try {
        targetPages = parsePageRange($("#p2i-range").value, pageCount);
      } catch (err) {
        toast(err.message, "err");
        return;
      }
    }

    const fmtObj = FORMATS.find((f) => f.id === settings.format) || FORMATS[0];
    const scale = Number(settings.dpi) / 72;
    const quality = Number(settings.quality) / 100;
    const stem = safeStem(pdfName);
    const digits = Math.max(3, String(pageCount).length);

    const runToken = resetToken;
    busy = true;
    if (job) job.start();
    revokeConverted();
    paintSettings();
    paintPaneTabs();
    $("#p2i-bar").style.width = "0%";
    setStatus(`Converting ${targetPages.length} page${targetPages.length === 1 ? "" : "s"} to ${fmtObj.label} at ${settings.dpi} DPI…`);

    try {
      const MAX_CANVAS_PIXELS = 16_000_000;
      const results = [];
      for (let i = 0; i < targetPages.length; i++) {
        if (runToken !== resetToken || (job && !(await job.checkpoint()))) break;
        const pageNum = targetPages[i];
        setStatus(`Converting page ${pageNum} (${i + 1} of ${targetPages.length})…`);
        const page = await pdfDoc.getPage(pageNum);
        let pageScale = scale;
        let vp = page.getViewport({ scale: pageScale });
        const area = vp.width * vp.height;
        if (area > MAX_CANVAS_PIXELS) {
          pageScale *= Math.sqrt(MAX_CANVAS_PIXELS / area);
          vp = page.getViewport({ scale: pageScale });
        }
        const w = Math.max(1, Math.ceil(vp.width));
        const h = Math.max(1, Math.ceil(vp.height));

        const canvas = el("canvas", { width: w, height: h });
        const ctx = canvas.getContext("2d", { alpha: fmtObj.id === "PNG" });
        if (fmtObj.id === "JPG") {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
        }
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        const blob = await canvasToBlob(canvas, fmtObj.mime, fmtObj.id === "JPG" ? quality : undefined);
        // Release canvas & pdf.js page memory immediately
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup && page.cleanup();

        const filename = `${stem}_page_${String(pageNum).padStart(digits, "0")}.${fmtObj.ext}`;
        const url = URL.createObjectURL(blob);
        results.push({
          pageNum,
          filename,
          blob,
          url,
          format: fmtObj.label,
          width: w,
          height: h,
          size: blob.size,
        });

        $("#p2i-bar").style.width = `${Math.round(((i + 1) / targetPages.length) * 100)}%`;
        // Yield briefly to keep UI smooth
        await new Promise((r) => setTimeout(r, 0));
      }

      if (runToken !== resetToken) return;
      if (job && job.isStopped()) {
        if (results.length) { converted = results; pane = "gallery"; }
        setStatus(`Stopped. ${results.length} of ${targetPages.length} page${targetPages.length === 1 ? "" : "s"} converted.`);
        toast("Conversion stopped.", "info");
        return;
      }
      converted = results;
      pane = "gallery";
      MF.stats.record(results.length, 0);
      const totalBytes = results.reduce((acc, r) => acc + r.size, 0);
      setStatus(`Converted ${results.length} image${results.length === 1 ? "" : "s"} (${fmtObj.label} · ${settings.dpi} DPI · ${formatSize(totalBytes)}).`);
      toast(`Converted ${results.length} page${results.length === 1 ? "" : "s"} to ${fmtObj.label}!`, "ok");
    } catch (err) {
      console.error(err);
      toast("Conversion failed: " + (err.message || err), "err");
      setStatus("Conversion error.");
    } finally {
      if (job) job.finish();
      if (runToken === resetToken) {
        busy = false;
        renderAll();
      }
    }
  }

  /* ---------------------------------------------------------------- gallery */
  function renderGallery(host) {
    const cards = converted.map((item) => {
      const img = el("img", { src: item.url, alt: `Page ${item.pageNum} (${item.format})` });
      return el("div", { class: "p2i-card glass" }, [
        el("div", { class: "p2i-card-img", onclick: () => previewConvertedModal(item) }, img),
        el("div", { class: "p2i-card-meta" }, [
          el("b", {}, `Page ${item.pageNum}`),
          el("span", { class: "pill done" }, item.format),
        ]),
        el("div", { class: "p2i-card-sub" }, `${item.width} × ${item.height} px · ${formatSize(item.size)}`),
        el("div", { class: "p2i-card-name", title: item.filename }, item.filename),
        el("div", { class: "row", style: { marginTop: "8px" } }, [
          el("button", { class: "btn small grow", type: "button", onclick: () => previewConvertedModal(item) }, "Preview"),
          el("button", {
            class: "btn primary small grow",
            type: "button",
            onclick: () => {
              MF.download(item.blob, item.filename);
              toast(`Downloaded ${item.filename}`, "ok");
            },
          }, "Download"),
        ]),
      ]);
    });
    host.replaceChildren(...cards);
  }

  function previewConvertedModal(item) {
    const content = el("div", { style: { textAlign: "center" } }, [
      el("img", {
        src: item.url,
        alt: item.filename,
        style: { maxWidth: "100%", maxHeight: "74vh", borderRadius: "10px", background: "#fff" },
      }),
      el("p", { class: "hint", style: { marginTop: "10px" } },
        `${item.filename} · ${item.format} · ${item.width} × ${item.height} px · ${formatSize(item.size)}`),
      el("div", { style: { marginTop: "12px" } },
        el("button", {
          class: "btn primary small",
          type: "button",
          onclick: () => {
            MF.download(item.blob, item.filename);
            toast(`Downloaded ${item.filename}`, "ok");
          },
        }, "Download Image")
      ),
    ]);
    MF.modal(`${item.filename}`, content);
  }

  async function downloadAllZip() {
    if (!converted.length) return;
    const btn = $("#p2i-zip");
    if (btn) btn.disabled = true;
    try {
      const zipName = `${safeStem(pdfName)}_images.zip`;
      const res = await MF.exportZip({
        items: converted.map((item) => ({ name: item.filename, blob: item.blob })),
        zipName,
        onStatus: setStatus,
      });
      if (res.mode === "single" || res.mode === "stream") {
        setStatus(`ZIP ready: ${zipName} (${formatSize(res.size)})`);
        toast(`Downloaded ${zipName} (${res.count} image${res.count === 1 ? "" : "s"}).`, "ok");
      } else if (res.mode === "parts") {
        setStatus(`Downloaded ${res.parts} ZIP parts (${res.count} images).`);
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} images).`, "ok");
      }
    } catch (err) {
      toast("Failed to build ZIP: " + (err.message || err), "err");
    } finally {
      if (btn) btn.disabled = !converted.length;
    }
  }

  const setStatus = (msg) => {
    const elStatus = $("#p2i-status");
    if (elStatus) elStatus.textContent = msg;
  };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("pdf-to-image", "pdf", (files) => files[0] && openPdfFile([files[0]]));
  MF.tool("pdf-to-image", {
    mount() {
      observer = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) drawThumb(e.target);
      }, { root: $("#p2i-pages"), rootMargin: "400px" });

      const browse = async () => openPdfFile(await MF.pickFiles({ accept: "application/pdf,.pdf", multiple: false }));
      $("#p2i-open").addEventListener("click", browse);
      $("#p2i-open2").addEventListener("click", browse);
      $("#p2i-open-side").addEventListener("click", browse);
      $("#p2i-replace").addEventListener("click", browse);
      $("#p2i-remove").addEventListener("click", resetAll);
      $("#p2i-clear").addEventListener("click", resetAll);
      job = MF.createJob({ anchor: "#p2i-convert", onStatus: setStatus });

      // Output format chips
      const fmtBox = $("#p2i-format");
      for (const f of FORMATS) {
        fmtBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": f.id,
          onclick: () => {
            settings.format = f.id;
            saveSettings();
            paintStats();
            paintSettings();
          },
        }, f.label));
      }

      // DPI select
      const dpiSel = $("#p2i-dpi");
      for (const d of DPI_CHOICES) {
        dpiSel.append(el("option", { value: String(d) }, `${d} DPI`));
      }
      dpiSel.addEventListener("change", () => {
        settings.dpi = Number(dpiSel.value);
        saveSettings();
        paintStats();
      });

      // JPG quality slider
      const qSlider = $("#p2i-quality");
      qSlider.addEventListener("input", () => {
        settings.quality = Number(qSlider.value);
        saveSettings();
        paintSettings();
      });

      // Page selection mode chips
      const modeBox = $("#p2i-pagemode");
      for (const [id, label] of [["all", "All Pages"], ["selected", "Selected Pages"], ["range", "Custom Range"]]) {
        modeBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": id,
          onclick: () => {
            settings.pageMode = id;
            saveSettings();
            paintSettings();
          },
        }, label));
      }

      $("#p2i-range").addEventListener("input", () => paintSettings());
      $("#p2i-convert").addEventListener("click", startConversion);

      // View mode chips (Grid / List)
      const viewBox = $("#p2i-view-chips");
      for (const [id, label] of [["grid", "Grid"], ["list", "List"]]) {
        viewBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": id,
          onclick: () => {
            settings.view = id;
            saveSettings();
            paintPaneTabs();
            paintWorkspaceBody();
          },
        }, label));
      }

      $("#p2i-sel-all").addEventListener("click", () => {
        selected = new Set(pages.map((p) => p.num));
        renderAll();
      });
      $("#p2i-sel-none").addEventListener("click", () => {
        selected.clear();
        renderAll();
      });

      $("#p2i-tab-preview").addEventListener("click", () => {
        pane = "preview";
        paintPaneTabs();
        paintWorkspaceBody();
      });
      $("#p2i-tab-gallery").addEventListener("click", () => {
        pane = "gallery";
        paintPaneTabs();
        paintWorkspaceBody();
      });
      $("#p2i-zip").addEventListener("click", downloadAllZip);
      if ($("#p2i-send")) $("#p2i-send").addEventListener("click", () => {
        MF.pickSendTarget("image", converted.map((c) => ({ blob: c.blob, name: c.filename })));
      });

      MF.dropZone($("#p2i-drop"), (files) => openPdfFile(files));
      MF.dropZone($("#p2i-upload-zone"), (files) => openPdfFile(files));

      const pSlot = el("div");
      const pPanel = $('.page[data-page="pdf-to-image"] .tool-body > .panel.glass');
      if (pPanel) pPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "pdf-to-image",
        getData: () => ({ format: settings.format, quality: settings.quality, dpi: settings.dpi, pageMode: settings.pageMode }),
        applyData: (d) => {
          Object.assign(settings, d);
          saveSettings();
          paintStats();
          paintSettings();
        },
      });

      renderAll();
      setStatus("Ready. Upload or drop a PDF to convert pages to JPG or PNG.");
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (ctrl && k === "o") { e.preventDefault(); $("#p2i-open").click(); }
      else if (ctrl && k === "a" && pdfDoc && pane === "preview") {
        e.preventDefault();
        selected = new Set(pages.map((p) => p.num));
        renderAll();
      } else if (e.key === "Escape" && pdfDoc && pane === "preview") {
        selected.clear();
        renderAll();
      }
    },
  });
})();
