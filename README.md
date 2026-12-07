# G11 SCB // Bunker Escape Room Control Panel

A 5-station digital bunker control panel built for the **G11 SCB** Escape Room, ready for instant deployment on **Vercel**.

## Station 01: Symbol Equation Blast Door Lock
- **Physical Room Clues (6 Equations scattered in the room):**
  1. `☢️ + ☢️ = 10`  *(☢️ = 5)*
  2. `☢️ + ⚙️ = 12`  *(⚙️ = 7)*
  3. `⚙️ + 🔺 = 15`  *(🔺 = 8)*
  4. `🔺 + ☣️ = 13`  *(☣️ = 5)*
  5. `☣️ + ❄️ = 11`  *(❄️ = 6)*
  6. `❄️ + ❄️ = 12`  *(❄️ = 6)*
- **Door Sequence on Terminal:** `☢️ ⚙️ 🔺 ☣️ ❄️ ☢️`
- **Unlock Code:** `578565`

## Stations 02 – 05: Multi-Station Placeholders
- Each station (`#station-1` through `#station-5`) can be opened on a dedicated laptop/tablet at that physical station.
- Use the **🔓 STATION UNLOCKED / 🔒 STATION LOCKED** button in the top-right header to lock a laptop to its assigned station so players cannot switch stations manually.
- Placeholder stations 2–5 include a live **Crew Configurator** and are ready to be replaced with custom mini-games as your team finalizes Challenges 2–5.

## Deploying to Vercel
1. Push the `d:\server\g11scb-bunker` folder to a GitHub repository, OR run:
   ```bash
   npx.cmd vercel
   ```
   inside `d:\server\g11scb-bunker`.
2. Vercel will automatically detect `index.html` and `vercel.json` and deploy instantly with zero build configuration required.

## 5-Device Multi-Camera Background CCTV System
Stream up to **5 station devices (`CAM-01` – `CAM-05`) simultaneously to 1 monitoring device at once**, while players play the station challenges on those devices in the foreground (or while tabs run in the background).

### Running the Server in the Background
```bash
npm run start:bg   # Start detached background server (logs to g11scb-server.log)
npm run status:bg  # Check background server PID & health
npm run logs:bg    # Tail recent background server logs
npm run stop:bg    # Stop background server
```
For LAN tablets/phones, browsers require HTTPS for camera (`getUserMedia`) access. Place `certs/key.pem` and `certs/cert.pem` (or pass `--https` / deploy to Vercel / Cloudflare Tunnel) to serve over HTTPS.

### Device Setup
- **5 Station Devices (Background Camera + Station Game):**
  Open `/#station-1&cctv=1` through `/#station-5&cctv=1` (or enable **Start Background CCTV Uplink** inside **Crew Backend → Tab 4: CCTV Surveillance**). The camera streams in the background via WebRTC + Web Worker + Wake Lock + silent keep-alive without interrupting gameplay.
- **Dedicated Covert Camera Node (Low-Power / Black-Screen Saver):**
  Open `/#cam-1` through `/#cam-5` on a spare phone/tablet to run a dedicated background camera node with a black-screen battery saver.
- **1 Monitoring Device (5-Feed Live Wall):**
  Open `/#cctv` (or open **Crew Backend → Tab 4: CCTV Surveillance → Full-Screen CCTV Wall**) and authenticate with the operator passcode to view all 5 camera feeds live at once.
