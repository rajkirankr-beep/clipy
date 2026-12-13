# clipy

**Zero-cloud, bidirectional local-network clipboard sync between Desktop (Windows/Linux) and Android.**

`clipy` turns your local Wi-Fi or mobile hotspot into an encrypted-handshake clipboard bridge. Copy code snippets, URLs, or text on your PC and get them on your Android device within milliseconds—or push text and links from your phone straight into your desktop system clipboard with zero third-party servers, accounts, or internet dependency.

---

## Core Features

- **Real-Time Bidirectional Sync:** Desktop clipboard changes are detected via SHA-256 content hashing (preventing echo loops) and broadcast over WebSockets; Android clips write directly to the host OS clipboard.
- **Zero-Conf mDNS Discovery (`_clipy._tcp.local.`):** Automatically advertises the server on the local subnet via `zeroconf` without relying on static IP reservations.
- **Session Token Handshake & QR Pairing:** Generates a cryptographic URL-safe bearer token (`secrets.token_urlsafe`) on startup, encodes connection metadata into a terminal ASCII QR code, and validates every WebSocket handshake with constant-time `hmac.compare_digest` checks.
- **Persistent Mobile Credentials:** Stores paired host details and session tokens inside Android's hardware-backed keystore via `expo-secure-store`, with automatic WebSocket reconnection.
- **Rolling Snippet History:** Maintains a 20-item in-memory history snapshot synced immediately on client connect for one-tap re-copying.

---

## Architecture