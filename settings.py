"""Tiny JSON settings store so every tool remembers its last choices.

Saved at %APPDATA%\\MAKFAST\\settings.json (or ~/.makfast on other systems).
"""
import json
import os
from pathlib import Path

_base = os.environ.get("APPDATA")
SETTINGS_DIR = Path(_base) / "MAKFAST" if _base else Path.home() / ".makfast"
SETTINGS_FILE = SETTINGS_DIR / "settings.json"

_data = None


def _load():
    global _data
    if _data is None:
        try:
            with open(SETTINGS_FILE, "r", encoding="utf-8") as fh:
                loaded = json.load(fh)
            _data = loaded if isinstance(loaded, dict) else {}
        except (OSError, ValueError):
            _data = {}
    return _data


def get(section, key, default=None):
    value = _load().get(section, {})
    if not isinstance(value, dict):
        return default
    return value.get(key, default)


def set_many(section, **values):
    data = _load()
    block = data.get(section)
    if not isinstance(block, dict):
        block = {}
        data[section] = block
    block.update(values)
    save()


def save():
    try:
        SETTINGS_DIR.mkdir(parents=True, exist_ok=True)
        tmp = SETTINGS_FILE.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(_load(), fh, indent=2)
        os.replace(tmp, SETTINGS_FILE)
    except OSError:
        pass  # settings are a convenience; never crash the app over them
