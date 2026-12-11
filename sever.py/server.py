import asyncio
import json
import secrets
import socket
import pyperclip
import qrcode
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
import uvicorn

app = FastAPI()
TOKEN = secrets.token_urlsafe(16)
PORT = 8765
connected_clients: set[WebSocket] = set()
last_clipboard = ""

def get_local_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    finally:
        s.close()

def print_pairing_qr(ip: str):
    payload = json.dumps({"url": f"ws://{ip}:{PORT}/ws", "token": TOKEN})
    qr = qrcode.QRCode(border=1)
    qr.add_data(payload)
    qr.make(fit=True)
    print(f"\nScan to pair ({ip}:{PORT}):")
    qr.print_ascii(invert=True)

async def watch_desktop_clipboard():
    global last_clipboard
    last_clipboard = pyperclip.paste()
    while True:
        await asyncio.sleep(0.5)
        try:
            current = pyperclip.paste()
            if current and current != last_clipboard:
                last_clipboard = current
                msg = json.dumps({"type": "clip", "text": current})
                for client in list(connected_clients):
                    await client.send_text(msg)
        except Exception:
            pass

@app.on_event("startup")
async def startup_event():
    ip = get_local_ip()
    print_pairing_qr(ip)
    asyncio.create_task(watch_desktop_clipboard())

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket, token: str = ""):
    global last_clipboard
    if token != TOKEN:
        await ws.close(code=1008)
        return
    await ws.accept()
    connected_clients.add(ws)
    print("Phone connected!")
    try:
        while True:
            raw = await ws.receive_text()
            data = json.loads(raw)
            if data.get("type") == "clip":
                # Update last_clipboard first so the watcher doesn't echo it back
                last_clipboard = data["text"]
                pyperclip.copy(data["text"])
                print(f"Copied from phone ({len(data['text'])} chars)")
    except WebSocketDisconnect:
        connected_clients.discard(ws)
        print("Phone disconnected")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=PORT)