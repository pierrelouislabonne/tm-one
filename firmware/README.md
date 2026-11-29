# Firmware (coming soon)

Target: **Seeed XIAO ESP32-S3** + **WS2812 8×8** matrix + passive piezo buzzer.

To implement, following `../PROTOCOL.md` and the logic in `../src/state.js`:

1. **Wi-Fi**: credentials received over USB on first plug-in, then stored.
2. **mDNS**: the cube announces itself as `tm-one.local`.
3. **HTTP server**: `POST /hook`, `GET /state`, `GET /api/state`, with the same immediate response (200, empty body) as the simulator.
4. **State**: port of `src/state.js` (sessions, priorities, timeouts, bands mode).
5. **Light**: breathing blue, blinking amber, solid green. Brightness capped at about 10 % (USB 500 mA). In bands mode, 2 matrix columns per agent.
6. **Sound**: chime on `waiting`, ding on `done`.

Planned wiring: matrix DIN → GPIO through a 330 Ω resistor, and a 1000 µF capacitor between the matrix's 5 V and ground.
