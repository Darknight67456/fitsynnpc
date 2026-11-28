# FitSync Module 4 — ESP32-CAM Hardware Setup, Pin Verification & Flashing Guide

> **Hardware Verification Gate:** Do **not** wire external LEDs or flash firmware until you physically inspect your ESP32-CAM board and confirm its exact model, flash size, PSRAM chip, and USB-to-UART adapter.

---

## 1. Pre-Flashing Hardware Verification Checklist

Inspect the silkscreen on your board and check `esptool` output before selecting a `platformio.ini` environment:

| Check | How to Verify | Supported Profiles in `hardware/esp32-cam/platformio.ini` |
|---|---|---|
| **Board Model** | Read PCB silkscreen (`ESP32-CAM AI-Thinker`, `Freenove ESP32-S3-WROOM`, or `XIAO ESP32S3 Sense`) | `ai_thinker_esp32_cam`, `freenove_esp32_s3_cam`, `xiao_esp32s3_sense` |
| **Camera Sensor** | Ribbon printed `OV2640` (standard 2 MP) or `OV3660` | OV2640 tested default (`FRAMESIZE_SVGA` 800×600, quality 12) |
| **Flash Size** | Run `esptool.py flash_id` (typically 4 MB on AI-Thinker, 8–16 MB on S3) | `huge_app.csv` partition table requires >= 4 MB flash |
| **PSRAM** | Look for IPS6404 / ESP-PSRAM64H chip or check boot log `PSRAM=YES` | Auto-detected at runtime (`psramFound()`): `SVGA` with PSRAM, auto-downgraded to `VGA` without PSRAM |
| **Power Supply** | Stable **5 V, >= 1 A** supply (avoid weak 3.3 V FTDI rails during Wi-Fi TX + JPEG capture to prevent brownout resets) | Feed 5 V pin directly |

---

## 2. Board Pinouts & GPIO Restrictions

### 2.1 Profile A — AI-Thinker ESP32-CAM (Default Profile)

**Camera Pins (hardwired on PCB — do not reuse):**  
`PWDN=32`, `XCLK=0`, `SIOD=26`, `SIOC=27`, `Y9=35`, `Y8=34`, `Y7=39`, `Y6=36`, `Y5=21`, `Y4=19`, `Y3=18`, `Y2=5`, `VSYNC=25`, `HREF=23`, `PCLK=22`.

**Critical AI-Thinker GPIO Restrictions:**
- **GPIO 0**: Bootloader strapping pin AND camera `XCLK` — pull LOW to GND **only** while flashing, then disconnect before pressing RST.
- **GPIO 1 / GPIO 3**: UART0 (`U0TXD` / `U0RXD`) — used for flashing and serial monitor.
- **GPIO 4**: Connected to the high-brightness white onboard flash LED (high current draw — do not use as continuous indicator).
- **GPIO 33**: Onboard small red LED (**active LOW**).
- **GPIO 2, 12, 13, 14, 15**: Shared with the MicroSD card slot. **Remove any SD card** if attaching the 4 optional external status LEDs.
- **GPIO 12 (MTDI strapping pin)**: Must stay **LOW at boot** (sets flash voltage to 3.3 V). Wiring an LED anode to GPIO 12 through a 330 Ω resistor to GND keeps it pulled LOW at boot and is safe; **never** wire GPIO 12 active-LOW to 3.3 V!

#### Optional External LED Wiring Table (AI-Thinker ESP32-CAM, `FITSYNC_ENABLE_STATUS_LEDS=1`)

| LED Colour | Meaning | ESP32-CAM Pin | Resistor | Wiring Polarity |
|---|---|---|---|---|
| **Green** | Connected & Ready | `GPIO 14` | 330 Ω | GPIO 14 → 330 Ω → LED Anode (+), Cathode (−) → GND |
| **Blue** | Capturing / Uploading | `GPIO 13` | 330 Ω | GPIO 13 → 330 Ω → LED Anode (+), Cathode (−) → GND |
| **Yellow** | AI Processing | `GPIO 15` | 330 Ω | GPIO 15 → 330 Ω → LED Anode (+), Cathode (−) → GND |
| **Red** | Error / Disconnected | `GPIO 12` | 330 Ω | GPIO 12 → 330 Ω → LED Anode (+), Cathode (−) → GND (keeps boot LOW) |
| **Onboard Red** | Fallback activity/error blink | `GPIO 33` | Built-in | Active LOW (no wiring required when `FITSYNC_ENABLE_STATUS_LEDS=0`) |

