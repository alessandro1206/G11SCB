# G11 SCB // Station 03 Bunker Escape Room Control Panel

A single-station digital bunker control panel built for the **G11 SCB** Escape Room (**Station 03: Simple Circuit & Conductor Lab**), ready for instant deployment on **Vercel**.

## Station 03: Simple Circuit & Conductor Lab
- **Phase 1 — Room Scavenger Checklist (4 Items):**
  1. 12V DC Power Cell (Battery)
  2. Copper Wire Leads & Alligator Clips
  3. Emergency Filament Light Bulb
  4. Mystery Test Materials Tray (Metals vs. Non-Metals)
- **Phase 2 — Circuit Construction & Material Testing:**
  - Mount the 12V Battery, connect the Copper Bus Wire, and screw in the Emergency Light Bulb.
  - Test materials in the broken wire gap to discover which conductors complete the circuit and light the bulb (`Copper Wire/Coin`, `Iron/Steel Nail`, `Aluminum Foil Strip`, `Brass/Metal Key`) vs. insulators (`Dry Wooden Stick`, `Rubber Eraser Strip`, `Plastic Ruler`, `Glass Test Rod`).

## Deploying to Vercel
1. Push the repository to GitHub, or run `npx vercel` inside the project directory.
2. Vercel automatically detects `index.html` and `vercel.json` with zero build configuration required.

## Multi-Camera Background CCTV System
Stream up to **5 camera angles (`CAM-01` – `CAM-05`) simultaneously to 1 monitoring device at once**, while players play Station 03 in the foreground (or while tabs run in the background).

### Running the Server in the Background
```bash
npm run start:bg   # Start detached background server (logs to g11scb-server.log)
npm run status:bg  # Check background server PID & health
npm run logs:bg    # Tail recent background server logs
npm run stop:bg    # Stop background server
```
For LAN tablets/phones, browsers require HTTPS for camera (`getUserMedia`) access. Place `certs/key.pem` and `certs/cert.pem` (or pass `--https` / deploy to Vercel / Cloudflare Tunnel) to serve over HTTPS.

### Device Setup
- **Station 03 Device (Background Camera + Station 03 Game):**
  Open `/#station-3&cctv=1` (or enable **Start Background CCTV Uplink** inside **Crew Backend → Tab 4: CCTV Surveillance**).
- **Dedicated Covert Camera Node (Low-Power / Black-Screen Saver):**
  Open `/#cam-1` through `/#cam-5` on a spare phone/tablet to run a dedicated background camera node with a black-screen battery saver.
- **1 Monitoring Device (Live Wall):**
  Open `/#cctv` (or open **Crew Backend → Tab 4: CCTV Surveillance → Full-Screen CCTV Wall**) and authenticate with the operator passcode to view all camera feeds live at once.
