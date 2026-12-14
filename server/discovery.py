import json
import socket
import qrcode
from PIL import Image
from zeroconf import IPVersion, ServiceInfo
from zeroconf.asyncio import AsyncZeroconf


def get_lan_ip() -> str:
    """Resolve the active LAN IPv4 address used for default routing."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        sock.close()


def build_pairing_payload(port: int, token: str, service_name: str | None = None) -> dict:
    hostname = socket.gethostname()
    return {
        "app": "clipy",
        "v": 2,
        "host": hostname,
        "ip": get_lan_ip(),
        "port": port,
        "token": token,
        "service": service_name or f"clipy-{hostname}",
    }


def generate_qr_pil_image(port: int, token: str, box_size: int = 8) -> Image.Image:
    """Render a crisp PIL Image of the pairing QR code for the Tkinter popup."""
    payload = json.dumps(build_pairing_payload(port, token), separators=(",", ":"))
    qr = qrcode.QRCode(
        version=1,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=box_size,
        border=2,
    )
    qr.add_data(payload)
    qr.make(fit=True)
    return qr.make_image(fill_color="#101214", back_color="#FFFFFF").convert("RGB")


class ClipyDiscovery:
    def __init__(self, port: int, token: str, service_name: str | None = None):
        self.port = port
        self.token = token
        self.ip = get_lan_ip()
        self.hostname = socket.gethostname()
        self.service_name = service_name or f"clipy-{self.hostname}"
        self.service_type = "_clipy._tcp.local."
        self.aiozc: AsyncZeroconf | None = None
        self.info: ServiceInfo | None = None

    async def start(self) -> None:
        self.aiozc = AsyncZeroconf(ip_version=IPVersion.V4Only)
        self.info = ServiceInfo(
            type_=self.service_type,
            name=f"{self.service_name}.{self.service_type}",
            addresses=[socket.inet_aton(self.ip)],
            port=self.port,
            properties={
                "version": "2",
                "host": self.hostname,
                "ws_path": "/ws",
            },
            server=f"{self.hostname}.local.",
        )
        await self.aiozc.async_register_service(self.info)

    async def stop(self) -> None:
        if self.aiozc and self.info:
            await self.aiozc.async_unregister_service(self.info)
            await self.aiozc.async_close()