### 2.2 Profile B — Freenove ESP32-S3-WROOM CAM

| LED Colour | Meaning | ESP32-S3 Pin | Resistor | Notes |
|---|---|---|---|---|
| **Green** | Connected & Ready | `GPIO 41` | 330 Ω | Free GPIO (avoids OPI PSRAM 35–37 & strapping 0, 3, 45, 46) |
| **Blue** | Capturing / Uploading | `GPIO 42` | 330 Ω | Free GPIO |
| **Yellow** | AI Processing | `GPIO 1` | 330 Ω | Free GPIO |
| **Red** | Error / Disconnected | `GPIO 2` | 330 Ω | Shared with onboard LED |

### 2.3 Profile C — Seeed Studio XIAO ESP32S3 Sense

| LED Colour | Meaning | XIAO Pad / GPIO | Resistor |
|---|---|---|---|
| **Green** | Connected & Ready | `D0` (`GPIO 1`) | 330 Ω |
| **Blue** | Capturing / Uploading | `D1` (`GPIO 2`) | 330 Ω |
| **Yellow** | AI Processing | `D2` (`GPIO 3`) | 330 Ω |
| **Red** | Error / Disconnected | `D3` (`GPIO 4`) | 330 Ω |

---

## 3. FTDI / ESP32-CAM-MB Flashing Wiring (AI-Thinker)

If using an **ESP32-CAM-MB** USB daughterboard, plug directly via USB. If using a separate **FT232RL / CP2102 USB-TTL adapter** (set jumper to **5 V** for power, **3.3 V** logic):

| USB-TTL Adapter | AI-Thinker ESP32-CAM | Notes |
|---|---|---|
| `5V` | `5V` | Use >= 1 A USB port |
| `GND` | `GND` | Common ground |
| `TX` | `U0R` (GPIO 3) | Cross-connected |
| `RX` | `U0T` (GPIO 1) | Cross-connected |
| — | `IO0` ↔ `GND` | **Jumper ON during flashing only**; remove before pressing `RST` |

---

## 4. Fixed Camera Mount Guidelines (Initial Prototype)

- Mount the ESP32-CAM rigidly on a tripod or fitting-room mirror frame at **chest height (~1.3–1.4 m)** facing the standing area.
- Maintain **1.8–2.5 m** distance from the subject so the full outfit (head to shoes) fits inside the 4:3 `SVGA` (800×600) frame.
- Use even front lighting (avoid strong backlight from a window directly behind the user).
- Keep the lens clean and verify orientation (vertical/portrait vs horizontal) before taking evaluation captures.
- *Wearable electronics integration is intentionally deferred as an optional future enhancement.*

---

## 5. Step-by-Step Flashing & Provisioning Guide

### 5.1 Using PlatformIO (Recommended)

```bash
cd hardware/esp32-cam
cp include/fitsync_config.example.h include/fitsync_config.h
# Edit include/fitsync_config.h: set FITSYNC_HARDWARE_VERIFIED=1, Wi-Fi, FastAPI URL
pio run -e ai_thinker_esp32_cam
pio run -e ai_thinker_esp32_cam -t upload
pio device monitor -b 115200
```

### 5.2 Runtime Provisioning Over Serial (No Secrets in Source)

After booting, open the 115200-baud serial monitor and send:

```text
wifi <Your2.4GHzSSID> <YourPassword>
server http://<FastAPI-LAN-IP>:8000
pair <6-char-pairing-code-from-FitSync-UI>
status
```

- Credentials and the scoped `device_token` are stored in ESP32 NVS (`Preferences`).
- To clear credentials when transferring hardware, run `reset` over serial.

---

## 6. Hardware Validation Status

- **Physical flashing & LED wiring test:** `NOT TESTED` (requires physical ESP32-CAM hardware verification by the user).
- **Firmware build & core logic unit tests:** Recorded in Phase 1 report and `docs/module4/MODULE4_TEST_REPORT.md`.
