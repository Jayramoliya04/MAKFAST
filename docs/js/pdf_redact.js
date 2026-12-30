/* PDF Redact / Info Hide: draw permanent black-out, white-mask, or heavy mosaic blur boxes
   over sensitive areas (Aadhaar numbers, phones, addresses, bank details) and export a truly
   irreversible flattened redacted PDF with stripped metadata 100% locally. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const STYLES = [
    { id: "black", label: "Solid Black Box" },
    { id: "white", label: "White Mask" },
    { id: "blur", label: "Pixelate / Mosaic" },
  ];

  let pdfDoc = null;
  let pdfBytes = null;
  let pdfName = "";
  let pageCount = 0;
  let currentPage = 1;
  let styleMode = "black";
  let flattenAll = false;
  let boxes = []; // [{ id, pageNum, xNorm, yNorm, wNorm, hNorm, style }]
  let nextBoxId = 1;
  let busy = false;
  let lastBlob = null;
  let lastName = "";
  let renderSeq = 0;
  let renderTask = null;
  let job = null;

  const setStatus = (m) => { const n = $("#pr-status"); if (n) n.textContent = m; };

  function promptPassword(filename, message) {
    return new Promise((resolve) => {
      const input = el("input", { class: "field", type: "password", placeholder: "Enter PDF password", autocomplete: "off" });
      const errEl = el("p", { class: "hint", style: { color: "var(--danger)", marginTop: "8px" } }, message || "");
      let closeModal = null;
      const submit = () => { const v = input.value; if (closeModal) closeModal(); resolve(v); };
      const cancel = () => { if (closeModal) closeModal(); resolve(null); };
      const body = el("div", {}, [
        el("p", { style: { margin: "0 0 10px", color: "var(--text-2)" } }, `"${filename}" is password-protected. Enter its password to redact locally.`),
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

  function applyBoxToCanvas(ctx, x, y, w, h, mode) {
    if (w < 2 || h < 2) return;
    if (mode === "white") {
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(x, y, w, h);
    } else if (mode === "blur") {
      // Destructive low-res pixelation block mosaic — irreversible once flattened
      const block = Math.max(8, Math.round(Math.min(w, h) * 0.22));
      const tmp = document.createElement("canvas");
      const sw = Math.max(1, Math.round(w / block));
      const sh = Math.max(1, Math.round(h / block));
      tmp.width = sw; tmp.height = sh;
      const tctx = tmp.getContext("2d");
      tctx.imageSmoothingEnabled = false;
      tctx.drawImage(ctx.canvas, x, y, w, h, 0, 0, sw, sh);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, sw, sh, x, y, w, h);
      ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
      ctx.fillRect(x, y, w, h);
      ctx.restore();
      tmp.width = 0; tmp.height = 0;
    } else {
      ctx.fillStyle = "#000000";
      ctx.fillRect(x, y, w, h);
    }
  }

  function paintOverlayBoxes(draftRect) {
    const ov = $("#pr-overlay");
    if (!ov) return;
    const w = ov.width;
    const h = ov.height;
    const ctx = ov.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    // Draw existing page boxes over rendered PDF preview
    const pgBoxes = boxes.filter((b) => b.pageNum === currentPage);
    for (const b of pgBoxes) {
      const rx = b.xNorm * w;
      const ry = b.yNorm * h;
      const rw = b.wNorm * w;
      const rh = b.hNorm * h;
      if (b.style === "white") {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = "#EF4444";
        ctx.lineWidth = 2;
        ctx.strokeRect(rx, ry, rw, rh);
      } else if (b.style === "blur") {
        // Preview mosaic directly from underlying PDF canvas
        const baseCanvas = $("#pr-canvas");
        if (baseCanvas && baseCanvas.width === w && baseCanvas.height === h) {
          ctx.drawImage(baseCanvas, rx, ry, rw, rh, rx, ry, rw, rh);
          applyBoxToCanvas(ctx, rx, ry, rw, rh, "blur");
        } else {
          ctx.fillStyle = "rgba(148, 163, 184, 0.85)";
          ctx.fillRect(rx, ry, rw, rh);
        }
        ctx.strokeStyle = "#F59E0B";
        ctx.lineWidth = 2;
        ctx.strokeRect(rx, ry, rw, rh);
      } else {
        ctx.fillStyle = "#000000";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = "#FF6B8B";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(rx, ry, rw, rh);
      }
    }

    if (draftRect) {
      ctx.save();
      ctx.fillStyle = styleMode === "white" ? "rgba(255,255,255,0.65)" : (styleMode === "blur" ? "rgba(245,158,11,0.28)" : "rgba(0,0,0,0.6)");
      ctx.strokeStyle = "#22D3EE";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(draftRect.x, draftRect.y, draftRect.w, draftRect.h);
      ctx.strokeRect(draftRect.x, draftRect.y, draftRect.w, draftRect.h);
      ctx.restore();
    }
  }

  async function renderCurrentPage() {
    if (!pdfDoc) return;
    const seq = ++renderSeq;
    if (renderTask) { try { renderTask.cancel(); } catch (e) {} renderTask = null; }

    const page = await pdfDoc.getPage(currentPage);
    if (seq !== renderSeq) return;
    const baseVp = page.getViewport({ scale: 1 });
    const wrap = $("#pr-stage-wrap");
    const maxW = Math.max(320, (wrap?.clientWidth || 720) - 36);
    const scale = Math.min(2.2, maxW / Math.max(1, baseVp.width));
    const vp = page.getViewport({ scale });

    const canvas = $("#pr-canvas");
    const ov = $("#pr-overlay");
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    ov.width = canvas.width;
    ov.height = canvas.height;

    renderTask = page.render({ canvasContext: canvas.getContext("2d"), viewport: vp });
    try { await renderTask.promise; } catch (e) { if (e?.name === "RenderingCancelledException") return; throw e; }
    if (seq !== renderSeq) return;
    paintOverlayBoxes(null);
    paintUI();
  }

  async function loadPdfFiles(fileList) {
    if (busy || !fileList || !fileList.length) return false;
    const file = Array.from(fileList).find(MF.isPdf);
    if (!file) { toast("Please choose a valid PDF file.", "err"); return false; }

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let doc;
      let errMsg = "";
      let pwd = "";
      while (true) {
        try {
          const opts = { data: bytes.slice(0) };
          if (pwd) opts.password = pwd;
          doc = await pdfjsLib.getDocument(opts).promise;
          break;
        } catch (err) {
          if (err && err.name === "PasswordException") {
            const p = await promptPassword(file.name, errMsg);
            if (p === null) return false;
            pwd = p;
            errMsg = "Incorrect password — try again.";
          } else {
            throw err;
          }
        }
      }

      pdfDoc = doc;
      pdfBytes = bytes;
      pdfName = file.name;
      pageCount = doc.numPages;
      currentPage = 1;
      boxes = [];
      lastBlob = null;
      lastName = "";
      $("#pr-bar").style.width = "0%";
      await renderCurrentPage();
      setStatus(`Loaded ${file.name} (${pageCount} page${pageCount === 1 ? "" : "s"}). Drag boxes on the page to hide sensitive details.`);
      toast(`Loaded ${file.name}! Draw boxes over private text.`, "ok");
      return true;
    } catch (err) {
      console.error(err);
      toast(err.message || "Could not open PDF.", "err");
      return false;
    }
  }

  async function applyRedaction() {
    if (busy || !pdfDoc || !boxes.length) return;
    busy = true;
    paintUI();
    if (job) job.start();

    try {
      const outDoc = await PDFLib.PDFDocument.create();
      let srcLibDoc = null;
      try { srcLibDoc = await PDFLib.PDFDocument.load(pdfBytes, { ignoreEncryption: true }); } catch (e) {}

      const byPage = new Map();
      for (const b of boxes) {
        if (!byPage.has(b.pageNum)) byPage.set(b.pageNum, []);
        byPage.get(b.pageNum).push(b);
      }

      for (let p = 1; p <= pageCount; p++) {
        if (job && !(await job.checkpoint())) return;
        const pct = Math.round((p / pageCount) * 90);
        $("#pr-bar").style.width = `${Math.max(6, pct)}%`;
        setStatus(`Redacting page ${p} of ${pageCount}…`);

        const pageBoxes = byPage.get(p) || [];
        if (!pageBoxes.length && !flattenAll && srcLibDoc && !srcLibDoc.isEncrypted) {
          const [copied] = await outDoc.copyPages(srcLibDoc, [p - 1]);
          outDoc.addPage(copied);
          continue;
        }

        // Rasterize page cleanly and permanently overwrite redacted regions
        const page = await pdfDoc.getPage(p);
        const vp1 = page.getViewport({ scale: 1 });
        const vpHi = page.getViewport({ scale: 2.4 });
        const cvs = document.createElement("canvas");
        cvs.width = Math.round(vpHi.width);
        cvs.height = Math.round(vpHi.height);
        const ctx = cvs.getContext("2d");
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, cvs.width, cvs.height);
        await page.render({ canvasContext: ctx, viewport: vpHi }).promise;

        for (const b of pageBoxes) {
          applyBoxToCanvas(ctx, b.xNorm * cvs.width, b.yNorm * cvs.height, b.wNorm * cvs.width, b.hNorm * cvs.height, b.style);
        }

        const jpgBlob = await new Promise((res) => cvs.toBlob(res, "image/jpeg", 0.92));
        cvs.width = 0; cvs.height = 0;
        const img = await outDoc.embedJpg(new Uint8Array(await jpgBlob.arrayBuffer()));
        const outPage = outDoc.addPage([vp1.width, vp1.height]);
        outPage.drawImage(img, { x: 0, y: 0, width: vp1.width, height: vp1.height });
      }

      // Strip identifying PDF metadata
      outDoc.setTitle("");
      outDoc.setAuthor("");
      outDoc.setSubject("");
      outDoc.setKeywords([]);
      outDoc.setCreator("MAKFAST Redact");
      outDoc.setProducer("MAKFAST");

      if (job && job.isStopped()) return;
      const savedBytes = await outDoc.save();
      lastBlob = new Blob([savedBytes], { type: "application/pdf" });
      lastName = `${MF.stem(pdfName)}_redacted.pdf`;

      $("#pr-bar").style.width = "100%";
      MF.download(lastBlob, lastName);
      MF.stats.record(1, 0);
      setStatus(`Permanent redaction complete! Saved ${lastName} (${formatSize(lastBlob.size)}).`);
      toast(`Saved permanently redacted PDF (${boxes.length} mask${boxes.length === 1 ? "" : "s"})!`, "ok");
    } catch (err) {
      if (job && job.isStopped()) {
        $("#pr-bar").style.width = "0%";
        setStatus("Stopped.");
        toast("PDF redaction stopped.", "info");
      } else {
        console.error(err);
        $("#pr-bar").style.width = "0%";
        setStatus(`Failed: ${err.message}`);
        toast(err.message || "Redaction failed.", "err");
      }
    } finally {
      if (job) job.finish();
      busy = false;
      paintUI();
    }
  }

  function clearAll() {
    if (busy) return;
    pdfDoc = null; pdfBytes = null; pdfName = ""; pageCount = 0; currentPage = 1;
    boxes = []; lastBlob = null; lastName = "";
    const c = $("#pr-canvas"), ov = $("#pr-overlay");
    if (c) { c.width = 0; c.height = 0; }
    if (ov) { ov.width = 0; ov.height = 0; }
    $("#pr-bar").style.width = "0%";
    setStatus("Ready. Open any PDF and drag rectangles over numbers, photos, or text you want permanently hidden.");
    paintUI();
  }

  function paintUI() {
    const has = !!pdfDoc;
    const pgBoxes = boxes.filter((b) => b.pageNum === currentPage);
    $("#pr-empty").hidden = has;
    $("#pr-stage-wrap").hidden = !has;
    $("#pr-open").disabled = busy;
    $("#pr-prev").disabled = !has || currentPage <= 1 || busy;
    $("#pr-next").disabled = !has || currentPage >= pageCount || busy;
    $("#pr-undo").disabled = !pgBoxes.length || busy;
    $("#pr-copy-all").disabled = !pgBoxes.length || pageCount < 2 || busy;
    $("#pr-clr-page").disabled = !pgBoxes.length || busy;
    $("#pr-run").disabled = !has || !boxes.length || busy;
    $("#pr-dl").disabled = !lastBlob || busy;
    $("#pr-send").disabled = !lastBlob || busy;
    $("#pr-clear").disabled = !has || busy;

    $("#pr-stat-pages").textContent = has ? `${currentPage} / ${pageCount}` : "0 / 0";
    $("#pr-stat-pg-boxes").textContent = String(pgBoxes.length);
    $("#pr-stat-total-boxes").textContent = String(boxes.length);
    $("#pr-stat-out").textContent = lastBlob ? formatSize(lastBlob.size) : (has ? "Ready" : "—");
    $("#pr-page-pill").textContent = has ? `Page ${currentPage} of ${pageCount}` : "Page 0 / 0";

    for (const c of document.querySelectorAll("#pr-styles .chip")) c.classList.toggle("on", c.dataset.v === styleMode);

    const list = $("#pr-box-list");
    if (pgBoxes.length) {
      list.replaceChildren(...pgBoxes.map((b, idx) => el("div", { class: "qrow done", style: { gridTemplateColumns: "auto 1fr auto", padding: "6px 8px" } }, [
        el("span", { class: "pill" }, b.style === "blur" ? "Blur" : (b.style === "white" ? "White" : "Black")),
        el("span", { class: "name", style: { fontSize: "12px" } }, `Mask #${idx + 1} (${Math.round(b.wNorm * 100)}% × ${Math.round(b.hNorm * 100)}%)`),
        el("button", {
          class: "icon-btn", type: "button", style: { width: "26px", height: "26px" }, title: "Delete mask",
          onclick: () => { boxes = boxes.filter((x) => x.id !== b.id); paintOverlayBoxes(null); paintUI(); },
        }, "×"),
      ])));
    } else {
      list.replaceChildren(el("div", { class: "hint", style: { margin: 0, padding: "6px 4px" } }, has ? "Drag on the page preview to add a redaction mask." : "No PDF loaded."));
    }
  }

  function initDrawOverlay() {
    const ov = $("#pr-overlay");
    if (!ov) return;
    let dragging = false;
    let sx = 0, sy = 0, cx = 0, cy = 0;

    const ptFromEvent = (e) => {
      const r = ov.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(ov.width, ((e.clientX - r.left) / Math.max(1, r.width)) * ov.width)),
        y: Math.max(0, Math.min(ov.height, ((e.clientY - r.top) / Math.max(1, r.height)) * ov.height)),
      };
    };

    ov.addEventListener("pointerdown", (e) => {
      if (!pdfDoc || busy) return;
      dragging = true;
      ov.setPointerCapture(e.pointerId);
      const p = ptFromEvent(e);
      sx = cx = p.x; sy = cy = p.y;
      paintOverlayBoxes({ x: sx, y: sy, w: 0, h: 0 });
    });

    ov.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const p = ptFromEvent(e);
      cx = p.x; cy = p.y;
      paintOverlayBoxes({ x: Math.min(sx, cx), y: Math.min(sy, cy), w: Math.abs(cx - sx), h: Math.abs(cy - sy) });
    });

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      const rx = Math.min(sx, cx), ry = Math.min(sy, cy);
      const rw = Math.abs(cx - sx), rh = Math.abs(cy - sy);
      if (rw >= 6 && rh >= 6 && ov.width > 0 && ov.height > 0) {
        boxes.push({
          id: nextBoxId++,
          pageNum: currentPage,
          xNorm: rx / ov.width,
          yNorm: ry / ov.height,
          wNorm: rw / ov.width,
          hNorm: rh / ov.height,
          style: styleMode,
        });
      }
      paintOverlayBoxes(null);
      paintUI();
    };
    ov.addEventListener("pointerup", finish);
    ov.addEventListener("pointercancel", finish);
  }

  MF.tool("pdf-redact", {
    mount() {
      const browse = async () => loadPdfFiles(await MF.pickFiles({ accept: "application/pdf,.pdf", multiple: false }));
      $("#pr-open").addEventListener("click", browse);
      $("#pr-open2").addEventListener("click", browse);
      $("#pr-prev").addEventListener("click", () => { if (currentPage > 1) { currentPage--; renderCurrentPage(); } });
      $("#pr-next").addEventListener("click", () => { if (currentPage < pageCount) { currentPage++; renderCurrentPage(); } });
      $("#pr-undo").addEventListener("click", () => {
        for (let i = boxes.length - 1; i >= 0; i--) {
          if (boxes[i].pageNum === currentPage) { boxes.splice(i, 1); break; }
        }
        paintOverlayBoxes(null); paintUI();
      });
      $("#pr-clr-page").addEventListener("click", () => {
        boxes = boxes.filter((b) => b.pageNum !== currentPage);
        paintOverlayBoxes(null); paintUI();
      });
      $("#pr-copy-all").addEventListener("click", () => {
        const cur = boxes.filter((b) => b.pageNum === currentPage);
        if (!cur.length || pageCount < 2) return;
        for (let p = 1; p <= pageCount; p++) {
          if (p === currentPage) continue;
          for (const b of cur) boxes.push({ ...b, id: nextBoxId++, pageNum: p });
        }
        paintUI();
        toast(`Copied ${cur.length} mask${cur.length === 1 ? "" : "s"} to all ${pageCount} pages.`, "ok");
      });
      $("#pr-run").addEventListener("click", applyRedaction);
      $("#pr-dl").addEventListener("click", () => { if (lastBlob) MF.download(lastBlob, lastName); });
      $("#pr-send").addEventListener("click", () => { if (lastBlob) MF.pickSendTarget("pdf", [{ blob: lastBlob, name: lastName }], "Sent"); });
      $("#pr-clear").addEventListener("click", clearAll);
      $("#pr-flatten").addEventListener("change", (e) => { flattenAll = e.target.checked; });

      const stHost = $("#pr-styles");
      for (const s of STYLES) {
        stHost.append(el("button", {
          class: "chip", type: "button", "data-v": s.id,
          onclick: () => { styleMode = s.id; paintUI(); },
        }, s.label));
      }

      job = MF.createJob({
        anchor: "#pr-run",
        status: "#pr-status",
        onStop: () => setStatus("Stopping PDF redaction…"),
      });

      initDrawOverlay();
      MF.dropZone($("#pr-drop"), loadPdfFiles);
      paintUI();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#pr-open").click(); }
      else if (e.key === "ArrowLeft" && pdfDoc && currentPage > 1) { currentPage--; renderCurrentPage(); }
      else if (e.key === "ArrowRight" && pdfDoc && currentPage < pageCount) { currentPage++; renderCurrentPage(); }
    },
  });

  MF.registerReceiver("pdf-redact", "pdf", (files) => loadPdfFiles(files));
})();
