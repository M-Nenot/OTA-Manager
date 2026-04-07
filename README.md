# ESP32 OTA Manager

A local-network web dashboard for managing Over-The-Air firmware updates on ESP32 (and compatible) devices. Built with React + Vite.

---

## Features

- **Multi-device management** — add, edit, and remove devices by IP address
- **Live status polling** — devices polled every 15 s, shown as online / outdated / offline
- **Firmware upload with progress** — drag-and-drop `.bin` file with real-time upload progress bar
- **Reboot verification** — after flashing, waits for device reboot and confirms the new version
- **Batch flash** — flash all outdated devices sequentially with one click
- **Confirmation dialog** — prevents accidental flashes
- **Configurable credentials** — username, password, poll interval, reboot wait via Settings panel
- **Persistent state** — devices and settings survive page refresh via `localStorage`
- **Protocol & port support** — connect over `http` or `https` on any port
- **CORS-free proxy** — requests are routed through the Vite dev server, no CORS headers needed on firmware
- **Semver-aware comparison** — `1.0` == `1.0.0`, `v1.2.3` == `1.2.3`

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| UI framework | React 18 |
| Build tool | Vite 5 |
| Proxy middleware | Node.js `http` / `https` (built into Vite plugin) |
| Styling | Pure CSS — IBM Plex Sans / Mono, dark theme |
| State persistence | `localStorage` |

---

## Requirements

### Web App

| Tool | Version |
|------|---------|
| Node.js | >= 18 |
| npm | >= 9 |

### Firmware

The ESP32 firmware must expose three HTTP endpoints with HTTP Basic Auth.
See [firmware-requirements.txt](firmware-requirements.txt) for the complete specification.

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/version` | GET | Returns `{"version":"1.0.0"}` |
| `/api/update` | POST | Accepts `multipart/form-data` field `update` containing the `.bin` |
| `/api/status` | GET | Returns sensor readings (temperatures, presence, motion flags) |

---

## Getting Started

### 1. Clone and install

```bash
git clone https://github.com/your-org/esp32-ota-manager.git
cd esp32-ota-manager
npm install
