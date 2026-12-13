import asyncio
import hashlib
import hmac
import json
import os
import secrets
import time
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass

import pyperclip
import uvicorn
from fastapi import FastAPI, Query, WebSocket, WebSocketDisconnect, status

from discovery import ClipyDiscovery

PORT = int(os.getenv("CLIPY_PORT", "8765"))
POLL_INTERVAL = 0.4  # seconds
MAX_HISTORY = 20
SESSION_TOKEN = os.getenv("CLIPY_TOKEN") or secrets.token_urlsafe(24)


@dataclass
class ClipItem:
    id: str
    text: str
    source: str
    timestamp: float


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class ConnectionManager:
    def __init__(self) -> None:
        self.active: set[WebSocket] = set()
        self.history: deque[ClipItem] = deque(maxlen=MAX_HISTORY)
        self.last_hash: str = ""
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.active.add(ws)
        # Send current history snapshot on connect
        await ws.send_json(
            {
                "type": "history",
                "items": [asdict(item) for item in self.history],
            }
        )

    def disconnect(self, ws: WebSocket) -> None:
        self.active.discard(ws)

    async def broadcast_clip(
        self, text: str, source: str, exclude: WebSocket | None = None
    ) -> None:
        if not text:
            return

        digest = content_hash(text)
        async with self._lock:
            if digest == self.last_hash:
                return
            self.last_hash = digest

            # Update local desktop clipboard if the clip came from mobile
            if source != "desktop":
                try:
                    await asyncio.to_thread(pyperclip.copy, text)
                except pyperclip.PyperclipException as exc:
                    print(f"[clipboard] write error: {exc}")

            item = ClipItem(
                id=digest[:12],
                text=text,
                source=source,
                timestamp=time.time(),
            )
            self.history.appendleft(item)

        payload = {"type": "clip", "item": asdict(item)}
        dead: list[WebSocket] = []
        for ws in list(self.active):
            if ws is exclude:
                continue
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)

        for ws in dead:
            self.disconnect(ws)


manager = ConnectionManager()


async def watch_desktop_clipboard(stop_event: asyncio.Event) -> None:
    # Seed initial clipboard so startup doesn't unexpectedly push old data
    try:
        initial = await asyncio.to_thread(pyperclip.paste)
        if initial:
            manager.last_hash = content_hash(initial)
    except pyperclip.PyperclipException:
        pass

    while not stop_event.is_set():
        try:
            current = await asyncio.to_thread(pyperclip.paste)
            if current and content_hash(current) != manager.last_hash:
                await manager.broadcast_clip(current, source="desktop")
        except pyperclip.PyperclipException:
            pass
        except asyncio.CancelledError:
            break
        except Exception as exc:
            print(f"[watcher] unexpected error: {exc}")

        await asyncio.sleep(POLL_INTERVAL)


@asynccontextmanager
async def lifespan(app: FastAPI):
    discovery = ClipyDiscovery(port=PORT, token=SESSION_TOKEN)
    await discovery.start()
    discovery.print_pairing_qr()

    stop_event = asyncio.Event()
    watcher_task = asyncio.create_task(watch_desktop_clipboard(stop_event))
    try:
        yield
    finally:
        stop_event.set()
        watcher_task.cancel()
        try:
            await watcher_task
        except asyncio.CancelledError:
            pass
        await discovery.stop()


app = FastAPI(title="clipy-server", version="2.0.0", lifespan=lifespan)


@app.get("/health")
async def health():
    return {"status": "ok", "clients": len(manager.active)}


@app.websocket("/ws")
async def websocket_endpoint(
    ws: WebSocket,
    token: str = Query(default=""),
    device: str = Query(default="android"),
):
    if not hmac.compare_digest(token, SESSION_TOKEN):
        await ws.close(code=status.WS_1008_POLICY_VIOLATION, reason="Invalid token")
        return

    await manager.connect(ws)
    print(f"[ws] connected: {device} ({len(manager.active)} active)")

    try:
        while True:
            raw = await ws.receive_text()
            data = json.loads(raw)
            msg_type = data.get("type")

            if msg_type == "clip":
                text = data.get("text", "")
                if isinstance(text, str) and text.strip():
                    await manager.broadcast_clip(text, source=device, exclude=ws)
            elif msg_type == "ping":
                await ws.send_json({"type": "pong", "ts": time.time()})
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        print(f"[ws] error ({device}): {exc}")
    finally:
        manager.disconnect(ws)
        print(f"[ws] disconnected: {device} ({len(manager.active)} active)")


if __name__ == "__main__":
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=PORT,
        log_level="warning",
    )