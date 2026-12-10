# MAKFAST: Ultimate File Workspace

A Windows desktop app with three offline file tools in one window.

| Tool | What it does |
|---|---|
| **Image Compressor** | Compresses many images to a maximum size (KB) as JPG / PNG / WEBP / BMP / TIFF. Uses several CPU threads, supports drag & drop, shows a before/after preview, and remembers your settings. |
| **PDF Tools** | Opens one or more PDFs (merge), then rotates, reorders and deletes pages, with undo. Saves the result as one PDF or splits it into parts (ZIP or folder). |
| **PDF to Image** *(Web)* | Converts PDF pages into high-quality JPG (60%–100%) or PNG images at 72–300 DPI with Grid/List thumbnail preview, individual/custom range selection, image gallery, and ZIP export. |
| **Extract PDF Images** *(Web)* | Pulls out every photo and graphic embedded inside one or more PDFs as separate image files (PNG/JPG) with duplicate filtering and bulk ZIP download. |
| **Images to PDF** *(Web)* | Combines JPG, PNG, WEBP, BMP, GIF, and AVIF images into a single PDF document with reorderable queue, A4/Letter/Auto page fit, and margins. |
| **Compress PDF** *(Web)* | Shrinks large PDF file sizes locally in your browser with preset or custom DPI/quality controls and ZIP export. |
| **Sign & Stamp PDF** *(Web)* | Draw, type, or upload signatures and rubber stamps, drag/resize them on any PDF page, and save the signed PDF. |
| **Image Converter** *(Web)* | Converts any image format (JPG, PNG, WEBP, GIF, BMP, AVIF, SVG, ICO) into JPG, PNG, WEBP, BMP, or ICO with before/after comparison and ZIP download. |
| **Watermark & Filters Studio** *(Web)* | Applies custom text/logo watermarks, document scan filters, brightness/contrast, and rounded corners in batch with ZIP export. |
| **Manual Image Crop** | Crops a folder of images one by one, with fixed ratios (1:1, 4:3, 16:9, …), a box you can move and resize, and keyboard shortcuts. Originals are never changed. |

## Use it online or locally in one Web App (no install)

Open **https://jayramoliya04.github.io/MAKFAST/** in any modern browser (Chrome,
Edge, Firefox, Safari), on a computer or a phone. Everything runs in the browser,
so files never leave the device, and after the first visit it also works offline.
The unified web app (all 4 tools in one) lives in the [`docs/`](docs/) folder —
double-click **`RUN_WEB.bat`** to launch it locally at `http://127.0.0.1:8080`.

## Run without Python

Double-click **`dist\MAKFAST\MAKFAST.exe`**.

To use it on another Windows PC, copy the **whole `dist\MAKFAST` folder**. The
`_internal` folder next to the .exe is required. You can create a desktop
shortcut to `MAKFAST.exe`.

## Run from source

```powershell
python -m pip install -r requirements.txt
python main.py
```

(or double-click `RUN_MAKFAST.bat`). Only `main.py` is meant to be run.

## Build the .exe again

Double-click **`build_exe.bat`**. The new app appears in `dist\MAKFAST\`.

## Keyboard shortcuts

| Where | Keys |
|---|---|
| Everywhere | `Ctrl+1` Home · `Ctrl+2` Compressor · `Ctrl+3` PDF · `Ctrl+4` Crop |
| Compressor | `Ctrl+O` open folder |
| PDF Tools | `Ctrl+O` open · `Ctrl+A` select all · `Del` delete · `Ctrl+Z` undo · `Ctrl+S` save · `Esc` deselect · Shift+click range · double-click preview |
| Crop | `←` `→` previous / next · `Enter` save & next · `Ctrl+S` save · `Esc` clear |

## Project structure

```text
MAKFAST_PROJECT/
├── main.py                  # App window, sidebar, home page, navigation
├── image_compressor.py      # Image Compressor tool
├── pdf_tools.py             # PDF merge / rotate / reorder / split tool
├── manual_image_cropper.py  # Manual Image Crop tool
├── ui.py                    # Shared widgets (buttons, cards, pills, drag & drop)
├── theme.py                 # Colours, fonts, logo and resource paths
├── settings.py              # Remembers settings in %APPDATA%\MAKFAST\settings.json
├── assets/                  # LOGO.png and the app icon
├── requirements.txt
├── RUN_MAKFAST.bat          # Run from source
├── build_exe.bat            # Build dist\MAKFAST\MAKFAST.exe
└── dist/MAKFAST/            # Ready-to-run app (MAKFAST.exe + _internal)
```

## Logo

The app uses `assets\LOGO.png`. To change it, replace that file, or put a `LOGO.png`
beside `MAKFAST.exe` / `main.py`.
