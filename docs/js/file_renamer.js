/* Bulk File Renamer: batch rename photos, PDFs, or any files with prefix/suffix,
   numbering, find-replace, case formatting, space cleanup & instant ZIP or individual export. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const NUM_MODES = [
    { id: "none", label: "No Number" },
    { id: "suffix", label: "Suffix (_001)" },
    { id: "prefix", label: "Prefix (001_)" },
  ];
  const CASE_MODES = [
    { id: "keep", label: "Keep Case" },
    { id: "lower", label: "lowercase" },
    { id: "upper", label: "UPPERCASE" },
    { id: "title", label: "Title Case" },
    { id: "slug", label: "slug-case" },
  ];
  const DEFAULT_SETTINGS = {
    baseMode: "orig", // "orig" | "custom"
    customBase: "document",
    find: "",
    replace: "",
    caseSens: false,
    prefix: "",
    suffix: "",
    numMode: "suffix",
    numStart: 1,
    numDigits: 3,
    caseMode: "keep",
    cleanSpaces: false,
    newExt: "",
  };

  let items = []; // [{ id, file, name, size }]
  let nextId = 1;
  let busy = false;
  let outZipBlob = null;
  let outZipName = "";
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("file_renamer", {}));
  const saveSettings = () => MF.store.set("file_renamer", settings);
  const setStatus = (m) => { const n = $("#fr-status"); if (n) n.textContent = m; };

  function splitName(filename) {
    const idx = filename.lastIndexOf(".");
    if (idx <= 0) return { stem: filename, ext: "" };
    return { stem: filename.slice(0, idx), ext: filename.slice(idx + 1) };
  }

  function sanitizeFilenamePart(s) {
    return String(s || "").replace(/[\\/:*?"<>|]/g, "_");
  }

  function toTitleCase(s) {
    return s.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  }

  function computeNewNames() {
    const start = Math.max(0, parseInt(settings.numStart, 10) || 1);
    const digits = Math.max(1, Math.min(6, parseInt(settings.numDigits, 10) || 3));
    const seen = new Map();

    return items.map((it, idx) => {
      const { stem, ext } = splitName(it.name);
      let outStem = settings.baseMode === "custom"
        ? (String(settings.customBase || "").trim() || "file")
        : stem;

      if (settings.find) {
        const escaped = settings.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(escaped, settings.caseSens ? "g" : "gi");
        outStem = outStem.replace(re, settings.replace || "");
      }

      if (settings.prefix) outStem = settings.prefix + outStem;
      if (settings.suffix) outStem = outStem + settings.suffix;

      if (settings.numMode !== "none") {
        const numStr = String(start + idx).padStart(digits, "0");
        outStem = settings.numMode === "prefix"
          ? `${numStr}_${outStem}`
          : `${outStem}_${numStr}`;
      }

      if (settings.cleanSpaces) {
        outStem = outStem.trim().replace(/[\s]+/g, "_").replace(/[^\w\-().]/g, "_").replace(/_+/g, "_");
      }

      if (settings.caseMode === "lower") outStem = outStem.toLowerCase();
      else if (settings.caseMode === "upper") outStem = outStem.toUpperCase();
      else if (settings.caseMode === "title") outStem = toTitleCase(outStem);
      else if (settings.caseMode === "slug") {
        outStem = outStem.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "file";
      }

      outStem = sanitizeFilenamePart(outStem) || `file_${idx + 1}`;

      let outExt = ext;
      const customExt = String(settings.newExt || "").trim().replace(/^\./, "");
      if (customExt) outExt = sanitizeFilenamePart(customExt);
      else if (settings.caseMode === "lower") outExt = outExt.toLowerCase();
      else if (settings.caseMode === "upper") outExt = outExt.toUpperCase();

      const baseCandidate = outExt ? `${outStem}.${outExt}` : outStem;
      const key = baseCandidate.toLowerCase();
      const count = seen.get(key) || 0;
      seen.set(key, count + 1);

      const finalName = count === 0
        ? baseCandidate
        : (outExt ? `${outStem}_${count + 1}.${outExt}` : `${outStem}_${count + 1}`);

      return { item: it, newName: finalName, changed: finalName !== it.name };
    });
  }

  function addFiles(fileList) {
    if (busy || !fileList || !fileList.length) return false;
    const arr = Array.from(fileList);
    for (const f of arr) {
      items.push({ id: nextId++, file: f, name: f.name, size: f.size });
    }
    outZipBlob = null;
    $("#fr-bar").style.width = "0%";
    setStatus(`Loaded ${arr.length} file${arr.length === 1 ? "" : "s"}. Adjust rules and check the live rename preview.`);
    paintAll();
    toast(`Added ${arr.length} file${arr.length === 1 ? "" : "s"} to Renamer.`, "ok");
    return true;
  }

  function moveRow(idx, delta) {
    const j = idx + delta;
    if (j < 0 || j >= items.length) return;
    [items[idx], items[j]] = [items[j], items[idx]];
    paintAll();
  }

  async function buildZip() {
    if (busy || !items.length) return;
    if (typeof JSZip === "undefined") { toast("JSZip library missing.", "err"); return; }

    busy = true;
    paintControls();
    if (job) job.start();

    const mapped = computeNewNames();
    const zip = new JSZip();

    try {
      for (let i = 0; i < mapped.length; i++) {
        if (job && !(await job.checkpoint())) return;
        const { item, newName } = mapped[i];
        const pct = Math.round(((i + 1) / mapped.length) * 60);
        $("#fr-bar").style.width = `${pct}%`;
        setStatus(`Packing ${i + 1}/${mapped.length}: ${newName}`);
        zip.file(newName, item.file, { compression: "STORE" });
      }

      setStatus("Finalizing ZIP archive…");
      const blob = await zip.generateAsync(
        { type: "blob", compression: "STORE" },
        (meta) => {
          const p = 60 + Math.round((meta.percent || 0) * 0.4);
          $("#fr-bar").style.width = `${p}%`;
        }
      );
      if (job && job.isStopped()) return;

      outZipBlob = blob;
      outZipName = `renamed_${mapped.length}_files.zip`;
      $("#fr-bar").style.width = "100%";
      MF.download(outZipBlob, outZipName);
      MF.stats.record(mapped.length, 0);
      setStatus(`Done! Downloaded ${outZipName} (${formatSize(blob.size)}) with ${mapped.length} renamed files.`);
      toast(`Renamed & downloaded ${mapped.length} files!`, "ok");
    } catch (err) {
      if (job && job.isStopped()) {
        $("#fr-bar").style.width = "0%";
        setStatus("Stopped.");
        toast("Rename packaging stopped.", "info");
      } else {
        console.error(err);
        $("#fr-bar").style.width = "0%";
        setStatus(`Failed: ${err.message}`);
        toast(err.message || "Could not create ZIP.", "err");
      }
    } finally {
      if (job) job.finish();
      busy = false;
      paintAll();
    }
  }

  function clearAll() {
    if (busy) return;
    items = [];
    outZipBlob = null;
    outZipName = "";
    $("#fr-bar").style.width = "0%";
    setStatus("Ready. Add files or a folder to preview and download renamed copies.");
    paintAll();
  }

  function paintControls() {
    const has = items.length > 0;
    $("#fr-open").disabled = busy;
    $("#fr-folder").disabled = busy;
    $("#fr-run").disabled = !has || busy;
    $("#fr-clear").disabled = !has || busy;
    $("#fr-sort-az").disabled = items.length < 2 || busy;
    $("#fr-sort-rev").disabled = items.length < 2 || busy;
    $("#fr-custom-wrap").hidden = settings.baseMode !== "custom";
    $("#fr-num-opts").hidden = settings.numMode === "none";

    for (const c of document.querySelectorAll("#fr-base-modes .chip")) c.classList.toggle("on", c.dataset.v === settings.baseMode);
    for (const c of document.querySelectorAll("#fr-num-modes .chip")) c.classList.toggle("on", c.dataset.v === settings.numMode);
    for (const c of document.querySelectorAll("#fr-case-modes .chip")) c.classList.toggle("on", c.dataset.v === settings.caseMode);
  }

  function paintAll() {
    const has = items.length > 0;
    $("#fr-empty").hidden = has;
    $("#fr-list").hidden = !has;

    const totalSize = items.reduce((s, it) => s + it.size, 0);
    const mapped = computeNewNames();
    const changedCount = mapped.filter((m) => m.changed).length;

    $("#fr-stat-count").textContent = String(items.length);
    $("#fr-stat-changed").textContent = String(changedCount);
    $("#fr-stat-size").textContent = formatSize(totalSize);
    $("#fr-stat-out").textContent = outZipBlob ? formatSize(outZipBlob.size) : (has ? "ZIP Ready" : "—");
    $("#fr-list-info").textContent = has
      ? `${items.length} file${items.length === 1 ? "" : "s"} · ${changedCount} renamed`
      : "No files loaded";

    const listHost = $("#fr-list");
    if (has) {
      listHost.replaceChildren(...mapped.map((m, idx) => el("div", { class: "qrow done", style: { gridTemplateColumns: "28px minmax(0,1fr) auto auto" } }, [
        el("span", { class: "pill", style: { textAlign: "center", padding: "3px 0" } }, String(idx + 1)),
        el("div", { style: { minWidth: 0 } }, [
          el("div", { class: "name", title: m.newName }, m.newName),
          el("div", { class: "sizes" }, [
            el("span", {}, `${m.item.name} · ${formatSize(m.item.size)} `),
            m.changed ? el("span", { class: "after" }, "→ Renamed") : el("span", {}, "· Unchanged"),
          ]),
        ]),
        el("div", { class: "row", style: { gap: "4px" } }, [
          el("button", { class: "icon-btn", type: "button", title: "Download this single file renamed", "aria-label": `Download ${m.newName}`, onclick: () => MF.download(m.item.file, m.newName) },
            (() => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("width", "14"); s.setAttribute("height", "14"); const u = document.createElementNS("http://www.w3.org/2000/svg", "use"); u.setAttribute("href", "#i-download"); s.appendChild(u); return s; })()
          ),
          el("button", { class: "icon-btn", type: "button", title: "Move up", disabled: idx === 0 || busy, onclick: () => moveRow(idx, -1) }, "↑"),
          el("button", { class: "icon-btn", type: "button", title: "Move down", disabled: idx === items.length - 1 || busy, onclick: () => moveRow(idx, 1) }, "↓"),
          el("button", { class: "icon-btn", type: "button", title: "Remove", disabled: busy, onclick: () => { items.splice(idx, 1); paintAll(); } }, "×"),
        ]),
      ])));
    } else {
      listHost.replaceChildren();
    }

    paintControls();
  }

  function bindInputs() {
    $("#fr-custom-base").value = settings.customBase;
    $("#fr-find").value = settings.find;
    $("#fr-rep").value = settings.replace;
    $("#fr-case-sens").checked = !!settings.caseSens;
    $("#fr-prefix").value = settings.prefix;
    $("#fr-suffix").value = settings.suffix;
    $("#fr-num-start").value = String(settings.numStart);
    $("#fr-num-digits").value = String(settings.numDigits);
    $("#fr-clean-spaces").checked = !!settings.cleanSpaces;
    $("#fr-new-ext").value = settings.newExt;

    const watch = (sel, key, parse = (v) => v) => {
      $(sel).addEventListener("input", (e) => {
        settings[key] = parse(e.target.type === "checkbox" ? e.target.checked : e.target.value);
        saveSettings();
        paintAll();
      });
    };
    watch("#fr-custom-base", "customBase");
    watch("#fr-find", "find");
    watch("#fr-rep", "replace");
    watch("#fr-case-sens", "caseSens");
    watch("#fr-prefix", "prefix");
    watch("#fr-suffix", "suffix");
    watch("#fr-num-start", "numStart", (v) => Math.max(0, parseInt(v, 10) || 0));
    watch("#fr-num-digits", "numDigits", (v) => Math.max(1, Math.min(6, parseInt(v, 10) || 3)));
    watch("#fr-clean-spaces", "cleanSpaces");
    watch("#fr-new-ext", "newExt");
  }

  MF.tool("file-renamer", {
    mount() {
      const browseFiles = async () => addFiles(await MF.pickFiles({ accept: "*/*", multiple: true }));
      const browseFolder = async () => addFiles(await MF.pickFiles({ accept: "*/*", folder: true }));

      $("#fr-open").addEventListener("click", browseFiles);
      $("#fr-open2").addEventListener("click", browseFiles);
      $("#fr-folder").addEventListener("click", browseFolder);
      $("#fr-run").addEventListener("click", buildZip);
      $("#fr-clear").addEventListener("click", clearAll);

      $("#fr-sort-az").addEventListener("click", () => {
        items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
        paintAll();
      });
      $("#fr-sort-rev").addEventListener("click", () => { items.reverse(); paintAll(); });

      const bmHost = $("#fr-base-modes");
      for (const b of [{ id: "orig", label: "Keep Original Name" }, { id: "custom", label: "Custom Series" }]) {
        bmHost.append(el("button", {
          class: "chip", type: "button", "data-v": b.id,
          onclick: () => { settings.baseMode = b.id; saveSettings(); paintAll(); },
        }, b.label));
      }

      const nmHost = $("#fr-num-modes");
      for (const n of NUM_MODES) {
        nmHost.append(el("button", {
          class: "chip", type: "button", "data-v": n.id,
          onclick: () => { settings.numMode = n.id; saveSettings(); paintAll(); },
        }, n.label));
      }

      const cmHost = $("#fr-case-modes");
      for (const c of CASE_MODES) {
        cmHost.append(el("button", {
          class: "chip", type: "button", "data-v": c.id,
          onclick: () => { settings.caseMode = c.id; saveSettings(); paintAll(); },
        }, c.label));
      }

      const pSlot = el("div");
      const frPanel = $('.page[data-page="file-renamer"] .tool-body > .panel.glass');
      if (frPanel) frPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "file-renamer",
        getData: () => ({ ...settings }),
        applyData: (d) => { Object.assign(settings, d); saveSettings(); bindInputs(); paintAll(); },
      });

      job = MF.createJob({
        anchor: "#fr-run",
        status: "#fr-status",
        onStop: () => setStatus("Stopping ZIP creation…"),
      });

      bindInputs();
      MF.dropZone($("#fr-drop"), addFiles);
      paintAll();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#fr-open").click(); }
    },
  });

  MF.registerReceiver("file-renamer", "both", (files) => addFiles(files));
})();
