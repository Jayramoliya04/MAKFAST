/* Audio Cutter & MP3 Compressor: trim clips on an interactive waveform, preview with
   live volume boost & fades, and compress to MP3 (64-320 kbps, Mono/Stereo) or WAV 100% offline via lamejs. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const BITRATES = [64, 96, 128, 192, 320];
  const FADES = [0, 0.5, 1, 2];
  const DEFAULT_SETTINGS = {
    format: "mp3",
    bitrate: 128,
    mono: false,
    volume: 100,
    fadeSec: 0,
  };

  let srcFile = null;
  let audioBuf = null;
  let peaks = null; // Normalized Float32Array of waveform peaks
  let trimStart = 0;
  let trimEnd = 0;
  let outBlob = null;
  let outUrl = null;
  let outName = "";
  let busy = false;
  let job = null;

  // Live preview playback state
  let audioCtx = null;
  let previewSrc = null;
  let previewStartCtxTime = 0;
  let previewOffsetSec = 0;
  let previewDurationSec = 0;
  let isPlaying = false;
  let playheadRaf = 0;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("audio_studio", {}));
  const saveSettings = () => MF.store.set("audio_studio", settings);
  const setStatus = (m) => { const n = $("#au-status"); if (n) n.textContent = m; };

  function fmtTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(s / 60);
    const rem = s - mins * 60;
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10);
    return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
  }

  function parseTime(str, maxSec) {
    const raw = String(str || "").trim();
    if (!raw) return null;
    if (/^\d+(\.\d+)?$/.test(raw)) return Math.max(0, Math.min(maxSec, parseFloat(raw)));
    const m = raw.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);
    if (!m) return null;
    const total = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
    return Number.isFinite(total) ? Math.max(0, Math.min(maxSec, total)) : null;
  }

  function getAudioCtx() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
    }
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function buildPeaks(buf, bins = 240) {
    const out = new Float32Array(bins);
    const len = buf.length;
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    const step = Math.max(1, Math.floor(len / bins));
    let maxPeak = 0.001;
    for (let i = 0; i < bins; i++) {
      const start = i * step;
      const end = Math.min(len, start + step);
      const stride = Math.max(1, Math.floor((end - start) / 48));
      let peak = 0;
      for (let j = start; j < end; j += stride) {
        const a = Math.abs(ch0[j]);
        const b = ch1 ? Math.abs(ch1[j]) : a;
        const v = a > b ? a : b;
        if (v > peak) peak = v;
      }
      out[i] = peak;
      if (peak > maxPeak) maxPeak = peak;
    }
    for (let i = 0; i < bins; i++) out[i] = Math.min(1, out[i] / maxPeak);
    return out;
  }

  function stopPreview() {
    if (playheadRaf) { cancelAnimationFrame(playheadRaf); playheadRaf = 0; }
    if (previewSrc) {
      try { previewSrc.onended = null; previewSrc.stop(); previewSrc.disconnect(); } catch (e) {}
      previewSrc = null;
    }
    isPlaying = false;
    const btn = $("#au-play");
    if (btn) btn.textContent = "▶ Play Selection";
    drawWaveform();
  }

  function currentPlayheadSec() {
    if (!isPlaying || !audioCtx) return trimStart;
    return Math.min(trimEnd, previewOffsetSec + Math.max(0, audioCtx.currentTime - previewStartCtxTime));
  }

  function togglePreview() {
    if (!audioBuf) return;
    if (isPlaying) { stopPreview(); return; }

    const ctx = getAudioCtx();
    const start = Math.max(0, trimStart);
    const dur = Math.max(0.05, trimEnd - start);
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;

    const gainNode = ctx.createGain();
    const vol = Math.max(0.1, Math.min(2.5, (Number(settings.volume) || 100) / 100));
    const fade = Math.min(Number(settings.fadeSec) || 0, dur * 0.45);
    const now = ctx.currentTime;
    if (fade > 0.02) {
      gainNode.gain.setValueAtTime(0.001, now);
      gainNode.gain.linearRampToValueAtTime(vol, now + fade);
      gainNode.gain.setValueAtTime(vol, Math.max(now + fade, now + dur - fade));
      gainNode.gain.linearRampToValueAtTime(0.001, now + dur);
    } else {
      gainNode.gain.setValueAtTime(vol, now);
    }

    src.connect(gainNode);
    gainNode.connect(ctx.destination);
    src.onended = () => {
      if (previewSrc === src) stopPreview();
    };

    previewSrc = src;
    previewOffsetSec = start;
    previewDurationSec = dur;
    previewStartCtxTime = now;
    isPlaying = true;
    const btn = $("#au-play");
    if (btn) btn.textContent = "⏸ Stop Preview";
    src.start(now, start, dur);

    const tick = () => {
      if (!isPlaying) return;
      drawWaveform();
      playheadRaf = requestAnimationFrame(tick);
    };
    playheadRaf = requestAnimationFrame(tick);
  }

  function drawWaveform() {
    const cvs = $("#au-wave");
    if (!cvs) return;
    const rect = cvs.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(280, Math.round((rect.width || 620) * dpr));
    const h = Math.max(120, Math.round((rect.height || 170) * dpr));
    if (cvs.width !== w || cvs.height !== h) { cvs.width = w; cvs.height = h; }

    const ctx = cvs.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    if (!audioBuf || !peaks) return;

    const total = Math.max(0.01, audioBuf.duration);
    const x1 = Math.round((trimStart / total) * w);
    const x2 = Math.round((trimEnd / total) * w);
    const mid = h / 2;

    const isLight = document.documentElement.dataset.theme === "light" ||
      (!document.documentElement.dataset.theme && window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);

    // Selected region glass highlight
    ctx.fillStyle = isLight ? "rgba(217, 119, 6, 0.14)" : "rgba(245, 158, 11, 0.16)";
    ctx.fillRect(x1, 0, Math.max(2, x2 - x1), h);

    // Bars
    const n = peaks.length;
    const barW = Math.max(2 * dpr, (w / n) * 0.62);
    const gap = w / n;
    const gainScale = Math.min(1.6, Math.max(0.5, (Number(settings.volume) || 100) / 100));

    for (let i = 0; i < n; i++) {
      const cx = (i + 0.5) * gap;
      const inSel = cx >= x1 && cx <= x2;
      const amp = Math.min(0.92, peaks[i] * gainScale) * (mid - 14 * dpr);
      const bh = Math.max(4 * dpr, amp * 2);
      ctx.fillStyle = inSel
        ? (isLight ? "#D97706" : "#F59E0B")
        : (isLight ? "rgba(15, 23, 42, 0.22)" : "rgba(226, 232, 240, 0.24)");
      const bx = cx - barW / 2;
      const by = mid - bh / 2;
      ctx.fillRect(bx, by, barW, bh);
    }

    // Trim Start & End handles
    const handleColorStart = "#22D3EE";
    const handleColorEnd = "#FB7185";
    for (const [hx, col, tag] of [[x1, handleColorStart, "IN"], [x2, handleColorEnd, "OUT"]]) {
      const cx = Math.max(2 * dpr, Math.min(w - 2 * dpr, hx));
      ctx.fillStyle = col;
      ctx.fillRect(cx - 1.5 * dpr, 0, 3 * dpr, h);
      ctx.beginPath();
      ctx.arc(cx, 12 * dpr, 7 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#04131E";
      ctx.font = `800 ${Math.round(8 * dpr)}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText(tag, cx, h - 6 * dpr);
    }

    // Live playhead
    if (isPlaying) {
      const ph = currentPlayheadSec();
      const px = Math.round((ph / total) * w);
      ctx.fillStyle = isLight ? "#0B1220" : "#FFFFFF";
      ctx.fillRect(px - 1 * dpr, 0, 2 * dpr, h);
    }
  }

  async function openAudioFiles(fileList) {
    if (busy || !fileList || !fileList.length) return false;
    const file = Array.from(fileList).find((f) =>
      /^(audio|video)\//i.test(f.type) || /\.(mp3|wav|m4a|aac|ogg|opus|flac|webm|mp4|mov|mkv)$/i.test(f.name)
    );
    if (!file) { toast("Please choose a valid audio/video file (MP3, WAV, M4A, OGG, MP4).", "err"); return false; }

    stopPreview();
    if (outUrl) { URL.revokeObjectURL(outUrl); outUrl = null; }
    outBlob = null; outName = "";
    setStatus(`Decoding ${file.name} (${formatSize(file.size)})…`);

    try {
      const ab = await file.arrayBuffer();
      const ctx = getAudioCtx();
      const decoded = await ctx.decodeAudioData(ab.slice(0));
      srcFile = file;
      audioBuf = decoded;
      peaks = buildPeaks(decoded, 220);
      trimStart = 0;
      trimEnd = decoded.duration;
      $("#au-bar").style.width = "0%";
      setStatus(`Loaded ${file.name} (${fmtTime(decoded.duration)}, ${decoded.sampleRate} Hz). Adjust Start/End or compress.`);
      paintAll();
      toast(`Loaded ${file.name}!`, "ok");
    } catch (err) {
      console.error(err);
      setStatus("Could not decode audio track from that file.");
      toast("Unsupported or corrupted audio file.", "err");
    }
  }

  async function renderTrimmedBuffer() {
    const start = Math.max(0, trimStart);
    const dur = Math.max(0.05, trimEnd - start);
    const targetCh = settings.mono ? 1 : Math.min(2, audioBuf.numberOfChannels);
    const rate = audioBuf.sampleRate;
    const frameLen = Math.max(1, Math.round(dur * rate));

    const off = new OfflineAudioContext(targetCh, frameLen, rate);
    const src = off.createBufferSource();
    src.buffer = audioBuf;

    const gain = off.createGain();
    const vol = Math.max(0.1, Math.min(2.5, (Number(settings.volume) || 100) / 100));
    const fade = Math.min(Number(settings.fadeSec) || 0, dur * 0.45);
    if (fade > 0.02) {
      gain.gain.setValueAtTime(0.0001, 0);
      gain.gain.linearRampToValueAtTime(vol, fade);
      gain.gain.setValueAtTime(vol, Math.max(fade, dur - fade));
      gain.gain.linearRampToValueAtTime(0.0001, dur);
    } else {
      gain.gain.setValueAtTime(vol, 0);
    }

    src.connect(gain);
    gain.connect(off.destination);
    src.start(0, start, dur);
    return await off.startRendering();
  }

  function floatToInt16(f32) {
    const out = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      let s = f32[i];
      if (s > 1) s = 1 - 1 / (1 + (s - 1) * 4) * 0.05;
      else if (s < -1) s = -1 + 1 / (1 + (-s - 1) * 4) * 0.05;
      s = Math.max(-1, Math.min(1, s));
      out[i] = s < 0 ? (s * 0x8000) | 0 : (s * 0x7fff) | 0;
    }
    return out;
  }

  function encodeWavBlob(buf) {
    const ch = buf.numberOfChannels;
    const len = buf.length;
    const sr = buf.sampleRate;
    const bytesPerSample = 2;
    const dataBytes = len * ch * bytesPerSample;
    const ab = new ArrayBuffer(44 + dataBytes);
    const dv = new DataView(ab);
    const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i)); };

    writeStr(0, "RIFF");
    dv.setUint32(4, 36 + dataBytes, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, ch, true);
    dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * ch * bytesPerSample, true);
    dv.setUint16(32, ch * bytesPerSample, true);
    dv.setUint16(34, 16, true);
    writeStr(36, "data");
    dv.setUint32(40, dataBytes, true);

    const chans = [];
    for (let c = 0; c < ch; c++) chans.push(floatToInt16(buf.getChannelData(c)));
    let pos = 44;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < ch; c++) {
        dv.setInt16(pos, chans[c][i], true);
        pos += 2;
      }
    }
    return new Blob([ab], { type: "audio/wav" });
  }

  async function encodeMp3Blob(buf) {
    if (typeof window.lamejs === "undefined") {
      throw new Error("MP3 encoder not loaded cleanly.");
    }
    const ch = buf.numberOfChannels;
    const sr = buf.sampleRate;
    const kbps = Number(settings.bitrate) || 128;
    const enc = new lamejs.Mp3Encoder(ch, sr, kbps);
    const left = floatToInt16(buf.getChannelData(0));
    const right = ch > 1 ? floatToInt16(buf.getChannelData(1)) : null;

    const block = 1152;
    const chunks = [];
    const total = left.length;
    let iter = 0;

    for (let i = 0; i < total; i += block) {
      if (iter % 35 === 0) {
        if (job && !(await job.checkpoint())) return null;
        const pct = Math.min(96, Math.round((i / total) * 85) + 10);
        $("#au-bar").style.width = `${pct}%`;
        setStatus(`Compressing MP3 (${kbps} kbps)… ${pct}%`);
      }
      const lChunk = left.subarray(i, i + block);
      const mp3buf = right
        ? enc.encodeBuffer(lChunk, right.subarray(i, i + block))
        : enc.encodeBuffer(lChunk);
      if (mp3buf && mp3buf.length > 0) chunks.push(new Int8Array(mp3buf));
      iter++;
    }
    const tail = enc.flush();
    if (tail && tail.length > 0) chunks.push(new Int8Array(tail));
    return new Blob(chunks, { type: "audio/mpeg" });
  }

  async function processAudio() {
    if (busy || !audioBuf || !srcFile) return;
    stopPreview();
    busy = true;
    paintControls();
    if (job) job.start();

    try {
      $("#au-bar").style.width = "8%";
      setStatus("Applying trim, volume & fades…");
      const rendered = await renderTrimmedBuffer();
      if (job && !(await job.checkpoint())) return;

      let blob;
      let ext;
      if (settings.format === "wav") {
        $("#au-bar").style.width = "70%";
        setStatus("Packaging lossless WAV…");
        blob = encodeWavBlob(rendered);
        ext = "wav";
      } else {
        blob = await encodeMp3Blob(rendered);
        ext = "mp3";
      }
      if (!blob || (job && job.isStopped())) return;

      if (outUrl) URL.revokeObjectURL(outUrl);
      outBlob = blob;
      outUrl = URL.createObjectURL(blob);
      const isTrimmed = trimStart > 0.05 || trimEnd < audioBuf.duration - 0.05;
      outName = `${MF.stem(srcFile.name)}_${isTrimmed ? "cut_" : ""}${settings.format === "wav" ? "clean" : settings.bitrate + "kbps"}.${ext}`;

      $("#au-bar").style.width = "100%";
      const saved = srcFile.size > blob.size ? srcFile.size - blob.size : 0;
      MF.stats.record(1, saved);
      const diffPct = srcFile.size > 0 ? Math.round(((srcFile.size - blob.size) / srcFile.size) * 100) : 0;
      const ratioNote = diffPct > 0 ? ` (${diffPct}% smaller)` : "";
      setStatus(`Finished! ${outName} — ${formatSize(blob.size)}${ratioNote}`);
      toast(`Audio ready: ${outName}!`, "ok");
    } catch (err) {
      if (job && job.isStopped()) {
        $("#au-bar").style.width = "0%";
        setStatus("Stopped.");
        toast("Audio export stopped.", "info");
      } else {
        console.error(err);
        $("#au-bar").style.width = "0%";
        setStatus(`Failed: ${err.message}`);
        toast(err.message || "Audio export failed.", "err");
      }
    } finally {
      if (job) job.finish();
      busy = false;
      paintAll();
    }
  }

  function clearAll() {
    if (busy) return;
    stopPreview();
    if (outUrl) { URL.revokeObjectURL(outUrl); outUrl = null; }
    srcFile = null; audioBuf = null; peaks = null;
    trimStart = 0; trimEnd = 0; outBlob = null; outName = "";
    $("#au-bar").style.width = "0%";
    const pl = $("#au-player");
    if (pl) { pl.pause(); pl.removeAttribute("src"); pl.load(); }
    setStatus("Ready. Upload MP3, WAV, M4A, OGG, or video audio to cut & compress.");
    paintAll();
  }

  function paintControls() {
    const has = !!audioBuf;
    $("#au-open").disabled = busy;
    $("#au-play").disabled = !has || busy;
    $("#au-start-in").disabled = !has || busy;
    $("#au-end-in").disabled = !has || busy;
    $("#au-reset-trim").disabled = !has || busy;
    $("#au-run").disabled = !has || busy;
    $("#au-download").disabled = !outBlob || busy;
    $("#au-clear").disabled = (!has && !outBlob) || busy;
    $("#au-bitrate-wrap").hidden = settings.format === "wav";
    $("#au-mono-wrap").hidden = settings.format === "wav";

    for (const c of document.querySelectorAll("#au-formats .chip")) c.classList.toggle("on", c.dataset.v === settings.format);
    for (const c of document.querySelectorAll("#au-bitrates .chip")) c.classList.toggle("on", Number(c.dataset.v) === Number(settings.bitrate));
    for (const c of document.querySelectorAll("#au-fades .chip")) c.classList.toggle("on", Number(c.dataset.v) === Number(settings.fadeSec));
    $("#au-mono").checked = !!settings.mono;
    $("#au-vol").value = String(settings.volume);
    $("#au-vol-val").textContent = `${settings.volume}%`;
  }

  function paintAll() {
    const has = !!audioBuf;
    $("#au-empty").hidden = has;
    $("#au-stage").hidden = !has;
    $("#au-out-box").hidden = !outUrl;

    $("#au-stat-in").textContent = srcFile ? formatSize(srcFile.size) : "—";
    $("#au-stat-dur").textContent = has ? fmtTime(trimEnd - trimStart) : "—";
    $("#au-stat-spec").textContent = settings.format === "wav"
      ? "WAV"
      : `${settings.bitrate}k${settings.mono ? " · Mono" : ""}`;
    $("#au-stat-out").textContent = outBlob ? formatSize(outBlob.size) : "—";

    if (has) {
      $("#au-start-in").value = fmtTime(trimStart);
      $("#au-end-in").value = fmtTime(trimEnd);
      $("#au-file-meta").textContent = `${srcFile.name} · Full: ${fmtTime(audioBuf.duration)} · Selected: ${fmtTime(trimEnd - trimStart)}`;
    }
    if (outUrl) {
      const pl = $("#au-player");
      if (pl && pl.src !== outUrl) pl.src = outUrl;
      $("#au-out-meta").textContent = `${outName} (${formatSize(outBlob.size)})`;
    }

    paintControls();
    if (has) requestAnimationFrame(drawWaveform);
  }

  function initWaveformDrag() {
    const cvs = $("#au-wave");
    if (!cvs) return;
    let dragging = null; // "start" | "end" | null

    const secAtClientX = (clientX) => {
      const r = cvs.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
      return frac * audioBuf.duration;
    };

    cvs.addEventListener("pointerdown", (e) => {
      if (!audioBuf || busy) return;
      const r = cvs.getBoundingClientRect();
      const total = Math.max(0.01, audioBuf.duration);
      const sx = (trimStart / total) * r.width + r.left;
      const ex = (trimEnd / total) * r.width + r.left;
      dragging = Math.abs(e.clientX - sx) <= Math.abs(e.clientX - ex) ? "start" : "end";
      cvs.setPointerCapture(e.pointerId);
      const t = secAtClientX(e.clientX);
      if (dragging === "start") trimStart = Math.min(t, trimEnd - 0.1);
      else trimEnd = Math.max(t, trimStart + 0.1);
      paintAll();
    });

    cvs.addEventListener("pointermove", (e) => {
      if (!dragging || !audioBuf) return;
      const t = secAtClientX(e.clientX);
      if (dragging === "start") trimStart = Math.max(0, Math.min(t, trimEnd - 0.1));
      else trimEnd = Math.min(audioBuf.duration, Math.max(t, trimStart + 0.1));
      paintAll();
    });

    const endDrag = () => { dragging = null; };
    cvs.addEventListener("pointerup", endDrag);
    cvs.addEventListener("pointercancel", endDrag);
  }

  MF.tool("audio-studio", {
    mount() {
      const browse = async () => openAudioFiles(await MF.pickFiles({ accept: "audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.flac", multiple: false }));
      $("#au-open").addEventListener("click", browse);
      $("#au-open2").addEventListener("click", browse);
      $("#au-play").addEventListener("click", togglePreview);
      $("#au-run").addEventListener("click", processAudio);
      $("#au-clear").addEventListener("click", clearAll);
      $("#au-download").addEventListener("click", () => {
        if (!outBlob) return;
        MF.download(outBlob, outName);
        toast(`Downloading ${outName}`, "ok");
      });

      $("#au-reset-trim").addEventListener("click", () => {
        if (!audioBuf) return;
        trimStart = 0;
        trimEnd = audioBuf.duration;
        paintAll();
      });

      $("#au-start-in").addEventListener("change", () => {
        if (!audioBuf) return;
        const v = parseTime($("#au-start-in").value, trimEnd - 0.1);
        if (v !== null) trimStart = v;
        paintAll();
      });
      $("#au-end-in").addEventListener("change", () => {
        if (!audioBuf) return;
        const v = parseTime($("#au-end-in").value, audioBuf.duration);
        if (v !== null) trimEnd = Math.max(trimStart + 0.1, v);
        paintAll();
      });

      const fmtHost = $("#au-formats");
      for (const f of [{ id: "mp3", label: "MP3 (Compressed)" }, { id: "wav", label: "WAV (Lossless)" }]) {
        fmtHost.append(el("button", {
          class: "chip", type: "button", "data-v": f.id,
          onclick: () => { if (busy) return; settings.format = f.id; saveSettings(); paintAll(); },
        }, f.label));
      }

      const brHost = $("#au-bitrates");
      for (const b of BITRATES) {
        brHost.append(el("button", {
          class: "chip", type: "button", "data-v": String(b),
          onclick: () => { if (busy) return; settings.bitrate = b; saveSettings(); paintAll(); },
        }, `${b} kbps`));
      }

      const fdHost = $("#au-fades");
      for (const s of FADES) {
        fdHost.append(el("button", {
          class: "chip", type: "button", "data-v": String(s),
          onclick: () => { if (busy) return; settings.fadeSec = s; saveSettings(); paintAll(); },
        }, s === 0 ? "No Fade" : `${s}s Fade`));
      }

      $("#au-mono").addEventListener("change", (e) => { settings.mono = e.target.checked; saveSettings(); paintAll(); });
      $("#au-vol").addEventListener("input", (e) => { settings.volume = Number(e.target.value) || 100; saveSettings(); paintAll(); });

      job = MF.createJob({
        anchor: "#au-run",
        status: "#au-status",
        onStop: () => setStatus("Stopping MP3 encode…"),
      });

      initWaveformDrag();
      MF.dropZone($("#au-drop"), openAudioFiles);
      window.addEventListener("resize", () => { if (audioBuf) drawWaveform(); });
      paintAll();
    },
    onHide() { stopPreview(); },
    onKey(e) {
      if (MF.typing()) return;
      if (e.code === "Space" && audioBuf && !busy) { e.preventDefault(); togglePreview(); }
    },
  });

  MF.registerReceiver("audio-studio", "audio", (files) => openAudioFiles(files));
})();
