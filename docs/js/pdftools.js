/* PDF Tools: open one or more PDFs (merge), then rotate, reorder and delete
   pages with undo. Save as one PDF or split into parts (ZIP or separate files).
   pdf.js draws the thumbnails; pdf-lib builds the new PDF. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
  const SOURCE_COLORS = ["#A78BFA", "#22D3EE", "#34D399", "#FBBF24", "#F472B6", "#38BDF8", "#FB923C"];
  const THUMB_W = 150;

  let sources = [];       // {name, bytes, doc (pdf.js), lib (pdf-lib, lazy), color}
  let pages = [];         // {id, src, index, rot}
  let selected = new Set();
  let anchor = null;      // last clicked id (for shift-click ranges)
  let undo = [];
  let nextId = 1;
  let splitTo = MF.store.get("pdf-split-to", "zip");
  let observer = null;
  const thumbs = new Map(); // id -> tile element

  /* ---------------------------------------------------------------- open */
  async function openFiles(files, append) {
    if (!files || !files.length) return;
    const pdfs = files.filter(MF.isPdf);
    if (!pdfs.length) { toast("Please choose PDF files.", "err"); return; }
    if (!append) reset();
    pushUndo();
    let added = 0;
    for (const file of pdfs) {
      setStatus(`Opening ${file.name}…`);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await PDFLib.PDFDocument.load(bytes);
        const doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
        const s = sources.length;
        sources.push({ name: file.name, bytes, doc, lib: null, color: SOURCE_COLORS[s % SOURCE_COLORS.length] });
        for (let i = 0; i < doc.numPages; i++) pages.push({ id: nextId++, src: s, index: i, rot: 0 });
        added++;
      } catch (err) {
        if ((err && err.name === "PasswordException") || (err && /encrypt/i.test(err.message || ""))) {
          toast(`${file.name} is encrypted / password-protected and was skipped.`, "err");
        } else {
          toast(`Could not open ${file.name}. It may be damaged.`, "err");
        }
      }
    }
    if (!added) undo.pop();
    if (sources.length === 1 && !append) $("#p-name").value = MF.stem(sources[0].name) + "-edited.pdf";
    else if (sources.length > 1) $("#p-name").value = "merged.pdf";
    render();
    setStatus(added ? `${pages.length} pages from ${sources.length} file${sources.length > 1 ? "s" : ""}.` : "");
  }

  function reset() {
    for (const s of sources) s.doc.destroy();
    sources = []; pages = []; selected.clear(); anchor = null; undo = [];
    thumbs.clear();
  }

  /* ---------------------------------------------------------------- render */
  function render() {
    const grid = $("#p-pages");
    $("#p-empty").hidden = pages.length > 0;
    grid.hidden = pages.length === 0;
    // keep existing tiles (their thumbnails are already drawn), add new ones
    const frag = document.createDocumentFragment();
    pages.forEach((p, i) => {
      let tile = thumbs.get(p.id);
      if (!tile) { tile = makeTile(p); thumbs.set(p.id, tile); }
      tile.querySelector(".pnum").textContent = i + 1;
      tile.classList.toggle("sel", selected.has(p.id));
      const img = tile.querySelector(".thumb > canvas");
      if (img) img.style.transform = rotCss(p.rot);
      frag.append(tile);
    });
    for (const [id, tile] of thumbs) if (!pages.some((p) => p.id === id)) { thumbs.delete(id); }
    grid.replaceChildren(frag);
    paintFiles();
  }

  function makeTile(p) {
    const src = sources[p.src];
    const tile = el("div", { class: "ptile", draggable: "true", "data-id": p.id, tabindex: "0" }, [
      el("div", { class: "thumb" }),
      el("div", { class: "pfoot" }, [
        el("i", { class: "sdot", style: { "--c": src.color } }),
        el("b", { class: "pnum" }),
        el("span", { class: "src", title: src.name }, `${shortName(src.name)} · p${p.index + 1}`),
      ]),
    ]);
    tile.style.setProperty("--c", src.color);
    tile.addEventListener("click", (e) => clickTile(p.id, e));
    tile.addEventListener("dblclick", () => preview(p));
    tile.addEventListener("dragstart", (e) => dragStart(p.id, e));
    tile.addEventListener("dragend", dragEnd);
    tile.addEventListener("dragover", (e) => dragOver(p.id, e));
    tile.addEventListener("drop", (e) => dropOn(p.id, e));
    observer.observe(tile);
    return tile;
  }
  const shortName = (n) => (n.length > 16 ? n.slice(0, 14) + "…" : n);
  // sideways pages are scaled down so they still fit the portrait thumbnail box
  const rotCss = (rot) => `rotate(${rot}deg)` + (rot % 180 ? " scale(0.77)" : "");

  async function drawThumb(tile) {
    const p = pages.find((x) => x.id === Number(tile.dataset.id));
    if (!p || tile.dataset.drawn) return;
    tile.dataset.drawn = "1";
    try {
      const page = await sources[p.src].doc.getPage(p.index + 1);
      const base = page.getViewport({ scale: 1 });
      const scale = (THUMB_W * (window.devicePixelRatio || 1)) / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale });
      const canvas = el("canvas", { width: Math.ceil(vp.width), height: Math.ceil(vp.height) });
      await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
      canvas.style.width = Math.round(vp.width / (window.devicePixelRatio || 1)) + "px";
      canvas.style.transform = rotCss(p.rot);
      tile.querySelector(".thumb").replaceChildren(canvas);
    } catch (e) {
      tile.querySelector(".thumb").textContent = "?";
    }
  }

  function paintFiles() {
    const box = $("#p-files");
    box.innerHTML = "";
    if (!sources.length) { box.append(el("div", { style: { color: "var(--text-2)" } }, "No PDF open")); return; }
    box.append(el("div", { style: { color: "var(--text)", fontWeight: 700 } },
      `${pages.length} page${pages.length === 1 ? "" : "s"} · ${selected.size} selected`));
    sources.forEach((s, i) => {
      const count = pages.filter((p) => p.src === i).length;
      box.append(el("div", { title: s.name }, [el("i", { class: "sdot", style: { "--c": s.color } }), el("span", {}, `${s.name} (${count}/${s.doc.numPages})`)]));
    });
  }

  /* ---------------------------------------------------------------- select */
  function clickTile(id, e) {
    if (e.shiftKey && anchor != null) {
      const a = pages.findIndex((p) => p.id === anchor), b = pages.findIndex((p) => p.id === id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      if (!(e.ctrlKey || e.metaKey)) selected.clear();
      for (let i = lo; i <= hi; i++) selected.add(pages[i].id);
    } else {
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      anchor = id;
    }
    render();
  }

  /* ---------------------------------------------------------------- edit */
  function pushUndo() {
    undo.push({ pages: pages.map((p) => ({ ...p })), selected: new Set(selected), sources: sources.length });
    if (undo.length > 60) undo.shift();
  }
  function needSelection() {
    if (!selected.size) { toast("Select one or more pages first.", "info"); return false; }
    return true;
  }
  function act(kind) {
    if (!pages.length && kind !== "undo") return;
    const sel = () => pages.filter((p) => selected.has(p.id));
    const rest = () => pages.filter((p) => !selected.has(p.id));
    switch (kind) {
      case "rotl": case "rotr":
        if (!needSelection()) return;
        pushUndo();
        for (const p of sel()) p.rot = (p.rot + (kind === "rotr" ? 90 : 270)) % 360;
        break;
      case "delete": {
        if (!needSelection()) return;
        if (selected.size === pages.length) { toast("You can’t delete every page. Use Clear instead.", "info"); return; }
        pushUndo();
        const n = selected.size;
        pages = rest(); selected.clear();
        setStatus(`Deleted ${n} page${n > 1 ? "s" : ""}. Ctrl+Z to undo.`);
        break;
      }
      case "start": if (!needSelection()) return; pushUndo(); pages = [...sel(), ...rest()]; break;
      case "end": if (!needSelection()) return; pushUndo(); pages = [...rest(), ...sel()]; break;
      case "earlier": case "later": {
        if (!needSelection()) return;
        pushUndo();
        const step = kind === "earlier" ? -1 : 1;
        const order = pages.map((_, i) => i);
        const idx = step < 0 ? order : order.reverse();
        for (const i of idx) {
          const j = i + step;
          if (j < 0 || j >= pages.length) continue;
          if (selected.has(pages[i].id) && !selected.has(pages[j].id)) [pages[i], pages[j]] = [pages[j], pages[i]];
        }
        break;
      }
      case "all": pages.forEach((p) => selected.add(p.id)); break;
      case "none": selected.clear(); break;
      case "reverse": pushUndo(); pages.reverse(); break;
      case "undo": {
        const last = undo.pop();
        if (!last) { toast("Nothing to undo.", "info"); return; }
        if (last.sources < sources.length) { for (const s of sources.splice(last.sources)) s.doc.destroy(); }
        pages = last.pages; selected = last.selected;
        setStatus("Undone.");
        break;
      }
    }
    render();
  }

  /* ---------------------------------------------------------------- drag */
  let dragIds = null;
  function dragStart(id, e) {
    if (!selected.has(id)) { selected.clear(); selected.add(id); render(); }
    dragIds = new Set(selected);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", "pages");
    for (const pid of dragIds) thumbs.get(pid)?.classList.add("dragging");
  }
  function dragEnd() {
    dragIds = null;
    for (const t of thumbs.values()) t.classList.remove("dragging", "drag-before");
  }
  function dragOver(id, e) {
    if (!dragIds) return;
    e.preventDefault();
    for (const t of thumbs.values()) t.classList.remove("drag-before");
    thumbs.get(id)?.classList.add("drag-before");
  }
  function dropOn(id, e) {
    if (!dragIds) return;
    e.preventDefault();
    e.stopPropagation();
    if (dragIds.has(id)) { dragEnd(); return; }
    pushUndo();
    const moving = pages.filter((p) => dragIds.has(p.id));
    const others = pages.filter((p) => !dragIds.has(p.id));
    const at = others.findIndex((p) => p.id === id);
    pages = [...others.slice(0, at), ...moving, ...others.slice(at)];
    dragEnd();
    render();
  }

  /* ---------------------------------------------------------------- preview */
  async function preview(p) {
    const holder = el("div", { style: { display: "grid", placeItems: "center", minWidth: "min(70vw, 700px)" } }, "Rendering…");
    MF.modal(`Page ${pages.indexOf(p) + 1} · ${sources[p.src].name} p${p.index + 1}`, holder);
    const page = await sources[p.src].doc.getPage(p.index + 1);
    const base = page.getViewport({ scale: 1, rotation: (page.rotate + p.rot) % 360 });
    const scale = Math.min(window.innerWidth * 0.8 / base.width, window.innerHeight * 0.78 / base.height) * (window.devicePixelRatio || 1);
    const vp = page.getViewport({ scale, rotation: (page.rotate + p.rot) % 360 });
    const canvas = el("canvas", { width: Math.ceil(vp.width), height: Math.ceil(vp.height) });
    await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
    canvas.style.width = Math.round(vp.width / (window.devicePixelRatio || 1)) + "px";
    canvas.style.background = "#fff";
    canvas.style.borderRadius = "8px";
    holder.replaceChildren(canvas);
  }

  /* ---------------------------------------------------------------- build */
  async function libDoc(s) {
    const src = sources[s];
    if (!src.lib) src.lib = await PDFLib.PDFDocument.load(src.bytes);
    return src.lib;
  }
  async function build(list) {
    const out = await PDFLib.PDFDocument.create();
    for (const p of list) {
      const [copy] = await out.copyPages(await libDoc(p.src), [p.index]);
      if (p.rot) copy.setRotation(PDFLib.degrees((copy.getRotation().angle + p.rot) % 360));
      out.addPage(copy);
    }
    return new Blob([await out.save()], { type: "application/pdf" });
  }
  let busy = false;
  let splitJob = null;
  async function guarded(label, fn) {
    if (busy) return;
    if (!pages.length) { toast("Open a PDF first.", "info"); return; }
    busy = true;
    setStatus(label);
    try { await fn(); }
    catch (err) { console.error(err); toast("Something went wrong while saving: " + (err.message || err), "err"); setStatus(""); }
    finally { busy = false; }
  }
  function fileName() {
    let n = $("#p-name").value.trim() || "edited.pdf";
    n = n.replace(/[\\/:*?"<>|]+/g, "-");
    return /\.pdf$/i.test(n) ? n : n + ".pdf";
  }
  const saveOne = () => guarded("Saving PDF…", async () => {
    const blob = await build(pages);
    MF.download(blob, fileName());
    MF.stats.record(1, 0);
    setStatus(`Saved ${pages.length} pages · ${formatSize(blob.size)}.`);
    toast("PDF saved to your downloads.", "ok");
  });
  const split = () => guarded("Splitting…", async () => {
    const per = Math.floor(Number($("#p-split").value));
    if (!(per >= 1)) { toast("Pages per file must be 1 or more.", "err"); return; }
    const base = MF.stem(fileName());
    const parts = [];
    for (let i = 0; i < pages.length; i += per) parts.push(pages.slice(i, i + per));
    const digits = String(parts.length).length;
    const blobs = [];
    if (splitJob) splitJob.start();
    try {
      for (let i = 0; i < parts.length; i++) {
        if (splitJob && !(await splitJob.checkpoint())) break;
        setStatus(`Building part ${i + 1} of ${parts.length}…`);
        blobs.push({ name: `${base}_part${String(i + 1).padStart(digits, "0")}.pdf`, blob: await build(parts[i]) });
        await new Promise((r) => setTimeout(r, 0));
      }
      if (splitJob && splitJob.isStopped()) {
        setStatus("Split stopped.");
        toast("Stopped.", "info");
        return;
      }
    } finally {
      if (splitJob) splitJob.finish();
    }
    if (splitTo === "zip") {
      const zip = new JSZip();
      for (const b of blobs) zip.file(b.name, new Uint8Array(await b.blob.arrayBuffer()));
      MF.download(await zip.generateAsync({ type: "blob", compression: "STORE" }), `${base}_split.zip`);
    } else {
      for (const b of blobs) { MF.download(b.blob, b.name); await new Promise((r) => setTimeout(r, 350)); }
    }
    setStatus(`Split into ${parts.length} file${parts.length === 1 ? "" : "s"}.`);
    toast(`Split into ${parts.length} file${parts.length === 1 ? "" : "s"}.`, "ok");
  });

  const setStatus = (msg) => { $("#p-status").textContent = msg; };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("pdf", "pdf", (files) => openFiles(files, pages.length > 0));
  MF.tool("pdf", {
    mount() {
      observer = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) drawThumb(e.target);
      }, { root: $("#p-pages"), rootMargin: "400px" });
      const open = async (append) => openFiles(await MF.pickFiles({ accept: "application/pdf,.pdf" }), append);
      $("#p-open").addEventListener("click", () => open(false));
      $("#p-open2").addEventListener("click", () => open(false));
      $("#p-add").addEventListener("click", () => open(true));
      $("#p-clear").addEventListener("click", () => {
        if (splitJob && splitJob.isRunning()) splitJob.stop();
        reset();
        render();
        setStatus("");
        $("#p-name").value = "edited.pdf";
        if ($("#p-split")) $("#p-split").value = "5";
      });
      for (const b of document.querySelectorAll("[data-act]")) b.addEventListener("click", () => act(b.dataset.act));
      $("#p-save").addEventListener("click", saveOne);
      $("#p-do-split").addEventListener("click", split);
      splitJob = MF.createJob({ anchor: "#p-do-split", onStatus: setStatus });
      const to = $("#p-split-to");
      for (const [id, label] of [["zip", "One ZIP file"], ["files", "Separate files"]]) {
        to.append(el("button", { class: "chip", type: "button", "data-v": id, onclick: () => { splitTo = id; MF.store.set("pdf-split-to", id); paintSplit(); } }, label));
      }
      paintSplit();
      // dropping on the empty page opens; dropping on loaded pages merges
      MF.dropZone($("#p-drop"), (files) => openFiles(files, pages.length > 0));
      // clicking the empty grid background clears the selection
      $("#p-pages").addEventListener("click", (e) => { if (e.target.id === "p-pages") { selected.clear(); render(); } });
      render();
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (ctrl && k === "o") { e.preventDefault(); $("#p-open").click(); }
      else if (ctrl && k === "a") { e.preventDefault(); act("all"); }
      else if (ctrl && k === "z") { e.preventDefault(); act("undo"); }
      else if (ctrl && k === "s") { e.preventDefault(); saveOne(); }
      else if (e.key === "Delete" || e.key === "Backspace") { if (selected.size) { e.preventDefault(); act("delete"); } }
      else if (e.key === "Escape") act("none");
    },
  });
  function paintSplit() {
    for (const c of document.querySelectorAll("#p-split-to .chip")) c.classList.toggle("on", c.dataset.v === splitTo);
  }
})();
