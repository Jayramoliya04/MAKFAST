/* PDF Text Extractor: extract, search, copy & export clean text (.txt, .md, .json)
   from any local PDF using pdf.js — 100% offline in browser. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";

  const FORMAT_MODES = [
    { id: "layout", label: "Keep Lines" },
    { id: "reflow", label: "Clean Paragraphs" },
  ];
  const OCR_LANGS = [
    { id: "eng", label: "English" },
    { id: "hin", label: "Hindi" },
    { id: "eng+hin", label: "Eng + Hindi" },
  ];
  const DEFAULT_SETTINGS = { mode: "layout", headers: true, proseFont: false, ocrLang: "eng" };

  let pdfDoc = null;
  let pdfName = "";
  let pdfSize = 0;
  let pdfFile = null;
  let pageCount = 0;
  let pageTexts = []; // [{page: 1, text: "...", words: N, chars: N}]
  let selectedView = "all"; // "all" | pageNumber (1-based)
  let customRange = "";
  let busy = false;
  let matchCursor = 0;
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("pdf_text", {}));
  const saveSettings = () => MF.store.set("pdf_text", settings);

  function parseRange(expr, maxPages) {
    const raw = (expr || "").trim();
    if (!raw) return Array.from({ length: maxPages }, (_, i) => i + 1);
    const out = [];
    const seen = new Set();
    for (const seg of raw.split(",")) {
      const part = seg.trim();
      if (!part) continue;
      if (part.includes("-")) {
        const [aStr, bStr] = part.split("-").map((s) => s.trim());
        const a = Number(aStr), b = Number(bStr);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > maxPages || a > b) {
          throw new Error(`Invalid range "${part}" (valid: 1-${maxPages})`);
        }
        for (let p = a; p <= b; p++) if (!seen.has(p)) { seen.add(p); out.push(p); }
      } else {
        const p = Number(part);
        if (!Number.isInteger(p) || p < 1 || p > maxPages) {
          throw new Error(`Invalid page "${part}" (valid: 1-${maxPages})`);
        }
        if (!seen.has(p)) { seen.add(p); out.push(p); }
      }
    }
    return out.length ? out : Array.from({ length: maxPages }, (_, i) => i + 1);
  }

  function promptPassword(filename, message) {
    return new Promise((resolve) => {
      const input = el("input", { class: "field", type: "password", placeholder: "Enter PDF password", autocomplete: "off" });
      const errEl = el("p", { class: "hint", style: { color: "var(--danger)", marginTop: "8px" } }, message || "");
      let close = null;
      const done = (val) => { if (close) close(); resolve(val); };
      const body = el("div", {}, [
        el("p", { class: "hint", style: { margin: "0 0 10px" } }, `Enter password for ${filename} to extract text locally.`),
        input,
        errEl,
        el("div", { class: "row", style: { justifyContent: "flex-end", marginTop: "12px" } }, [
          el("button", { class: "btn ghost", type: "button", onclick: () => done(null) }, "Cancel"),
          el("button", { class: "btn primary", type: "button", onclick: () => done(input.value) }, "Unlock PDF"),
        ]),
      ]);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") done(input.value); });
      close = MF.modal("Password Protected PDF", body);
      setTimeout(() => input.focus(), 20);
    });
  }

  function reconstructPageText(textContent, mode) {
    const rawItems = (textContent && textContent.items) || [];
    if (!rawItems.length) return "";

    // Group runs into lines using Y baseline tolerance
    const lines = [];
    let curLine = null;
    for (const it of rawItems) {
      const str = it.str != null ? String(it.str) : "";
      if (!str && !it.hasEOL) continue;
      const tr = it.transform || [1, 0, 0, 1, 0, 0];
      const fontH = Math.max(6, Math.hypot(tr[2], tr[3]) || it.height || 10);
      const x = tr[4] || 0;
      const y = tr[5] || 0;

      if (!curLine || Math.abs(y - curLine.y) > Math.max(3.5, fontH * 0.45)) {
        curLine = { y, fontH, chunks: [] };
        lines.push(curLine);
      }
      if (str) curLine.chunks.push({ x, w: it.width || 0, str });
      if (it.hasEOL) curLine = null;
    }

    const lineStrings = lines.map((line) => {
      line.chunks.sort((a, b) => a.x - b.x);
      let s = "";
      let prevEnd = null;
      for (const ch of line.chunks) {
        if (prevEnd !== null && ch.x - prevEnd > Math.max(2, line.fontH * 0.18) && !s.endsWith(" ") && !ch.str.startsWith(" ")) {
          s += " ";
        }
        s += ch.str;
        prevEnd = ch.x + ch.w;
      }
      return { y: line.y, fontH: line.fontH, text: s.replace(/\s+$/g, "") };
    }).filter((l) => l.text.length > 0);

    if (!lineStrings.length) return "";
    if (mode !== "reflow") {
      return lineStrings.map((l) => l.text).join("\n");
    }

    // Reflow: join consecutive wrapped lines unless vertical gap is large or bullet/heading
    const out = [lineStrings[0].text];
    for (let i = 1; i < lineStrings.length; i++) {
      const prev = lineStrings[i - 1];
      const cur = lineStrings[i];
      const gap = Math.abs(prev.y - cur.y);
      const bigBreak = gap > Math.max(prev.fontH, cur.fontH) * 1.75;
      const bullet = /^(\u2022|-|\*|\d+[.)])\s+/.test(cur.text);
      if (bigBreak || bullet) {
        out.push("", cur.text);
      } else {
        const last = out[out.length - 1];
        if (last.endsWith("-") && !last.endsWith("--")) out[out.length - 1] = last.slice(0, -1) + cur.text;
        else out[out.length - 1] = last + (last ? " " : "") + cur.text;
      }
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  async function extractAllPages() {
    if (!pdfDoc) return;
    busy = true;
    pageTexts = [];
    renderControls();

    let totalChars = 0;
    for (let p = 1; p <= pageCount; p++) {
      $("#te-bar").style.width = `${Math.round((p / pageCount) * 100)}%`;
      $("#te-status").textContent = `Extracting text: page ${p} / ${pageCount}…`;
      const page = await pdfDoc.getPage(p);
      const tc = await page.getTextContent();
      const layoutText = reconstructPageText(tc, "layout");
      const reflowText = reconstructPageText(tc, "reflow");
      const words = layoutText.trim() ? layoutText.trim().split(/\s+/).length : 0;
      totalChars += layoutText.length;
      pageTexts.push({ page: p, layoutText, reflowText, words, chars: layoutText.length });
    }

    busy = false;
    $("#te-bar").style.width = "100%";
    $("#te-status").textContent = `Extracted text from ${pageCount} page${pageCount === 1 ? "" : "s"}.`;
    $("#te-scan-warn").hidden = totalChars > 0;
    renderAll();
    if (totalChars > 0) {
      MF.stats.record(1, 0);
      toast(`Extracted ${totalChars.toLocaleString()} characters from ${pdfName}!`, "ok");
    } else {
      toast("No embedded text found — click Run OCR for scanned PDFs.", "info");
    }
  }

  let tessLoader = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!tessLoader) {
      tessLoader = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
        s.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error("Tesseract OCR failed to load."));
        s.onerror = () => { tessLoader = null; reject(new Error("Could not download OCR engine (check internet on first run).")); };
        document.head.appendChild(s);
      });
    }
    return tessLoader;
  }

  async function runOcrPages() {
    if (!pdfDoc || busy) return;
    let targetPages;
    try {
      targetPages = parseRange(customRange, pageCount);
    } catch (err) {
      toast(err.message, "err");
      return;
    }

    busy = true;
    if (job) job.start();
    renderControls();
    let worker = null;

    try {
      $("#te-bar").style.width = "5%";
      $("#te-status").textContent = "Loading Tesseract OCR engine & language data (cached after first use)…";
      const Tesseract = await loadTesseract();
      let curIdx = 0;
      worker = await Tesseract.createWorker(settings.ocrLang || "eng", 1, {
        logger: (m) => {
          if (!m) return;
          if (m.status === "recognizing text" && typeof m.progress === "number") {
            const overall = Math.round(((curIdx + m.progress) / targetPages.length) * 100);
            $("#te-bar").style.width = `${Math.max(8, overall)}%`;
            $("#te-status").textContent = `OCR page ${targetPages[curIdx]} (${curIdx + 1}/${targetPages.length}): ${Math.round(m.progress * 100)}%`;
          } else if (m.status) {
            $("#te-status").textContent = `OCR: ${m.status}…`;
          }
        },
      });

      const byPage = new Map(pageTexts.map((x) => [x.page, x]));
      let totalChars = 0;

      for (let i = 0; i < targetPages.length; i++) {
        if (job && !(await job.checkpoint())) break;
        curIdx = i;
        const pNum = targetPages[i];
        const page = await pdfDoc.getPage(pNum);
        const vp = page.getViewport({ scale: 200 / 72 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.ceil(vp.width));
        canvas.height = Math.max(1, Math.ceil(vp.height));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        const { data } = await worker.recognize(canvas);
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup && page.cleanup();

        const rawTxt = (data && data.text ? data.text : "").trim();
        const words = rawTxt ? rawTxt.split(/\s+/).length : 0;
        totalChars += rawTxt.length;
        byPage.set(pNum, {
          page: pNum,
          layoutText: rawTxt,
          reflowText: rawTxt.replace(/\n{3,}/g, "\n\n"),
          words,
          chars: rawTxt.length,
        });
      }

      pageTexts = Array.from(byPage.values()).sort((a, b) => a.page - b.page);
      if (job && job.isStopped()) {
        $("#te-status").textContent = `OCR stopped (${totalChars.toLocaleString()} chars extracted so far).`;
        toast("OCR stopped.", "info");
        return;
      }
      $("#te-bar").style.width = "100%";
      $("#te-scan-warn").hidden = totalChars > 0;
      $("#te-status").textContent = `OCR complete across ${targetPages.length} page${targetPages.length === 1 ? "" : "s"} (${totalChars.toLocaleString()} chars).`;
      if (totalChars > 0) {
        MF.stats.record(1, 0);
        toast(`OCR extracted ${totalChars.toLocaleString()} characters!`, "ok");
      } else {
        toast("OCR finished but no readable text was detected.", "info");
      }
    } catch (err) {
      console.error(err);
      $("#te-status").textContent = `OCR failed: ${err.message || err}`;
      toast(err.message || "OCR failed.", "err");
    } finally {
      if (job) job.finish();
      if (worker) { try { await worker.terminate(); } catch (e) {} }
      busy = false;
      renderAll();
    }
  }

  function getActivePages() {
    if (!pageTexts.length) return [];
    if (selectedView !== "all") {
      return pageTexts.filter((x) => x.page === Number(selectedView));
    }
    try {
      const nums = new Set(parseRange(customRange, pageCount));
      return pageTexts.filter((x) => nums.has(x.page));
    } catch (e) {
      return pageTexts;
    }
  }

  function buildOutputString(asMarkdown = false) {
    const list = getActivePages();
    if (!list.length) return "";
    const parts = list.map((p) => {
      const txt = settings.mode === "reflow" ? p.reflowText : p.layoutText;
      if (asMarkdown) return `## Page ${p.page}\n\n${txt || "_[No text on this page]_"}`;
      if (settings.headers && list.length > 1) return `--- Page ${p.page} ---\n${txt}`;
      return txt;
    });
    return parts.join("\n\n").trim();
  }

  async function openPdfFiles(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const file = Array.from(fileList).find(MF.isPdf);
    if (!file) { toast("Please choose a valid PDF file.", "err"); return; }

    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); }
    catch (e) { toast("Could not read PDF file.", "err"); return; }

    if (!new TextDecoder("latin1").decode(bytes.slice(0, 1024)).includes("%PDF")) {
      toast("This file does not look like a valid PDF.", "err");
      return;
    }

    let pwd;
    let promptMsg = "";
    let doc = null;
    while (true) {
      try {
        doc = await pdfjsLib.getDocument({ data: bytes.slice(), password: pwd, isEvalSupported: false }).promise;
        break;
      } catch (err) {
        if (err && err.name === "PasswordException") {
          pwd = await promptPassword(file.name, promptMsg);
          if (pwd === null) return;
          promptMsg = "Incorrect password. Please try again.";
          continue;
        }
        toast("Could not open PDF. It may be corrupted.", "err");
        return;
      }
    }

    if (pdfDoc) { try { pdfDoc.destroy(); } catch (e) {} }
    pdfDoc = doc;
    pdfFile = file;
    pdfName = file.name;
    pdfSize = file.size;
    pageCount = doc.numPages;
    selectedView = "all";
    customRange = "";
    if ($("#te-range")) $("#te-range").value = "";

    await extractAllPages();
  }

  function runFind(advance = 0) {
    const out = $("#te-output");
    const q = ($("#te-find")?.value || "").trim().toLowerCase();
    const badge = $("#te-find-count");
    if (!out || !badge) return;
    if (!q) { badge.textContent = ""; matchCursor = 0; return; }

    const text = out.value.toLowerCase();
    const hits = [];
    let pos = text.indexOf(q);
    while (pos !== -1) {
      hits.push(pos);
      pos = text.indexOf(q, pos + Math.max(1, q.length));
    }
    if (!hits.length) {
      badge.textContent = "0 matches";
      return;
    }
    if (advance) matchCursor = (matchCursor + advance + hits.length) % hits.length;
    else if (matchCursor >= hits.length) matchCursor = 0;
    badge.textContent = `${matchCursor + 1} / ${hits.length}`;
    if (advance !== 0) {
      const start = hits[matchCursor];
      out.focus();
      out.setSelectionRange(start, start + q.length);
    }
  }

  function renderControls() {
    const hasDoc = !!pdfDoc && !busy;
    $("#te-copy").disabled = !hasDoc || !pageTexts.length;
    $("#te-txt").disabled = !hasDoc || !pageTexts.length;
    $("#te-md").disabled = !hasDoc || !pageTexts.length;
    $("#te-json").disabled = !hasDoc || !pageTexts.length;
    $("#te-clear").disabled = busy || !pdfDoc;
    $("#te-range").disabled = !pdfDoc;
    $("#te-find").disabled = !pageTexts.length;
    $("#te-find-prev").disabled = !pageTexts.length;
    $("#te-find-next").disabled = !pageTexts.length;
    if ($("#te-ocr-run")) $("#te-ocr-run").disabled = !hasDoc;
    if ($("#te-ocr-banner-btn")) $("#te-ocr-banner-btn").disabled = !hasDoc;
  }

  function renderAll() {
    const empty = $("#te-empty");
    const split = $("#te-split");
    empty.hidden = !!pdfDoc;
    split.hidden = !pdfDoc;

    const text = buildOutputString(false);
    const out = $("#te-output");
    out.value = text;
    out.classList.toggle("prose", !!settings.proseFont);

    const active = getActivePages();
    const totalWords = active.reduce((s, p) => s + p.words, 0);
    const totalChars = text.length;

    $("#te-stat-pages").textContent = pdfDoc ? pageCount : 0;
    $("#te-stat-words").textContent = totalWords.toLocaleString();
    $("#te-stat-chars").textContent = totalChars.toLocaleString();
    $("#te-stat-size").textContent = formatSize(pdfSize);

    // Left page switcher
    const navHost = $("#te-pages");
    if (pdfDoc) {
      const allBtn = el("button", {
        class: "te-page-btn" + (selectedView === "all" ? " on" : ""),
        type: "button",
        onclick: () => { selectedView = "all"; renderAll(); },
      }, [el("span", {}, "All Pages"), el("small", {}, `${pageCount}p`)]);

      const pageBtns = pageTexts.map((p) => el("button", {
        class: "te-page-btn" + (selectedView === p.page ? " on" : ""),
        type: "button",
        onclick: () => { selectedView = p.page; renderAll(); },
      }, [el("span", {}, `Page ${p.page}`), el("small", {}, `${p.words}w`)]));
      navHost.replaceChildren(allBtn, ...pageBtns);
    } else {
      navHost.replaceChildren();
    }

    runFind(0);
    renderControls();
  }

  function paintChips() {
    $("#te-mode").replaceChildren(...FORMAT_MODES.map((m) => el("button", {
      class: "chip" + (settings.mode === m.id ? " on" : ""),
      type: "button",
      onclick: () => { settings.mode = m.id; saveSettings(); paintChips(); if (pdfDoc) renderAll(); },
    }, m.label)));
    if ($("#te-ocr-lang")) {
      $("#te-ocr-lang").replaceChildren(...OCR_LANGS.map((l) => el("button", {
        class: "chip" + (settings.ocrLang === l.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.ocrLang = l.id; saveSettings(); paintChips(); },
      }, l.label)));
    }
    $("#te-headers").checked = settings.headers !== false;
    $("#te-prose").checked = !!settings.proseFont;
  }

  function resetAll() {
    if (busy) return;
    if (pdfDoc) { try { pdfDoc.destroy(); } catch (e) {} }
    pdfDoc = null;
    pdfFile = null;
    pdfName = "";
    pdfSize = 0;
    pageCount = 0;
    pageTexts = [];
    selectedView = "all";
    customRange = "";
    matchCursor = 0;
    if ($("#te-range")) $("#te-range").value = "";
    if ($("#te-find")) $("#te-find").value = "";
    if ($("#te-find-count")) $("#te-find-count").textContent = "";
    $("#te-scan-warn").hidden = true;
    $("#te-bar").style.width = "0%";
    $("#te-status").textContent = "Ready. Open or drop a PDF to extract text.";
    renderAll();
  }

  MF.tool("pdf-text", {
    mount() {
      const browse = async () => {
        const files = await MF.pickFiles({ accept: ".pdf,application/pdf", multiple: false });
        openPdfFiles(files);
      };
      $("#te-open").addEventListener("click", browse);
      $("#te-open2").addEventListener("click", browse);
      $("#te-clear").addEventListener("click", resetAll);
      job = MF.createJob({ anchor: "#te-ocr-run", onStatus: (m) => { const n = $("#te-status"); if (n) n.textContent = m; } });

      $("#te-headers").addEventListener("change", () => {
        settings.headers = $("#te-headers").checked;
        saveSettings();
        if (pdfDoc) renderAll();
      });
      $("#te-prose").addEventListener("change", () => {
        settings.proseFont = $("#te-prose").checked;
        saveSettings();
        if (pdfDoc) renderAll();
      });

      $("#te-range").addEventListener("input", () => {
        customRange = $("#te-range").value;
        selectedView = "all";
        if (pdfDoc) {
          try {
            parseRange(customRange, pageCount);
            $("#te-status").textContent = customRange.trim() ? `Showing pages: ${customRange}` : `Showing all ${pageCount} pages`;
          } catch (err) {
            $("#te-status").textContent = err.message;
          }
          renderAll();
        }
      });

      $("#te-find").addEventListener("input", () => { matchCursor = 0; runFind(0); });
      $("#te-find").addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); runFind(e.shiftKey ? -1 : 1); }
      });
      $("#te-find-prev").addEventListener("click", () => runFind(-1));
      $("#te-find-next").addEventListener("click", () => runFind(1));

      $("#te-copy").addEventListener("click", async () => {
        const txt = $("#te-output").value;
        if (!txt) return;
        try {
          await navigator.clipboard.writeText(txt);
          toast("Copied extracted text to clipboard!", "ok");
        } catch (e) {
          $("#te-output").select();
          document.execCommand("copy");
          toast("Copied text to clipboard!", "ok");
        }
      });

      const stem = () => MF.stem(pdfName || "document");
      $("#te-txt").addEventListener("click", () => {
        const txt = buildOutputString(false);
        MF.download(new Blob([txt], { type: "text/plain;charset=utf-8" }), `${stem()}.txt`);
        toast(`Saved ${stem()}.txt`, "ok");
      });
      $("#te-md").addEventListener("click", () => {
        const md = buildOutputString(true);
        MF.download(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${stem()}.md`);
        toast(`Saved ${stem()}.md`, "ok");
      });
      $("#te-json").addEventListener("click", () => {
        const payload = {
          file: pdfName,
          pages: getActivePages().map((p) => ({
            page: p.page,
            words: p.words,
            text: settings.mode === "reflow" ? p.reflowText : p.layoutText,
          })),
        };
        MF.download(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" }), `${stem()}.json`);
        toast(`Saved ${stem()}.json`, "ok");
      });

      $("#te-send-img").addEventListener("click", () => {
        if (pdfFile) MF.sendTo("pdf-to-image", [pdfFile], "Loaded");
      });
      $("#te-send-extract").addEventListener("click", () => {
        if (pdfFile) MF.sendTo("extract-images", [pdfFile], "Loaded");
      });
      if ($("#te-ocr-run")) $("#te-ocr-run").addEventListener("click", runOcrPages);
      if ($("#te-ocr-banner-btn")) $("#te-ocr-banner-btn").addEventListener("click", runOcrPages);

      MF.dropZone($("#te-drop"), openPdfFiles);
      paintChips();
      renderAll();
    },
  });
  MF.registerReceiver("pdf-text", "pdf", openPdfFiles);
})();
