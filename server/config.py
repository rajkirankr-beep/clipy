import json
import os
import secrets
import sys
from pathlib import Path

try:
    import winreg
except ImportError:
    winreg = None  # Non-Windows fallback

APP_NAME = "clipy"
RUN_KEY_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"


def get_config_dir() -> Path:
    base = os.getenv("APPDATA")
    if base:
        path = Path(base) / APP_NAME
    else:
        path = Path.home() / ".config" / APP_NAME
    path.mkdir(parents=True, exist_ok=True)
    return path


CONFIG_FILE = get_config_dir() / "config.json"


def load_or_create_config() -> dict:
    default_cfg = {
        "port": int(os.getenv("CLIPY_PORT", "8765")),
        "token": os.getenv("CLIPY_TOKEN") or secrets.token_urlsafe(24),
    }

    if CONFIG_FILE.exists():
        try:
            saved = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            if saved.get("token"):
                default_cfg["token"] = saved["token"]
            if saved.get("port"):
                default_cfg["port"] = int(saved["port"])
        except Exception:
            pass

    save_config(default_cfg)
    return default_cfg


def save_config(cfg: dict) -> None:
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def rotate_token() -> str:
    cfg = load_or_create_config()
    cfg["token"] = secrets.token_urlsafe(24)
    save_config(cfg)
    return cfg["token"]


def _startup_command() -> str:
    """Return the exact command Windows should execute at login."""
    if getattr(sys, "frozen", False):
        # Running as a compiled PyInstaller .exe
        return f'"{sys.executable}"'

    tray_script = Path(__file__).resolve().parent / "tray.py"
    python_exe = Path(sys.executable)
    # Prefer pythonw.exe so no console window flashes on login
    pythonw = python_exe.with_name("pythonw.exe")
    launcher = pythonw if pythonw.exists() else python_exe
    return f'"{launcher}" "{tray_script}"'


def is_autostart_enabled() -> bool:
    if winreg is None:
        return False
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_READ) as key:
            winreg.QueryValueEx(key, APP_NAME)
            return True
    except FileNotFoundError:
        return False
    except OSError:
        return False


def set_autostart(enabled: bool) -> bool:
    if winreg is None:
        return False
    try:
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_SET_VALUE
        ) as key:
            if enabled:
                winreg.SetValueEx(key, APP_NAME, 0, winreg.REG_SZ, _startup_command())
            else:
                try:
                    winreg.DeleteValue(key, APP_NAME)
                except FileNotFoundError:
                    pass
        return True
    except OSError as exc:
        print(f"[autostart] registry error: {exc}")
        return False