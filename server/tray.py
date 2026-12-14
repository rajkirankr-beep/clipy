import socket
import threading
import tkinter as tk
from tkinter import messagebox

import pyperclip
import pystray
import uvicorn
from PIL import Image, ImageDraw, ImageTk

import os
import socket
import sys

# pythonw.exe sets sys.stdout and sys.stderr to None; redirect them so Uvicorn's logger never crashes
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")


import main as server_main
from config import (
    CONFIG_FILE,
    is_autostart_enabled,
    rotate_token,
    set_autostart,
)
from discovery import generate_qr_pil_image, get_lan_ip


def create_tray_icon_image(paused: bool = False) -> Image.Image:
    """Draw a crisp 64x64 dark-charcoal + electric-lime clipy icon."""
    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded dark badge
    draw.rounded_rectangle([2, 2, 62, 62], radius=16, fill="#101214", outline="#30363D", width=2)

    accent = "#FF7B72" if paused else "#E2FF32"
    # Stylized clipboard silhouette
    draw.rounded_rectangle([18, 16, 46, 50], radius=5, outline=accent, width=4)
    draw.rounded_rectangle([25, 11, 39, 19], radius=3, fill=accent)
    return img


class ClipyTrayApp:
    def __init__(self) -> None:
        self.root = tk.Tk()
        self.root.withdraw()  # Hide root window; tray controls visibility
        self.qr_window: tk.Toplevel | None = None
        self.qr_photo: ImageTk.PhotoImage | None = None
        self.status_label: tk.Label | None = None
        self.ip_label: tk.Label | None = None

        self.uvicorn_server: uvicorn.Server | None = None
        self.tray_icon: pystray.Icon | None = None

    # --- FastAPI Server Thread ---
    def start_server_thread(self) -> None:
        config = uvicorn.Config(
            server_main.app,
            host="0.0.0.0",
            port=server_main.PORT,
            log_level="warning",
        )
        self.uvicorn_server = uvicorn.Server(config)
        # Disable Uvicorn signal handlers since it runs in a background thread
        self.uvicorn_server.install_signal_handlers = lambda: None
        thread = threading.Thread(target=self.uvicorn_server.run, daemon=True)
        thread.start()

    # --- Tkinter QR Pairing Popup (Main Thread) ---
    def show_qr_popup(self) -> None:
        if self.qr_window is not None and self.qr_window.winfo_exists():
            self._refresh_qr_popup()
            self.qr_window.deiconify()
            self.qr_window.lift()
            self.qr_window.focus_force()
            return

        win = tk.Toplevel(self.root)
        win.title("clipy — Pair Android Device")
        win.configure(bg="#101214")
        win.resizable(False, False)

        # Hide window instead of destroying on close button click
        win.protocol("WM_DELETE_WINDOW", win.withdraw)

        frame = tk.Frame(win, bg="#101214", padx=24, pady=20)
        frame.pack()

        tk.Label(
            frame,
            text="clipy",
            font=("Segoe UI", 20, "bold"),
            fg="#F0F6FC",
            bg="#101214",
        ).pack()

        self.status_label = tk.Label(
            frame,
            text="",
            font=("Segoe UI", 10),
            fg="#E2FF32",
            bg="#101214",
        )
        self.status_label.pack(pady=(2, 14))

        qr_card = tk.Frame(frame, bg="#FFFFFF", padx=10, pady=10)
        qr_card.pack()
        self.qr_img_label = tk.Label(qr_card, bg="#FFFFFF")
        self.qr_img_label.pack()

        self.ip_label = tk.Label(
            frame,
            text="",
            font=("Consolas", 10),
            fg="#8B949E",
            bg="#101214",
        )
        self.ip_label.pack(pady=(14, 12))

        btn_row = tk.Frame(frame, bg="#101214")
        btn_row.pack(fill="x")

        tk.Button(
            btn_row,
            text="Copy Token",
            command=self.copy_token,
            bg="#21262D",
            fg="#F0F6FC",
            activebackground="#30363D",
            activeforeground="#FFFFFF",
            relief="flat",
            padx=12,
            pady=6,
            cursor="hand2",
        ).pack(side="left", expand=True, fill="x", padx=(0, 6))

        tk.Button(
            btn_row,
            text="Rotate Token",
            command=self.on_rotate_token,
            bg="#21262D",
            fg="#FF7B72",
            activebackground="#30363D",
            activeforeground="#FF7B72",
            relief="flat",
            padx=12,
            pady=6,
            cursor="hand2",
        ).pack(side="right", expand=True, fill="x", padx=(6, 0))

        self.qr_window = win
        self._refresh_qr_popup()

        # Center on screen
        win.update_idletasks()
        w, h = win.winfo_width(), win.winfo_height()
        x = (win.winfo_screenwidth() // 2) - (w // 2)
        y = (win.winfo_screenheight() // 2) - (h // 2)
        win.geometry(f"{w}x{h}+{x}+{y}")

    def _refresh_qr_popup(self) -> None:
        pil_img = generate_qr_pil_image(
            port=server_main.PORT,
            token=server_main.SESSION_TOKEN,
            box_size=7,
        )
        self.qr_photo = ImageTk.PhotoImage(pil_img)
        self.qr_img_label.configure(image=self.qr_photo)

        clients = len(server_main.manager.active)
        state = "Paused" if server_main.manager.paused else f"Active • {clients} device(s) connected"
        if self.status_label:
            self.status_label.configure(
                text=state,
                fg="#FF7B72" if server_main.manager.paused else "#E2FF32",
            )
        if self.ip_label:
            self.ip_label.configure(
                text=f"{socket.gethostname()}  •  {get_lan_ip()}:{server_main.PORT}"
            )

    def copy_token(self) -> None:
        pyperclip.copy(server_main.SESSION_TOKEN)
        if self.tray_icon:
            self.tray_icon.notify("Session token copied to clipboard.", "clipy")

    def on_rotate_token(self) -> None:
        if not messagebox.askyesno(
            "Rotate Session Token?",
            "This will generate a new token and disconnect currently paired devices until you re-scan the QR code.",
            parent=self.qr_window,
        ):
            return
        new_token = rotate_token()
        server_main.SESSION_TOKEN = new_token
        self._refresh_qr_popup()
        if self.tray_icon:
            self.tray_icon.notify("Token rotated. Scan the updated QR code.", "clipy")

    # --- Tray Menu Callbacks ---
    def _on_tray_show_qr(self, icon, item) -> None:
        self.root.after(0, self.show_qr_popup)

    def _on_tray_toggle_pause(self, icon, item) -> None:
        server_main.manager.paused = not server_main.manager.paused
        icon.icon = create_tray_icon_image(paused=server_main.manager.paused)
        icon.update_menu()
        if self.qr_window and self.qr_window.winfo_exists():
            self.root.after(0, self._refresh_qr_popup)

    def _on_tray_toggle_autostart(self, icon, item) -> None:
        current = is_autostart_enabled()
        set_autostart(not current)
        icon.update_menu()

    def _on_tray_quit(self, icon, item) -> None:
        icon.stop()
        if self.uvicorn_server:
            self.uvicorn_server.should_exit = True
        self.root.after(0, self.root.quit)

    def start_tray_thread(self) -> None:
        menu = pystray.Menu(
            pystray.MenuItem(
                "Show Pairing QR",
                self._on_tray_show_qr,
                default=True,  # Left-clicking or double-clicking the tray icon opens QR
            ),
            pystray.MenuItem(
                "Pause Sync",
                self._on_tray_toggle_pause,
                checked=lambda item: server_main.manager.paused,
            ),
            pystray.MenuItem(
                "Start on Windows Boot",
                self._on_tray_toggle_autostart,
                checked=lambda item: is_autostart_enabled(),
            ),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Copy Session Token", lambda icon, item: self.copy_token()),
            pystray.MenuItem("Quit clipy", self._on_tray_quit),
        )

        self.tray_icon = pystray.Icon(
            "clipy",
            create_tray_icon_image(paused=False),
            f"clipy ({get_lan_ip()}:{server_main.PORT})",
            menu,
        )
        threading.Thread(target=self.tray_icon.run, daemon=True).start()

    def run(self) -> None:
        self.start_server_thread()
        self.start_tray_thread()
        # Show QR popup on first launch so user sees immediate visual confirmation
        self.root.after(250, self.show_qr_popup)
        self.root.mainloop()


if __name__ == "__main__":
    ClipyTrayApp().run()