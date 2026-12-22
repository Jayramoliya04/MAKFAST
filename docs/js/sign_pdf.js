/* Sign & Stamp PDF: draw a signature, type a signature, upload a signature/logo,
   or pick a rubber stamp and place/drag/resize it on any PDF page locally. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const INK_COLORS = [
    { id: "#0f172a", label: "Black" },
    { id: "#1d4ed8", label: "Blue" },
    { id: "#dc2626", label: "Red" },
    { id: "#059669", label: "Green" },
  ];
  const STAMPS = ["APPROVED", "CONFIDENTIAL", "PAID", "VERIFIED", "DRAFT"];

  let pdfDoc = null;
  let pdfBytes = null;
  let pdfName = "";
  let pageCount = 0;
  let currentPage = 1;
  let mode = "draw"; // "draw" | "type" | "stamp" | "upload"
  let inkColor = "#1d4ed8";
  let penSize = 3;
  let stampLabel = "APPROVED";
  let activeAsset = null; // {pngBytes: Uint8Array, url: string, width: number, height: number, label: string}
  let placements = [];    // [{id, pageNum, xNorm, yNorm, wNorm, aspect, pngBytes, url, label}]
  let selectedPlacementId = null;
  let nextPlaceId = 1;
  let busy = false;
  let lastSignedBlob = null;
  let lastSignedName = "signed.pdf";

  let pageBaseWidth = 1;
  let pageBaseHeight = 1;
  let renderTask = null;
  let renderSeq = 0;

  /* ---------------------------------------------------------------- helpers */
  function promptPassword(filename, message) {
    return new Promise((resolve) => {
      const input = el("input", { class: "field", type: "password", placeholder: "Enter PDF password", autocomplete: "off" });
      const errEl = el("p", { class: "hint", style: { color: "var(--danger)", marginTop: "8px" } }, message || "");
      let closeModal = null;
      const submit = () => { const v = input.value; if (closeModal) closeModal(); resolve(v); };
      const cancel = () => { if (closeModal) closeModal(); resolve(null); };
      const body = el("div", {}, [
        el("p", { style: { margin: "0 0 10px", color: "var(--text-2)" } }, `"${filename}" is password-protected. Enter the password to sign it locally.`),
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

  function canvasToPngAsset(canvas, label) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) { reject(new Error("Could not create signature image.")); return; }
        const pngBytes = new Uint8Array(await blob.arrayBuffer());
        const url = URL.createObjectURL(blob);
        resolve({ pngBytes, url, width: canvas.width, height: canvas.height, label });
      }, "image/png");
    });
  }

  function trimTransparentCanvas(srcCanvas) {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const ctx = srcCanvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const pad = 10;
    minX = Math.max(0, minX - pad);
    minY = Math.max(0, minY - pad);
    maxX = Math.min(w - 1, maxX + pad);
    maxY = Math.min(h - 1, maxY + pad);
    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    const out = el("canvas", { width: cw, height: ch });
    out.getContext("2d").drawImage(srcCanvas, minX, minY, cw, ch, 0, 0, cw, ch);
    return out;
  }

  async function buildAssetFromDrawPad() {
    const pad = $("#sp-pad");
    const trimmed = trimTransparentCanvas(pad);
    if (!trimmed) return null;
    return canvasToPngAsset(trimmed, "Drawn Signature");
  }

  async function buildAssetFromTyped() {
    const text = ($("#sp-type-text").value || "").trim();
    if (!text) return null;
    const c = el("canvas", { width: 640, height: 180 });
    const ctx = c.getContext("2d");
    ctx.font = 'italic 68px Georgia, "Times New Roman", serif';
    ctx.fillStyle = inkColor;
    ctx.textBaseline = "middle";
    ctx.fillText(text, 24, 92);
    const trimmed = trimTransparentCanvas(c);
    if (!trimmed) return null;
    return canvasToPngAsset(trimmed, text);
  }

  async function buildAssetFromStamp(word) {
    const c = el("canvas", { width: 460, height: 140 });
    const ctx = c.getContext("2d");
    const color = word === "CONFIDENTIAL" || word === "DRAFT" ? "#dc2626" : (word === "PAID" || word === "APPROVED" ? "#059669" : "#1d4ed8");
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 7;
    ctx.strokeRect(10, 10, 440, 120);
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 18, 424, 104);
    ctx.font = '900 44px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(word, 230, 72);
    return canvasToPngAsset(c, `${word} Stamp`);
  }

  async function buildCurrentAsset() {
    if (mode === "draw") return buildAssetFromDrawPad();
    if (mode === "type") return buildAssetFromTyped();
    if (mode === "stamp") return buildAssetFromStamp(stampLabel);
    if (mode === "upload") return activeAsset;
    return null;
  }

  /* ---------------------------------------------------------------- PDF load */
  async function openPdfFiles(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const file = fileList[0];
    if (!file || !MF.isPdf(file)) {
      toast("Please choose a valid PDF file.", "err");
      return;
    }
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      toast("Could not read file.", "err");
      return;
    }
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 1024));
    if (!head.includes("%PDF")) {
      toast("Invalid PDF document.", "err");
      return;
    }

    let doc = null;
    try {
      doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    } catch (err) {
      if (err && err.name === "PasswordException") {
        toast("Encrypted / password-protected PDFs cannot be signed safely in the browser. Unlock the PDF first.", "err");
      } else {
        toast("Could not open PDF. It may be corrupted.", "err");
      }
      return;
    }

    try {
      await PDFLib.PDFDocument.load(bytes);
    } catch (err) {
      try { doc.destroy(); } catch (e) {}
      if (err && /encrypt/i.test(err.message || "")) {
        toast("This PDF is encrypted and cannot be modified safely. Unlock or re-save it without encryption first.", "err");
      } else {
        toast("Could not parse PDF structure for signing.", "err");
      }
      return;
    }

    clearPdf();
    pdfDoc = doc;
    pdfBytes = bytes;
    pdfName = file.name;
    pageCount = doc.numPages;
    currentPage = 1;
    lastSignedBlob = null;
    lastSignedName = MF.stem(file.name) + "_signed.pdf";

    renderAll();
    await renderPdfPage();
    toast(`Loaded ${pdfName} (${pageCount} pages).`, "ok");
  }

  function clearPdf() {
    if (pdfDoc) {
      try { pdfDoc.destroy(); } catch (e) {}
      pdfDoc = null;
    }
    for (const p of placements) {
      if (p.url) URL.revokeObjectURL(p.url);
    }
    placements = [];
    selectedPlacementId = null;
    pdfBytes = null;
    pdfName = "";
    pageCount = 0;
    currentPage = 1;
    lastSignedBlob = null;
  }

  function resetAll() {
    if (busy) return;
    clearPdf();
    clearPad();
    if ($("#sp-type-text")) $("#sp-type-text").value = "";
    if ($("#sp-upload-preview")) $("#sp-upload-preview").replaceChildren();
    if (activeAsset && activeAsset.url) URL.revokeObjectURL(activeAsset.url);
    activeAsset = null;
    mode = "draw";
    inkColor = "#1d4ed8";
    stampLabel = "APPROVED";
    renderAll();
    renderPdfPage();
    setStatus("Ready. Open a PDF, create a signature or stamp, and place it on any page.");
  }

  /* ---------------------------------------------------------------- page stage */
  async function renderPdfPage() {
    const seq = ++renderSeq;
    if (renderTask) {
      try { renderTask.cancel(); } catch (e) {}
      try { await renderTask.promise; } catch (e) {}
      renderTask = null;
    }
    if (seq !== renderSeq) return;
    const stage = $("#sp-stage");
    const canvas = $("#sp-pdf-canvas");
    if (!pdfDoc) {
      canvas.width = 0; canvas.height = 0;
      paintOverlays();
      return;
    }
    const page = await pdfDoc.getPage(currentPage);
    if (seq !== renderSeq || !pdfDoc) return;
    const base = page.getViewport({ scale: 1 });
    pageBaseWidth = base.width;
    pageBaseHeight = base.height;

    const wrapW = Math.max(360, ($("#sp-drop").clientWidth || 720) - 36);
    const scale = Math.min(wrapW / base.width, 1.55);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale: scale * dpr });

    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    canvas.style.width = Math.round(vp.width / dpr) + "px";
    canvas.style.height = Math.round(vp.height / dpr) + "px";
    stage.style.width = canvas.style.width;
    stage.style.height = canvas.style.height;

    const task = page.render({ canvasContext: canvas.getContext("2d"), viewport: vp });
    renderTask = task;
    try { await task.promise; }
    catch (err) { if (!(err && err.name === "RenderingCancelledException")) throw err; return; }
    finally { if (renderTask === task) renderTask = null; }
    if (seq !== renderSeq) return;
    paintOverlays();
  }

  function paintOverlays() {
    const layer = $("#sp-overlays");
    layer.replaceChildren();
    if (!pdfDoc) return;

    const pageItems = placements.filter((p) => p.pageNum === currentPage);
    for (const p of pageItems) {
      const box = el("div", {
        class: "sp-item" + (p.id === selectedPlacementId ? " sel" : ""),
        style: {
          left: `${p.xNorm * 100}%`,
          top: `${p.yNorm * 100}%`,
          width: `${p.wNorm * 100}%`,
        },
      }, [
        el("img", { src: p.url, alt: p.label, draggable: "false" }),
      ]);

      let dragStart = null;
      const startDrag = (clientX, clientY) => {
        selectedPlacementId = p.id;
        paintOverlays();
        paintSelectionControls();
        const rect = layer.getBoundingClientRect();
        dragStart = {
          cx: clientX, cy: clientY,
          x0: p.xNorm, y0: p.yNorm,
          rw: rect.width || 1, rh: rect.height || 1,
        };
      };
      const moveDrag = (clientX, clientY) => {
        if (!dragStart) return;
        const dx = (clientX - dragStart.cx) / dragStart.rw;
        const dy = (clientY - dragStart.cy) / dragStart.rh;
        p.xNorm = Math.max(0, Math.min(1 - p.wNorm, dragStart.x0 + dx));
        p.yNorm = Math.max(0, Math.min(0.95, dragStart.y0 + dy));
        box.style.left = `${p.xNorm * 100}%`;
        box.style.top = `${p.yNorm * 100}%`;
      };
      const endDrag = () => { dragStart = null; };

      box.addEventListener("mousedown", (e) => {
        e.preventDefault(); e.stopPropagation();
        startDrag(e.clientX, e.clientY);
        const onMove = (ev) => moveDrag(ev.clientX, ev.clientY);
        const onUp = () => { endDrag(); window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      box.addEventListener("touchstart", (e) => {
        if (!e.touches[0]) return;
        e.stopPropagation();
        startDrag(e.touches[0].clientX, e.touches[0].clientY);
        const onMove = (ev) => { if (ev.touches[0]) moveDrag(ev.touches[0].clientX, ev.touches[0].clientY); };
        const onEnd = () => { endDrag(); window.removeEventListener("touchmove", onMove); window.removeEventListener("touchend", onEnd); };
        window.addEventListener("touchmove", onMove, { passive: true });
        window.addEventListener("touchend", onEnd);
      }, { passive: true });

      layer.append(box);
    }
  }

  async function placeOnCurrentPage(xNorm = 0.62, yNorm = 0.74) {
    if (!pdfDoc) {
      toast("Open a PDF document first.", "info");
      return;
    }
    const asset = await buildCurrentAsset();
    if (!asset) {
      toast(mode === "draw" ? "Draw your signature in the pad first." : mode === "type" ? "Type your signature name first." : "Upload a signature or stamp image first.", "info");
      return;
    }
    const wNorm = mode === "stamp" ? 0.24 : 0.26;
    const item = {
      id: nextPlaceId++,
      pageNum: currentPage,
      xNorm: Math.max(0, Math.min(1 - wNorm, xNorm)),
      yNorm: Math.max(0, Math.min(0.9, yNorm)),
      wNorm,
      aspect: asset.height / Math.max(1, asset.width),
      pngBytes: asset.pngBytes,
      url: asset.url,
      label: asset.label,
    };
    placements.push(item);
    selectedPlacementId = item.id;
    lastSignedBlob = null;
    renderAll();
    paintOverlays();
    setStatus(`Placed "${asset.label}" on Page ${currentPage}. Drag to move or resize below.`);
  }

  /* ---------------------------------------------------------------- save PDF */
  async function saveSignedPdf() {
    if (busy || !pdfBytes || !placements.length) return;
    busy = true;
    renderControls();
    setStatus("Embedding signatures and building signed PDF…");

    try {
      const outDoc = await PDFLib.PDFDocument.load(pdfBytes);
      const pdfPages = outDoc.getPages();
      const embeddedCache = new Map();

      for (const p of placements) {
        const page = pdfPages[p.pageNum - 1];
        if (!page) continue;
        const box = (typeof page.getCropBox === "function" ? page.getCropBox() : null) || page.getMediaBox();
        const rot = (((page.getRotation && page.getRotation().angle) || 0) % 360 + 360) % 360;
        const visW = (rot === 90 || rot === 270) ? box.height : box.width;
        const visH = (rot === 90 || rot === 270) ? box.width : box.height;

        let embedded = embeddedCache.get(p.pngBytes);
        if (!embedded) {
          embedded = await outDoc.embedPng(p.pngBytes);
          embeddedCache.set(p.pngBytes, embedded);
        }

        const drawW = visW * p.wNorm;
        const drawH = drawW * p.aspect;
        const vx = visW * p.xNorm;
        const vyTop = visH * p.yNorm;
        const vyBottom = vyTop + drawH;

        let x, y;
        if (rot === 90) {
          x = box.x + vyBottom;
          y = box.y + vx;
        } else if (rot === 180) {
          x = box.x + box.width - vx;
          y = box.y + vyBottom;
        } else if (rot === 270) {
          x = box.x + box.width - vyBottom;
          y = box.y + box.height - vx;
        } else {
          x = box.x + vx;
          y = Math.max(box.y, box.y + box.height - vyBottom);
        }

        page.drawImage(embedded, {
          x,
          y,
          width: drawW,
          height: drawH,
          rotate: rot ? PDFLib.degrees(rot) : undefined,
        });
      }

      const bytes = await outDoc.save();
      lastSignedBlob = new Blob([bytes], { type: "application/pdf" });
      MF.download(lastSignedBlob, lastSignedName);
      MF.stats.record(1, 0);
      setStatus(`Saved ${lastSignedName} (${placements.length} placement${placements.length === 1 ? "" : "s"} · ${formatSize(lastSignedBlob.size)}).`);
      toast(`Downloaded ${lastSignedName}!`, "ok");
    } catch (err) {
      console.error(err);
      toast("Failed to save signed PDF: " + (err.message || err), "err");
      setStatus("Save failed.");
    } finally {
      busy = false;
      renderAll();
    }
  }

  /* ---------------------------------------------------------------- draw pad */
  function initSignaturePad() {
    const pad = $("#sp-pad");
    const ctx = pad.getContext("2d");
    let drawing = false;
    let last = null;

    const getPos = (e) => {
      const r = pad.getBoundingClientRect();
      const pt = e.touches ? e.touches[0] : e;
      return {
        x: ((pt.clientX - r.left) / r.width) * pad.width,
        y: ((pt.clientY - r.top) / r.height) * pad.height,
      };
    };

    const start = (e) => {
      e.preventDefault();
      drawing = true;
      last = getPos(e);
    };
    const move = (e) => {
      if (!drawing) return;
      e.preventDefault();
      const cur = getPos(e);
      ctx.strokeStyle = inkColor;
      ctx.lineWidth = penSize * 1.4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();
      last = cur;
    };
    const stop = () => { drawing = false; last = null; };

    pad.addEventListener("mousedown", start);
    pad.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
    pad.addEventListener("touchstart", start, { passive: false });
    pad.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("touchend", stop);
  }

  function clearPad() {
    const pad = $("#sp-pad");
    if (!pad) return;
    pad.getContext("2d").clearRect(0, 0, pad.width, pad.height);
  }

  /* ---------------------------------------------------------------- UI */
  function renderAll() {
    paintStats();
    renderControls();
    paintSelectionControls();
    const empty = $("#sp-empty");
    const stageWrap = $("#sp-stage-wrap");
    empty.hidden = !!pdfDoc;
    stageWrap.hidden = !pdfDoc;
  }

  function paintStats() {
    $("#sp-stat-pages").textContent = pdfDoc ? `${pageCount}` : "0";
    $("#sp-stat-cur").textContent = pdfDoc ? `${currentPage}/${pageCount}` : "—";
    $("#sp-stat-placed").textContent = `${placements.length}`;
    $("#sp-stat-out").textContent = lastSignedBlob ? formatSize(lastSignedBlob.size) : "—";
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#sp-modes .chip")) {
      c.classList.toggle("on", c.dataset.v === mode);
    }
    $("#sp-box-draw").hidden = mode !== "draw";
    $("#sp-box-type").hidden = mode !== "type";
    $("#sp-box-stamp").hidden = mode !== "stamp";
    $("#sp-box-upload").hidden = mode !== "upload";

    for (const c of document.querySelectorAll("#sp-colors .sp-swatch")) {
      c.classList.toggle("on", c.dataset.v === inkColor);
    }
    for (const c of document.querySelectorAll("#sp-stamps .chip")) {
      c.classList.toggle("on", c.dataset.v === stampLabel);
    }

    $("#sp-page-ind").textContent = pdfDoc ? `Page ${currentPage} of ${pageCount}` : "No PDF";
    $("#sp-prev").disabled = !pdfDoc || currentPage <= 1;
    $("#sp-next").disabled = !pdfDoc || currentPage >= pageCount;
    $("#sp-place").disabled = busy || !pdfDoc;
    $("#sp-save").disabled = busy || !pdfDoc || !placements.length;
    if ($("#sp-send")) $("#sp-send").disabled = busy || !lastSignedBlob;
  }

  function paintSelectionControls() {
    const item = placements.find((x) => x.id === selectedPlacementId);
    const wrap = $("#sp-sel-wrap");
    wrap.hidden = !item;
    if (item) {
      const pct = Math.round(item.wNorm * 100);
      $("#sp-size").value = String(pct);
      $("#sp-size-val").textContent = `${pct}%`;
    }
  }

  const setStatus = (msg) => {
    const node = $("#sp-status");
    if (node) node.textContent = msg;
  };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("sign-pdf", "pdf", (files) => files[0] && openPdfFiles([files[0]]));
  MF.tool("sign-pdf", {
    mount() {
      initSignaturePad();

      const pickPdf = async () => openPdfFiles(await MF.pickFiles({ accept: "application/pdf,.pdf", multiple: false }));
      $("#sp-open").addEventListener("click", pickPdf);
      $("#sp-open2").addEventListener("click", pickPdf);
      $("#sp-clear").addEventListener("click", resetAll);
      $("#sp-pad-clear").addEventListener("click", clearPad);
      $("#sp-place").addEventListener("click", () => placeOnCurrentPage());
      $("#sp-save").addEventListener("click", saveSignedPdf);
      if ($("#sp-send")) $("#sp-send").addEventListener("click", () => {
        if (lastSignedBlob) MF.pickSendTarget("pdf", [{ blob: lastSignedBlob, name: lastSignedName }]);
      });

      $("#sp-prev").addEventListener("click", async () => {
        if (currentPage > 1) { currentPage--; renderAll(); await renderPdfPage(); }
      });
      $("#sp-next").addEventListener("click", async () => {
        if (currentPage < pageCount) { currentPage++; renderAll(); await renderPdfPage(); }
      });

      const modeHost = $("#sp-modes");
      for (const [id, label] of [["draw", "Draw"], ["type", "Type"], ["stamp", "Stamps"], ["upload", "Upload"]]) {
        modeHost.append(el("button", {
          class: "chip", type: "button", "data-v": id,
          onclick: () => { mode = id; renderControls(); },
        }, label));
      }

      const colorHost = $("#sp-colors");
      for (const col of INK_COLORS) {
        colorHost.append(el("button", {
          class: "sp-swatch",
          type: "button",
          "data-v": col.id,
          title: col.label,
          style: { background: col.id },
          onclick: () => { inkColor = col.id; renderControls(); },
        }));
      }

      const stampHost = $("#sp-stamps");
      for (const word of STAMPS) {
        stampHost.append(el("button", {
          class: "chip", type: "button", "data-v": word,
          onclick: () => { stampLabel = word; renderControls(); },
        }, word));
      }

      $("#sp-upload-img").addEventListener("click", async () => {
        const files = await MF.pickFiles({ accept: "image/png,image/jpeg,image/webp", multiple: false });
        const f = files[0];
        if (!f) return;
        const url = URL.createObjectURL(f);
        const img = new Image();
        img.onload = () => {
          const c = el("canvas", { width: img.naturalWidth, height: img.naturalHeight });
          c.getContext("2d").drawImage(img, 0, 0);
          URL.revokeObjectURL(url);
          canvasToPngAsset(c, f.name).then((asset) => {
            if (activeAsset && activeAsset.url) URL.revokeObjectURL(activeAsset.url);
            activeAsset = asset;
            $("#sp-upload-name").textContent = `Loaded: ${f.name} (${asset.width} × ${asset.height})`;
            toast(`Loaded ${f.name}. Click "Place on Page".`, "ok");
          });
        };
        img.src = url;
      });

      $("#sp-size").addEventListener("input", (e) => {
        const item = placements.find((x) => x.id === selectedPlacementId);
        if (!item) return;
        item.wNorm = Number(e.target.value) / 100;
        item.xNorm = Math.min(item.xNorm, 1 - item.wNorm);
        $("#sp-size-val").textContent = `${e.target.value}%`;
        paintOverlays();
      });

      $("#sp-del-item").addEventListener("click", () => {
        if (selectedPlacementId == null) return;
        const idx = placements.findIndex((x) => x.id === selectedPlacementId);
        if (idx !== -1) {
          if (placements[idx].url) URL.revokeObjectURL(placements[idx].url);
          placements.splice(idx, 1);
        }
        selectedPlacementId = placements.length ? placements[placements.length - 1].id : null;
        renderAll();
        paintOverlays();
      });

      $("#sp-stage").addEventListener("click", (e) => {
        if (e.target.id === "sp-pdf-canvas" || e.target.id === "sp-overlays") {
          selectedPlacementId = null;
          paintOverlays();
          paintSelectionControls();
        }
      });

      MF.dropZone($("#sp-drop"), openPdfFiles);
      renderAll();
      setStatus("Ready. Open a PDF, create a signature or stamp, and place it on any page.");
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "o") { e.preventDefault(); $("#sp-open").click(); }
      else if (ctrl && e.key.toLowerCase() === "s") { e.preventDefault(); saveSignedPdf(); }
    },
  });
})();
