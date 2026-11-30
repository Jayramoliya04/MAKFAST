"""Shared MAKFAST theme, fonts and resource paths.

Every tool imports its colours from here, so the whole app looks the same.
The look is "Neon Glass": a deep navy background lit by soft neon orbs,
rounded glass panels with a bright rim, and a violet -> blue gradient. Two palettes exist (DARK and LIGHT); the one saved in settings
("app" -> "theme") is chosen when the app starts. Switching restarts the app.
"""
import os
import sys
from pathlib import Path

import settings

# ---------------------------------------------------------------------------
# Paths (work both from source and from the PyInstaller .exe)
# ---------------------------------------------------------------------------
if getattr(sys, "frozen", False):
    # Bundled resources live in the temporary _MEIPASS folder; files the user
    # places beside the .exe live in the executable's folder.
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    APP_DIR = Path(sys.executable).resolve().parent
else:
    RESOURCE_DIR = Path(__file__).resolve().parent
    APP_DIR = RESOURCE_DIR

ASSETS_DIR = RESOURCE_DIR / "assets"


def _first_existing(*candidates):
    for path in candidates:
        if path.is_file():
            return str(path)
    return str(candidates[-1])


# A LOGO.png beside the app overrides the bundled one.
LOGO_PATH = _first_existing(
    APP_DIR / "LOGO.png",
    APP_DIR / "assets" / "LOGO.png",
    ASSETS_DIR / "LOGO.png",
)
ICON_PATH = _first_existing(ASSETS_DIR / "icon.ico", APP_DIR / "assets" / "icon.ico")

APP_NAME = "MAKFAST"
APP_VERSION = "2.0"


