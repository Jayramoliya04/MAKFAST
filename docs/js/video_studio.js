/* Reels & Clip Video Studio: compress MP4, 9:16 vertical crop for Reels/Shorts,
   convert Video -> GIF or MP3 audio locally in browser via FFmpeg.wasm single-thread core. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const MODES = [
    { id: "compress", label: "Compress MP4" },
    { id: "reels916", label: "9:16 Reels Crop" },
    { id: "gif", label: "Video → GIF" },
    { id: "mp3", label: "Video → MP3" },
  ];
  const QUALITIES = [
    { id: "fast", label: "720p Compact", crf: 28, maxW: 720, reelsW: 720, reelsH: 1280 },
    { id: "hd", label: "1080p Crisp", crf: 24, maxW: 1080, reelsW: 1080, reelsH: 1920 },
    { id: "tiny", label: "480p WhatsApp", crf: 31, maxW: 480, reelsW: 540, reelsH: 960 },
  ];
  const DEFAULT_SETTINGS = { mode: "compress", quality: "fast", mute: false, gifFps: 12 };

  let srcFile = null;
  let srcUrl = null;
  let outBlob = null;
  let outUrl = null;
  let outName = "";
  let outKind = ""; // "video" | "image" | "audio"
  let busy = false;
  let ffmpegInst = null;
  let fetchFileFn = null;
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("video_studio", {}));
  const saveSettings = () => MF.store.set("video_studio", settings);

  function logLine(msg) {
    const box = $("#vs-log");
    if (!box) return;
    box.append(el("div", {}, msg));
    while (box.childElementCount > 45) box.firstChild.remove();
    box.scrollTop = box.scrollHeight;
  }

  async function ensureFfmpeg() {
    if (ffmpegInst) return { ffmpeg: ffmpegInst, fetchFile: fetchFileFn };

    $("#vs-bar").style.width = "10%";
    setStatus("Loading FFmpeg.wasm single-thread engine (~31 MB, cached in browser after first run)…");
    logLine("Fetching @ffmpeg/ffmpeg + @ffmpeg/util + single-thread core…");

    const [{ FFmpeg }, { toBlobURL, fetchFile }] = await Promise.all([
      import("https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/+esm"),
      import("https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/+esm"),
    ]);

    const ff = new FFmpeg();
    ff.on("log", ({ message }) => {
      if (message && (message.includes("frame=") || message.includes("time=") || message.includes("Error"))) {
        logLine(message);
      }
    });
    ff.on("progress", ({ progress }) => {
      const pct = Math.max(0, Math.min(99, Math.round((progress || 0) * 100)));
      $("#vs-bar").style.width = `${Math.max(5, pct)}%`;
      setStatus(`Processing video… ${pct}%`);
    });

    const coreBase = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
    const [coreURL, wasmURL, classWorkerURL] = await Promise.all([
      toBlobURL(`${coreBase}/ffmpeg-core.js`, "text/javascript"),
      toBlobURL(`${coreBase}/ffmpeg-core.wasm`, "application/wasm"),
      toBlobURL("https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm/worker.js/+esm", "text/javascript"),
    ]);

    await ff.load({ coreURL, wasmURL, classWorkerURL });
    ffmpegInst = ff;
    fetchFileFn = fetchFile;
    logLine("FFmpeg ready!");
    return { ffmpeg: ffmpegInst, fetchFile: fetchFileFn };
  }

  const MAX_VIDEO_BYTES = 400 * 1024 * 1024; // 400 MB hard limit
  function loadVideoFiles(fileList) {
    if (busy || !fileList || !fileList.length) return false;
    const file = Array.from(fileList).find((f) => /^video\//i.test(f.type) || /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(f.name));
    if (!file) { toast("Please choose a valid video file (MP4, MOV, WEBM, MKV).", "err"); return false; }

    if (file.size > MAX_VIDEO_BYTES) {
      const msg = `${file.name} (${formatSize(file.size)}) exceeds the 400 MB Video Studio limit — please choose or trim a clip under 400 MB.`;
      setStatus(msg);
      toast(msg, "err");
      return false;
    }

    if (srcUrl) URL.revokeObjectURL(srcUrl);
    if (outUrl) { URL.revokeObjectURL(outUrl); outUrl = null; }
    outBlob = null; outName = ""; outKind = "";
    srcFile = file;
    srcUrl = URL.createObjectURL(file);
    $("#vs-log").replaceChildren();
    setStatus(`Loaded ${file.name} (${formatSize(file.size)}). Pick an action and click Process.`);
    renderAll();
  }

  async function processVideo() {
    if (busy || !srcFile) return;
    busy = true;
    renderControls();
    if (job) job.start();
    $("#vs-log").replaceChildren();

    const qObj = QUALITIES.find((q) => q.id === settings.quality) || QUALITIES[0];
    const ext = (srcFile.name.split(".").pop() || "mp4").toLowerCase();
    const inFile = `input.${ext.replace(/[^a-z0-9]/g, "") || "mp4"}`;

    let outFile = "output.mp4";
    let mime = "video/mp4";
    let suffix = "_compressed.mp4";
    let kind = "video";
    let args = [];

    if (settings.mode === "compress") {
      outFile = "output.mp4";
      mime = "video/mp4";
      suffix = "_compressed.mp4";
      kind = "video";
      args = [
        "-i", inFile,
        "-vf", `scale='min(${qObj.maxW},iw)':-2`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", String(qObj.crf),
        "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      ];
      if (settings.mute) args.push("-an");
      else args.push("-c:a", "aac", "-b:a", "128k");
      args.push(outFile);
    } else if (settings.mode === "reels916") {
      outFile = "output.mp4";
      mime = "video/mp4";
      suffix = "_reels_9x16.mp4";
      kind = "video";
      const W = qObj.reelsW, H = qObj.reelsH;
      args = [
        "-i", inFile,
        "-vf", `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", String(qObj.crf),
        "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      ];
      if (settings.mute) args.push("-an");
      else args.push("-c:a", "aac", "-b:a", "128k");
      args.push(outFile);
    } else if (settings.mode === "gif") {
      outFile = "output.gif";
      mime = "image/gif";
      suffix = ".gif";
      kind = "image";
      const fps = Number(settings.gifFps) || 12;
      args = ["-i", inFile, "-vf", `fps=${fps},scale=480:-1:flags=lanczos`, outFile];
    } else {
      outFile = "output.mp3";
      mime = "audio/mpeg";
      suffix = ".mp3";
      kind = "audio";
      args = ["-i", inFile, "-vn", "-c:a", "libmp3lame", "-b:a", "192k", outFile];
    }

    try {
      const { ffmpeg, fetchFile } = await ensureFfmpeg();
      if (job && job.isStopped()) return;
      setStatus(`Loading ${srcFile.name} into WASM memory…`);
      await ffmpeg.writeFile(inFile, await fetchFile(srcFile));
      if (job && job.isStopped()) return;
      setStatus("Encoding locally in browser…");
      logLine(`ffmpeg ${args.join(" ")}`);
      const code = await ffmpeg.exec(args);
      if (job && job.isStopped()) return;
      if (code !== 0) throw new Error(`FFmpeg exited with code ${code}`);

      const data = await ffmpeg.readFile(outFile);
      try { await ffmpeg.deleteFile(inFile); } catch (e) {}
      try { await ffmpeg.deleteFile(outFile); } catch (e) {}

      if (outUrl) URL.revokeObjectURL(outUrl);
      outBlob = new Blob([data.buffer], { type: mime });
      outUrl = URL.createObjectURL(outBlob);
      outName = `${MF.stem(srcFile.name)}${suffix}`;
      outKind = kind;

      $("#vs-bar").style.width = "100%";
      const saved = srcFile.size > outBlob.size ? srcFile.size - outBlob.size : 0;
      MF.stats.record(1, saved);
      setStatus(`Finished! ${outName} (${formatSize(outBlob.size)})`);
      toast(`Video processed cleanly: ${outName}!`, "ok");
    } catch (err) {
      if (job && job.isStopped()) {
        $("#vs-bar").style.width = "0%";
        setStatus("Stopped.");
        toast("Video processing stopped.", "info");
      } else {
        console.error(err);
        $("#vs-bar").style.width = "0%";
        const msg = err && /fetch|network|import|Worker/i.test(String(err.message || ""))
          ? "Could not load FFmpeg.wasm from CDN (check internet or browser worker permissions)."
          : `Video processing failed: ${err.message || err}`;
        setStatus(msg);
        toast(msg, "err");
      }
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  function resetAll() {
    if (busy) return;
    if (srcUrl) URL.revokeObjectURL(srcUrl);
    if (outUrl) URL.revokeObjectURL(outUrl);
    srcFile = null; srcUrl = null;
    outBlob = null; outUrl = null; outName = ""; outKind = "";
    const vidSrc = $("#vs-src-video");
    if (vidSrc) {
      try { vidSrc.pause(); } catch (e) {}
      vidSrc.removeAttribute("src");
      try { vidSrc.load(); } catch (e) {}
    }
    if ($("#vs-out-media")) $("#vs-out-media").replaceChildren();
    if ($("#vs-out-meta")) $("#vs-out-meta").textContent = "";
    if ($("#vs-out-box")) $("#vs-out-box").hidden = true;
    $("#vs-bar").style.width = "0%";
    $("#vs-log").replaceChildren();
    setStatus("Ready. Drop a short video or Reel to compress, crop 9:16, or convert.");
    renderAll();
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#vs-mode .chip")) c.classList.toggle("on", c.dataset.v === settings.mode);
    for (const c of document.querySelectorAll("#vs-quality .chip")) c.classList.toggle("on", c.dataset.v === settings.quality);
    $("#vs-quality-wrap").hidden = settings.mode === "gif" || settings.mode === "mp3";
    $("#vs-gif-wrap").hidden = settings.mode !== "gif";
    $("#vs-mute-wrap").hidden = settings.mode === "gif" || settings.mode === "mp3";
    $("#vs-mute").checked = !!settings.mute;
    $("#vs-gif-fps").value = String(settings.gifFps || 12);
    $("#vs-gif-fps-val").textContent = `${settings.gifFps || 12} fps`;

    $("#vs-run").disabled = busy || !srcFile;
    $("#vs-dl").disabled = busy || !outBlob;
    $("#vs-clear").disabled = busy || !srcFile;
  }

  function renderPreview() {
    const hasSrc = !!srcFile;
    const hasOut = !!outUrl;
    $("#vs-empty").hidden = hasSrc;
    $("#vs-stage").hidden = !hasSrc;
    if (!hasSrc) return;

    const vidSrc = $("#vs-src-video");
    if (vidSrc.getAttribute("src") !== srcUrl) vidSrc.src = srcUrl;

    const outBox = $("#vs-out-box");
    outBox.hidden = !hasOut;
    if (hasOut) {
      const host = $("#vs-out-media");
      if (outKind === "video") {
        host.replaceChildren(el("video", { src: outUrl, controls: true, playsinline: true, style: { width: "100%", maxHeight: "300px", borderRadius: "10px", background: "#000" } }));
      } else if (outKind === "image") {
        host.replaceChildren(el("img", { src: outUrl, alt: outName, style: { maxWidth: "100%", maxHeight: "300px", borderRadius: "10px" } }));
      } else {
        host.replaceChildren(el("audio", { src: outUrl, controls: true, style: { width: "100%" } }));
      }
      $("#vs-out-meta").textContent = `${outName} · ${formatSize(outBlob.size)}`;
    }
  }

  function renderAll() {
    $("#vs-stat-in").textContent = srcFile ? formatSize(srcFile.size) : "0 B";
    $("#vs-stat-out").textContent = outBlob ? formatSize(outBlob.size) : "—";
    $("#vs-stat-mode").textContent = MODES.find((m) => m.id === settings.mode)?.label || "Compress";
    const pct = srcFile && outBlob && srcFile.size > 0
      ? `${Math.round(((srcFile.size - outBlob.size) / srcFile.size) * 100)}%`
      : "—";
    $("#vs-stat-saved").textContent = pct;
    renderControls();
    renderPreview();
  }

  const setStatus = (m) => { const n = $("#vs-status"); if (n) n.textContent = m; };

  MF.tool("video-studio", {
    mount() {
      const browse = async () => loadVideoFiles(await MF.pickFiles({ accept: "video/*,.mp4,.mov,.webm,.mkv", multiple: false }));
      $("#vs-open").addEventListener("click", browse);
      $("#vs-open2").addEventListener("click", browse);
      $("#vs-clear").addEventListener("click", resetAll);
      $("#vs-run").addEventListener("click", processVideo);
      job = MF.createJob({
        anchor: "#vs-run",
        allowPause: false,
        onStatus: setStatus,
        onStop: () => {
          if (ffmpegInst) {
            try { ffmpegInst.terminate(); } catch (e) {}
            ffmpegInst = null;
          }
        },
      });
      $("#vs-dl").addEventListener("click", () => {
        if (outBlob) MF.download(outBlob, outName);
      });

      const mHost = $("#vs-mode");
      for (const m of MODES) {
        mHost.append(el("button", {
          class: "chip", type: "button", "data-v": m.id,
          onclick: () => { settings.mode = m.id; saveSettings(); renderAll(); },
        }, m.label));
      }

      const qHost = $("#vs-quality");
      for (const q of QUALITIES) {
        qHost.append(el("button", {
          class: "chip", type: "button", "data-v": q.id,
          onclick: () => { settings.quality = q.id; saveSettings(); renderControls(); },
        }, q.label));
      }

      $("#vs-mute").addEventListener("change", (e) => { settings.mute = e.target.checked; saveSettings(); });
      $("#vs-gif-fps").addEventListener("input", (e) => {
        settings.gifFps = Number(e.target.value);
        saveSettings();
        renderControls();
      });

      const pSlot = el("div");
      const vPanel = $('.page[data-page="video-studio"] .tool-body > .panel.glass');
      if (vPanel) vPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "video-studio",
        getData: () => ({ mode: settings.mode, quality: settings.quality, mute: settings.mute, gifFps: settings.gifFps }),
        applyData: (d) => { Object.assign(settings, d); saveSettings(); renderAll(); },
      });

      MF.dropZone($("#vs-drop"), loadVideoFiles);
      renderAll();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#vs-open").click(); }
    },
  });
  MF.registerReceiver("video-studio", "video", (files) => loadVideoFiles(files));
})();
