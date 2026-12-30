/* ID Card / Aadhaar & PAN Front-Back A4 Print Sheet Maker:
   Place front & back photos (or page 1 of a PDF) at exact CR80 / pocket / large physical dimensions
   on A4 (210x297mm) or 4x6 inch 300-DPI sheets with cut marks and print-ready PDF/PNG/JPG export. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const DPI = 300;
  const mmToPx = (mm) => Math.round((mm / 25.4) * DPI);
  const mmToPt = (mm) => (mm / 25.4) * 72;

  const CARD_SIZES = [
    { id: "cr80", label: "CR80 Aadhaar/PAN (85.6×54mm)", short: "85.6×54mm", wMm: 85.6, hMm: 54 },
    { id: "pocket", label: "Pocket Card (90×58mm)", short: "90×58mm", wMm: 90, hMm: 58 },
    { id: "large", label: "Large Print (100×65mm)", short: "100×65mm", wMm: 100, hMm: 65 },
  ];

  const LAYOUTS = [
    { id: "side-1", label: "1 Pair (Side by Side)", paperId: "a4", mode: "row", pairs: 1 },
    { id: "stack-1", label: "1 Pair (Stacked)", paperId: "a4", mode: "col", pairs: 1 },
    { id: "pairs-2", label: "2 Pairs (A4)", paperId: "a4", mode: "row", pairs: 2 },
    { id: "pairs-4", label: "4 Pairs (A4 Max)", paperId: "a4", mode: "row", pairs: 4 },
    { id: "photo-4x6", label: "4×6 Paper (Stacked)", paperId: "4x6", mode: "col", pairs: 1 },
  ];

  const PAPERS = {
    a4: { id: "a4", label: "A4 (210×297mm)", wMm: 210, hMm: 297 },
    "4x6": { id: "4x6", label: "4×6 Photo Paper", wMm: 101.6, hMm: 152.4 },
  };

  const GAPS = [6, 10, 14];
  const DEFAULT_SETTINGS = {
    cardSize: "cr80",
    layout: "side-1",
    gapMm: 8,
    fit: "contain", // contain preserves edges/QR; cover fills edge-to-edge
    scanClean: false,
    border: true,
    cutLines: true,
    labels: false,
  };

  const sides = {
    front: { file: null, img: null, url: null, w: 0, h: 0, rot: 0 },
    back: { file: null, img: null, url: null, w: 0, h: 0, rot: 0 },
  };

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("id_card_sheet", {}));
  const saveSettings = () => MF.store.set("id_card_sheet", settings);

  function getSpec() {
    const card = CARD_SIZES.find((c) => c.id === settings.cardSize) || CARD_SIZES[0];
    const layout = LAYOUTS.find((l) => l.id === settings.layout) || LAYOUTS[0];
    const paper = PAPERS[layout.paperId] || PAPERS.a4;
    const gapMm = Number(settings.gapMm) || 8;
    const marginMm = layout.paperId === "4x6" ? 5 : 10;

    const sheetW = mmToPx(paper.wMm);
    const sheetH = mmToPx(paper.hMm);
    let cardW = mmToPx(card.wMm);
    let cardH = mmToPx(card.hMm);
    const gapPx = mmToPx(gapMm);
    const marginPx = mmToPx(marginMm);

    const hasBack = !!sides.back.img;
    const hasFront = !!sides.front.img;
    const slotsPerPair = layout.mode === "col" ? 2 : (hasFront && hasBack ? 2 : (hasBack && !hasFront ? 1 : 2));

    let cols = layout.mode === "row" ? (slotsPerPair === 2 ? 2 : 1) : 1;
    // Ensure side-by-side pairs fit horizontally on paper
    const availW = sheetW - marginPx * 2;
    const availH = sheetH - marginPx * 2;
    if (cols === 2 && cardW * 2 + gapPx > availW) {
      const ratio = (availW - gapPx) / (cardW * 2);
      cardW = Math.floor(cardW * ratio);
      cardH = Math.floor(cardH * ratio);
    }

    const rowHeight = layout.mode === "col" ? (cardH * 2 + gapPx) : cardH;
    const maxPairsFit = Math.max(1, Math.floor((availH + gapPx) / (rowHeight + gapPx)));
    const pairs = Math.min(layout.pairs, maxPairsFit);

    return { card, layout, paper, sheetW, sheetH, cardW, cardH, gapPx, marginPx, cols, pairs, slotsPerPair };
  }

  function drawSideIntoRect(ctx, side, rx, ry, rw, rh, scale) {
    if (!side || !side.img) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(rx, ry, rw, rh);

    if (settings.scanClean) {
      ctx.filter = "contrast(1.18) brightness(1.06) saturate(1.06)";
    }

    const rotDeg = ((side.rot % 360) + 360) % 360;
    const swapped = rotDeg === 90 || rotDeg === 270;
    const effW = swapped ? side.h : side.w;
    const effH = swapped ? side.w : side.h;
    const pad = settings.fit === "contain" ? Math.round(2 * scale) : 0;
    const boxW = Math.max(1, rw - pad * 2);
    const boxH = Math.max(1, rh - pad * 2);

    const ratio = settings.fit === "cover"
      ? Math.max(boxW / effW, boxH / effH)
      : Math.min(boxW / effW, boxH / effH);

    const drawW = (swapped ? effH : effW) * ratio;
    const drawH = (swapped ? effW : effH) * ratio;

    ctx.translate(rx + rw / 2, ry + rh / 2);
    ctx.rotate((rotDeg * Math.PI) / 180);
    ctx.drawImage(side.img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  function renderSheetToCanvas(targetCanvas, scale = 1) {
    const S = getSpec();
    const w = Math.max(1, Math.round(S.sheetW * scale));
    const h = Math.max(1, Math.round(S.sheetH * scale));
    targetCanvas.width = w;
    targetCanvas.height = h;
    const ctx = targetCanvas.getContext("2d");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, w, h);

    const cardW = S.cardW * scale;
    const cardH = S.cardH * scale;
    const gap = S.gapPx * scale;
    const topPad = mmToPx(S.paper.id === "4x6" ? 7 : 14) * scale;

    const slots = [];
    for (let p = 0; p < S.pairs; p++) {
      if (S.layout.mode === "col") {
        const y0 = topPad + p * (cardH * 2 + gap * 2.2);
        const x0 = (w - cardW) / 2;
        if (sides.front.img) slots.push({ side: sides.front, tag: "FRONT", x: x0, y: y0 });
        if (sides.back.img) slots.push({ side: sides.back, tag: "BACK", x: x0, y: y0 + (sides.front.img ? cardH + gap : 0) });
      } else {
        const itemsInPair = [];
        if (sides.front.img) itemsInPair.push({ side: sides.front, tag: "FRONT" });
        if (sides.back.img) itemsInPair.push({ side: sides.back, tag: "BACK" });
        if (!itemsInPair.length) continue;

        const rowW = itemsInPair.length * cardW + Math.max(0, itemsInPair.length - 1) * gap;
        const startX = (w - rowW) / 2;
        const startY = topPad + p * (cardH + gap * 1.45);
        itemsInPair.forEach((it, idx) => {
          slots.push({ side: it.side, tag: it.tag, x: startX + idx * (cardW + gap), y: startY });
        });
      }
    }

    for (const slot of slots) {
      drawSideIntoRect(ctx, slot.side, slot.x, slot.y, cardW, cardH, scale);

      if (settings.border) {
        ctx.save();
        ctx.strokeStyle = "#1E293B";
        ctx.lineWidth = Math.max(1, 2.2 * scale);
        ctx.strokeRect(slot.x, slot.y, cardW, cardH);
        ctx.restore();
      }

      if (settings.cutLines) {
        ctx.save();
        ctx.strokeStyle = "#94A3B8";
        ctx.lineWidth = Math.max(1, 1.5 * scale);
        ctx.setLineDash([Math.max(4, 10 * scale), Math.max(4, 8 * scale)]);
        const pad = Math.min(gap * 0.38, mmToPx(3) * scale);
        ctx.strokeRect(slot.x - pad, slot.y - pad, cardW + pad * 2, cardH + pad * 2);
        ctx.restore();
      }

      if (settings.labels) {
        ctx.save();
        ctx.fillStyle = "#475569";
        ctx.font = `700 ${Math.max(9, Math.round(28 * scale))}px system-ui, sans-serif`;
        ctx.fillText(slot.tag, slot.x, Math.max(12 * scale, slot.y - 6 * scale));
        ctx.restore();
      }
    }
    return S;
  }

  async function decodeSourceFile(file) {
    if (MF.isPdf(file) && window.pdfjsLib) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
      const page = await pdf.getPage(1);
      const vp = page.getViewport({ scale: 3.0 });
      const cvs = document.createElement("canvas");
      cvs.width = Math.round(vp.width);
      cvs.height = Math.round(vp.height);
      await page.render({ canvasContext: cvs.getContext("2d"), viewport: vp }).promise;
      const blob = await new Promise((res) => cvs.toBlob(res, "image/png"));
      cvs.width = 0; cvs.height = 0;
      const url = URL.createObjectURL(blob);
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ img, w: img.naturalWidth || img.width, h: img.naturalHeight || img.height, url });
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not render PDF page from ${file.name}`)); };
        img.src = url;
      });
    }
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, w: img.naturalWidth || img.width, h: img.naturalHeight || img.height, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not open ${file.name}`)); };
      img.src = url;
    });
  }

  async function loadSide(which, file) {
    if (!file) return;
    if (!MF.isImage(file) && !MF.isPdf(file)) {
      toast("Please choose JPG, PNG, WEBP, or PDF for ID card.", "err");
      return;
    }
    try {
      const d = await decodeSourceFile(file);
      const s = sides[which];
      if (s.url) URL.revokeObjectURL(s.url);
      s.file = file;
      s.img = d.img;
      s.url = d.url;
      s.w = d.w;
      s.h = d.h;
      s.rot = 0;
      paintAll();
      setStatus(`Loaded ${which.toUpperCase()} (${file.name}, ${d.w}×${d.h}px). Sheet ready!`);
      toast(`${which === "front" ? "Front" : "Back"} card loaded!`, "ok");
    } catch (err) {
      toast(err.message || "Could not load ID card image.", "err");
    }
  }

  async function handleIncomingFiles(files) {
    const list = Array.from(files || []).filter((f) => MF.isImage(f) || MF.isPdf(f));
    if (!list.length) { toast("Drop an ID image (JPG/PNG/WEBP) or e-ID PDF.", "err"); return; }
    if (list.length >= 2) {
      await loadSide("front", list[0]);
      await loadSide("back", list[1]);
    } else if (!sides.front.img) {
      await loadSide("front", list[0]);
    } else if (!sides.back.img) {
      await loadSide("back", list[0]);
    } else {
      await loadSide("front", list[0]);
    }
  }

  function clearSide(which) {
    const s = sides[which];
    if (s.url) URL.revokeObjectURL(s.url);
    s.file = null; s.img = null; s.url = null; s.w = 0; s.h = 0; s.rot = 0;
    paintAll();
  }

  function swapSides() {
    if (!sides.front.img && !sides.back.img) return;
    const tmp = Object.assign({}, sides.front);
    sides.front = Object.assign({}, sides.back);
    sides.back = tmp;
    paintAll();
    setStatus("Swapped Front and Back cards.");
  }

  async function exportImage(fmt) {
    if (!sides.front.img && !sides.back.img) return;
    setStatus(`Rendering full 300 DPI ${fmt.toUpperCase()} ID sheet…`);
    const canvas = document.createElement("canvas");
    const S = renderSheetToCanvas(canvas, 1);
    const mime = fmt === "png" ? "image/png" : "image/jpeg";
    const blob = await new Promise((res) => canvas.toBlob(res, mime, fmt === "jpg" ? 0.95 : undefined));
    canvas.width = 0; canvas.height = 0;
    const stem = MF.stem((sides.front.file || sides.back.file).name);
    const name = `${stem}_id_sheet_${S.paper.id}_${S.pairs}x.${fmt}`;
    MF.download(blob, name);
    MF.stats.record(1, 0);
    setStatus(`Saved ${name} (${formatSize(blob.size)}). Print at 100% / Actual Size.`);
    toast(`Downloaded ${name}!`, "ok");
  }

  async function exportPdf() {
    if (!sides.front.img && !sides.back.img) return;
    setStatus("Building exact physical-size print PDF…");
    const canvas = document.createElement("canvas");
    const S = renderSheetToCanvas(canvas, 1);
    const jpgBlob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.95));
    canvas.width = 0; canvas.height = 0;

    const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
    const doc = await PDFLib.PDFDocument.create();
    const pageW = mmToPt(S.paper.wMm);
    const pageH = mmToPt(S.paper.hMm);
    const page = doc.addPage([pageW, pageH]);
    const embedded = await doc.embedJpg(jpgBytes);
    page.drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
    const pdfBytes = await doc.save();

    const stem = MF.stem((sides.front.file || sides.back.file).name);
    const name = `${stem}_id_sheet_${S.paper.id}_${S.pairs}x_print.pdf`;
    MF.download(new Blob([pdfBytes], { type: "application/pdf" }), name);
    MF.stats.record(1, 0);
    setStatus(`Saved ${name} (${formatSize(pdfBytes.byteLength)}) — print at 100% / Actual Size.`);
    toast(`Print-ready ${S.paper.id.toUpperCase()} ID PDF saved!`, "ok");
  }

  function resetAll() {
    clearSide("front");
    clearSide("back");
    const c = $("#id-canvas");
    if (c) { c.width = 0; c.height = 0; }
    setStatus("Ready. Upload Front & Back ID photos (Aadhaar, PAN, Voter ID, DL) to generate an A4 print sheet.");
  }

  function paintSlot(which) {
    const s = sides[which];
    const thumb = $(`#id-${which}-thumb`);
    const nameEl = $(`#id-${which}-name`);
    const rotBtn = $(`#id-${which}-rot`);
    const clrBtn = $(`#id-${which}-clr`);
    if (thumb) {
      if (s.url) {
        thumb.replaceChildren(el("img", { src: s.url, alt: which, style: { transform: `rotate(${s.rot}deg)` } }));
      } else {
        thumb.replaceChildren(el("span", { class: "hint", style: { margin: 0, fontSize: "11.5px" } }, which === "front" ? "Drop Front" : "Drop Back"));
      }
    }
    if (nameEl) nameEl.textContent = s.file ? `${s.file.name} (${s.rot}°)` : (which === "front" ? "No front side selected" : "Optional back side");
    if (rotBtn) rotBtn.disabled = !s.img;
    if (clrBtn) clrBtn.disabled = !s.img;
  }

  function paintAll() {
    const hasAny = !!(sides.front.img || sides.back.img);
    const hasBoth = !!(sides.front.img && sides.back.img);
    $("#id-empty").hidden = hasAny;
    $("#id-preview-wrap").hidden = !hasAny;
    $("#id-pdf").disabled = !hasAny;
    $("#id-png").disabled = !hasAny;
    $("#id-jpg").disabled = !hasAny;
    $("#id-clear").disabled = !hasAny;
    $("#id-swap").disabled = !hasBoth;

    paintSlot("front");
    paintSlot("back");

    const S = hasAny
      ? renderSheetToCanvas($("#id-canvas"), 0.28)
      : getSpec();

    $("#id-stat-size").textContent = S.card.short;
    $("#id-stat-paper").textContent = S.paper.id.toUpperCase();
    $("#id-stat-pairs").textContent = `${S.pairs} Set${S.pairs === 1 ? "" : "s"}`;
    $("#id-stat-res").textContent = `${S.sheetW}×${S.sheetH}`;

    for (const c of document.querySelectorAll("#id-card-sizes .chip")) c.classList.toggle("on", c.dataset.v === settings.cardSize);
    for (const c of document.querySelectorAll("#id-layouts .chip")) c.classList.toggle("on", c.dataset.v === settings.layout);
    for (const c of document.querySelectorAll("#id-fits .chip")) c.classList.toggle("on", c.dataset.v === settings.fit);
    for (const c of document.querySelectorAll("#id-gaps .chip")) c.classList.toggle("on", Number(c.dataset.v) === Number(settings.gapMm));

    $("#id-scan").checked = !!settings.scanClean;
    $("#id-border").checked = !!settings.border;
    $("#id-cut").checked = !!settings.cutLines;
    $("#id-labels").checked = !!settings.labels;

    const loadedSides = [sides.front.img ? "Front" : "", sides.back.img ? "Back" : ""].filter(Boolean).join(" + ");
    $("#id-info").textContent = hasAny
      ? `${loadedSides} · ${S.pairs} pair${S.pairs === 1 ? "" : "s"} @ ${S.card.short} on ${S.paper.label} (300 DPI)`
      : `Upload Front & Back ID card photos (${S.card.label})`;
  }

  const setStatus = (m) => { const n = $("#id-status"); if (n) n.textContent = m; };

  MF.tool("id-card-sheet", {
    mount() {
      const pick = async (which) => {
        const files = await MF.pickFiles({ accept: "image/*,.pdf", multiple: which === "both" });
        if (!files.length) return;
        if (which === "both") await handleIncomingFiles(files);
        else await loadSide(which, files[0]);
      };

      $("#id-front-pick").addEventListener("click", () => pick("front"));
      $("#id-back-pick").addEventListener("click", () => pick("back"));
      $("#id-open2").addEventListener("click", () => pick("both"));
      $("#id-front-rot").addEventListener("click", () => { sides.front.rot = (sides.front.rot + 90) % 360; paintAll(); });
      $("#id-back-rot").addEventListener("click", () => { sides.back.rot = (sides.back.rot + 90) % 360; paintAll(); });
      $("#id-front-clr").addEventListener("click", () => clearSide("front"));
      $("#id-back-clr").addEventListener("click", () => clearSide("back"));
      $("#id-swap").addEventListener("click", swapSides);
      $("#id-clear").addEventListener("click", resetAll);
      $("#id-pdf").addEventListener("click", exportPdf);
      $("#id-png").addEventListener("click", () => exportImage("png"));
      $("#id-jpg").addEventListener("click", () => exportImage("jpg"));

      const szHost = $("#id-card-sizes");
      for (const cs of CARD_SIZES) {
        szHost.append(el("button", {
          class: "chip", type: "button", "data-v": cs.id,
          onclick: () => { settings.cardSize = cs.id; saveSettings(); paintAll(); },
        }, cs.label));
      }

      const layHost = $("#id-layouts");
      for (const ly of LAYOUTS) {
        layHost.append(el("button", {
          class: "chip", type: "button", "data-v": ly.id,
          onclick: () => { settings.layout = ly.id; saveSettings(); paintAll(); },
        }, ly.label));
      }

      const fitHost = $("#id-fits");
      for (const f of [{ id: "contain", label: "Full Card (No Crop)" }, { id: "cover", label: "Fill Frame (Crop)" }]) {
        fitHost.append(el("button", {
          class: "chip", type: "button", "data-v": f.id,
          onclick: () => { settings.fit = f.id; saveSettings(); paintAll(); },
        }, f.label));
      }

      const gpHost = $("#id-gaps");
      for (const g of GAPS) {
        gpHost.append(el("button", {
          class: "chip", type: "button", "data-v": String(g),
          onclick: () => { settings.gapMm = g; saveSettings(); paintAll(); },
        }, `${g} mm`));
      }

      $("#id-scan").addEventListener("change", (e) => { settings.scanClean = e.target.checked; saveSettings(); paintAll(); });
      $("#id-border").addEventListener("change", (e) => { settings.border = e.target.checked; saveSettings(); paintAll(); });
      $("#id-cut").addEventListener("change", (e) => { settings.cutLines = e.target.checked; saveSettings(); paintAll(); });
      $("#id-labels").addEventListener("change", (e) => { settings.labels = e.target.checked; saveSettings(); paintAll(); });

      const pSlot = el("div");
      const idPanel = $('.page[data-page="id-card-sheet"] .tool-body > .panel.glass');
      if (idPanel) idPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "id-card-sheet",
        getData: () => ({ cardSize: settings.cardSize, layout: settings.layout, gapMm: settings.gapMm, fit: settings.fit, scanClean: settings.scanClean, border: settings.border, cutLines: settings.cutLines, labels: settings.labels }),
        applyData: (d) => { Object.assign(settings, d); saveSettings(); paintAll(); },
      });

      MF.dropZone($("#id-drop"), handleIncomingFiles);
      MF.dropZone($("#id-front-slot"), (f) => f[0] && loadSide("front", f[0]));
      MF.dropZone($("#id-back-slot"), (f) => f[0] && loadSide("back", f[0]));
      paintAll();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#id-open2").click(); }
    },
  });

  MF.registerReceiver("id-card-sheet", "both", (files) => handleIncomingFiles(files));
})();