def mix(color, base, amount):
    """Blend `color` into `base` (0 = base, 1 = color). Tk has no alpha."""
    c = [int(color[i:i + 2], 16) for i in (1, 3, 5)]
    b = [int(base[i:i + 2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(bv + (cv - bv) * amount):02X}" for cv, bv in zip(c, b))


# ---------------------------------------------------------------------------
# Palettes
# ---------------------------------------------------------------------------
DARK = dict(
    BG="#070818", SIDEBAR="#111329", SURFACE="#111329", SURFACE_2="#1B1E3B",
    SURFACE_3="#272B50", INPUT_BG="#0B0D20", BORDER="#22264A", BORDER_STRONG="#343A68",
    ACCENT="#8B5CF6", ACCENT_2="#22D3EE", ACCENT_HOVER="#A78BFA", ACCENT_PRESSED="#6D28D9",
    ON_ACCENT="#FFFFFF", CYAN="#22D3EE", ON_CYAN="#04121A",
    TEXT="#EEF0FF", TEXT_2="#A3A8D1", TEXT_3="#6B7099",
    SUCCESS="#34D399", WARNING="#FBBF24", DANGER="#F43F5E", INFO="#38BDF8",
    ON_SUCCESS="#03140D", ON_DANGER="#16040A",
    SUCCESS_HOVER="#6EE7B7", SUCCESS_PRESSED="#10B981",
    DANGER_HOVER="#FB7185", DANGER_PRESSED="#E11D48",
    GRADIENT=("#7C3AED", "#2563EB"),                 # buttons, active menu, progress
    TITLE_GRADIENT=("#FFFFFF", "#C4B5FD", "#67E8F9"),  # big headings
    GRID="#0C0E22",                                  # unused (kept for old code)
    # soft neon light "orbs" behind the glass
    GLOW_TOP=("#7C3AED", 0.55), GLOW_BOTTOM=("#0891B2", 0.38), GLOW_THIRD=("#DB2777", 0.20),
    GLOW_ALPHA=0.70,                                 # neon glow around shapes
    TILE_FILL=(255, 255, 255, 16),                   # frosted glass tint on the home page
    GLASS_EDGE_TOP="#4A4F86", GLASS_EDGE="#262A50",  # glass rim: bright top, dim sides
    # each tool gets its own colour in the menu and on the home page
    TOOL_COLORS={"home": "#FBBF24", "compressor": "#38BDF8",
                 "pdf": "#F472B6", "cropper": "#34D399"},
    LOGO_COLOR="#8B5CF6",
    SOURCE_COLORS=["#A78BFA", "#22D3EE", "#34D399", "#FBBF24",
                   "#F472B6", "#38BDF8", "#FB923C"],
)

LIGHT = dict(
    BG="#ECEEFA", SIDEBAR="#FBFBFF", SURFACE="#FBFBFF", SURFACE_2="#EDEFFA",
    SURFACE_3="#DFE2F4", INPUT_BG="#F5F6FD", BORDER="#DDE1F2", BORDER_STRONG="#C5CAE6",
    ACCENT="#6D28D9", ACCENT_2="#0891B2", ACCENT_HOVER="#5B21B6", ACCENT_PRESSED="#4C1D95",
    ON_ACCENT="#FFFFFF", CYAN="#0891B2", ON_CYAN="#FFFFFF",
    TEXT="#141633", TEXT_2="#4A4F75", TEXT_3="#868BAE",
    SUCCESS="#059669", WARNING="#D97706", DANGER="#E11D48", INFO="#0284C7",
    ON_SUCCESS="#FFFFFF", ON_DANGER="#FFFFFF",
    SUCCESS_HOVER="#047857", SUCCESS_PRESSED="#065F46",
    DANGER_HOVER="#BE123C", DANGER_PRESSED="#9F1239",
    GRADIENT=("#7C3AED", "#2563EB"),
    TITLE_GRADIENT=("#141633", "#6D28D9", "#0891B2"),
    GRID="#E4E7F7",
    GLOW_TOP=("#A78BFA", 0.40), GLOW_BOTTOM=("#67E8F9", 0.35), GLOW_THIRD=("#F9A8D4", 0.25),
    GLOW_ALPHA=0.30,
    TILE_FILL=(255, 255, 255, 150),
    GLASS_EDGE_TOP="#FFFFFF", GLASS_EDGE="#D9DDF0",
    TOOL_COLORS={"home": "#D97706", "compressor": "#0284C7",
                 "pdf": "#DB2777", "cropper": "#059669"},
    LOGO_COLOR="#6D28D9",
    SOURCE_COLORS=["#6D28D9", "#0891B2", "#059669", "#D97706",
                   "#DB2777", "#2563EB", "#B45309"],
)

THEME_MODE = settings.get("app", "theme", "dark")
if THEME_MODE not in ("dark", "light"):
    THEME_MODE = "dark"
IS_DARK = THEME_MODE == "dark"
_P = DARK if IS_DARK else LIGHT


def _acrylic_supported():
    """Windows 11 22H2+ can draw a blurred "acrylic" backdrop behind a window."""
    if sys.platform != "win32":
        return False
    try:
        return sys.getwindowsversion().build >= 22621
    except Exception:
        return False


# Real see-through glass: in dark mode on Windows 11 the window background is
# the blurred desktop behind it. The page background must then be pure black,
# which Windows shows as the blurred backdrop. Turn off with
# settings "app" -> "acrylic": false.
ACRYLIC_SUPPORTED = IS_DARK and _acrylic_supported()
ACRYLIC = ACRYLIC_SUPPORTED and bool(settings.get("app", "acrylic", True))
if ACRYLIC:
    # Windows lightens every colour over the backdrop, so the glass tints are
    # darker than normal and text on bright fills is dark for contrast.
    _P = dict(_P, BG="#000000", INPUT_BG="#04050C",
              SIDEBAR="#0A0C1E", SURFACE="#0A0C1E", SURFACE_2="#14172F",
              SURFACE_3="#1E2244", BORDER="#1A1E3C", BORDER_STRONG="#2A2F58",
              GRADIENT=("#5B21B6", "#1D4ED8"), ON_ACCENT="#FFFFFF",
              GLASS_EDGE_TOP="#3C4178", GLASS_EDGE="#1C2042",
              GLOW_TOP=("#7C3AED", 0.35), GLOW_BOTTOM=("#0891B2", 0.25),
              GLOW_THIRD=("#DB2777", 0.12))

BG = _P["BG"]                      # app background
SIDEBAR = _P["SIDEBAR"]            # navigation rail
SURFACE = _P["SURFACE"]            # panels (same as BG: no boxes)
SURFACE_2 = _P["SURFACE_2"]        # chips, secondary buttons, hover
SURFACE_3 = _P["SURFACE_3"]        # pressed / hovered chips
INPUT_BG = _P["INPUT_BG"]          # entries, lists, canvases
BORDER = _P["BORDER"]              # hairline dividers
BORDER_STRONG = _P["BORDER_STRONG"]

ACCENT = _P["ACCENT"]              # pink: selection, focus, crop box
ACCENT_2 = _P["ACCENT_2"]          # violet: second half of the gradient
ACCENT_HOVER = _P["ACCENT_HOVER"]
ACCENT_PRESSED = _P["ACCENT_PRESSED"]
ON_ACCENT = _P["ON_ACCENT"]        # text drawn on the gradient / accent
ACCENT_SOFT = mix(ACCENT, SURFACE, 0.16)   # tinted background for selected items
CYAN = _P["CYAN"]                  # selected segmented options, "// MODULE" tags
ON_CYAN = _P["ON_CYAN"]

TEXT = _P["TEXT"]
TEXT_2 = _P["TEXT_2"]              # secondary text
TEXT_3 = _P["TEXT_3"]              # hints, captions

SUCCESS = _P["SUCCESS"]
WARNING = _P["WARNING"]
DANGER = _P["DANGER"]
INFO = _P["INFO"]
ON_SUCCESS = _P["ON_SUCCESS"]
ON_DANGER = _P["ON_DANGER"]
SUCCESS_HOVER = _P["SUCCESS_HOVER"]
SUCCESS_PRESSED = _P["SUCCESS_PRESSED"]
DANGER_HOVER = _P["DANGER_HOVER"]
DANGER_PRESSED = _P["DANGER_PRESSED"]

GRADIENT = _P["GRADIENT"]
TITLE_GRADIENT = _P["TITLE_GRADIENT"]
GRID = _P["GRID"]
GLOW_TOP = _P["GLOW_TOP"]
GLOW_BOTTOM = _P["GLOW_BOTTOM"]
GLOW_THIRD = _P["GLOW_THIRD"]
GLOW_ALPHA = _P["GLOW_ALPHA"]
TILE_FILL = _P["TILE_FILL"]
GLASS_EDGE_TOP = _P["GLASS_EDGE_TOP"]   # bright top rim of glass panels
GLASS_EDGE = _P["GLASS_EDGE"]           # rim on the sides / bottom

TOOL_COLORS = _P["TOOL_COLORS"]    # per-tool colour: menu icons + home tiles
LOGO_COLOR = _P["LOGO_COLOR"]
SOURCE_COLORS = _P["SOURCE_COLORS"]  # PDF tools: one colour per source file


def tool_color(key):
    return TOOL_COLORS.get(key, ACCENT)


def tool_soft(key, base=SURFACE):
    """A faint tint of the tool's colour, for active / badge backgrounds."""
    return mix(tool_color(key), base, 0.16)


# ---------------------------------------------------------------------------
# Fonts
# ---------------------------------------------------------------------------
def _installed_fonts():
    """{registry name: font file path} for installed Windows fonts."""
    found = {}
    if sys.platform != "win32":
        return found
    import winreg
    key_path = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts"
    windir = os.environ.get("WINDIR", r"C:\Windows")
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, key_path) as key:
                i = 0
                while True:
                    try:
                        name, value, _type = winreg.EnumValue(key, i)
                    except OSError:
                        break
                    i += 1
                    path = value if os.path.isabs(str(value)) else os.path.join(windir, "Fonts", str(value))
                    found.setdefault(name.split(" (")[0], path)
        except OSError:
            continue
    return found


_FONTS = _installed_fonts()

# Gill Sans MT ships with MS Office. It has no semibold cut, so "semibold"
# text uses its bold weight. PCs without it fall back to Segoe UI.
if "Gill Sans MT" in _FONTS:
    FONT = "Gill Sans MT"
    FONT_SEMI = "Gill Sans MT"
    SEMI_WEIGHT = "bold"
    FONT_FILE = _FONTS.get("Gill Sans MT")
    FONT_FILE_BOLD = _FONTS.get("Gill Sans MT Bold", FONT_FILE)
else:
    FONT = "Segoe UI"
    FONT_SEMI = "Segoe UI Semibold"
    SEMI_WEIGHT = "normal"
    FONT_FILE = _FONTS.get("Segoe UI")
    FONT_FILE_BOLD = _FONTS.get("Segoe UI Bold", _FONTS.get("Segoe UI Semibold", FONT_FILE))
FONT_MONO = "Consolas"

# Backwards-compatible names used by older code
GLASS_PANEL = SURFACE
GLASS_BORDER = BORDER
BUTTON = ACCENT
BUTTON_ALT = SURFACE_2
BUTTON_HOVER = ACCENT_HOVER
WHITE = TEXT
MUTED = TEXT_2
FONT_MAIN = FONT
FONT_TECH = FONT_MONO
DEFAULT_INPUT = ""
DEFAULT_OUTPUT = ""
