# Firmware

Target: **Seeed XIAO ESP32-S3** + **WS2812 8×8** matrix + optional passive piezo buzzer.

## USB mode (v0.3, this folder)

The cube plugs into the computer. The desktop app (`../desktop/`) sends it the display over USB serial, following the "USB serial" section of `../PROTOCOL.md`.

- **Matrix**: breathing blue, blinking amber, solid green, with the same rhythm as the cube in the desktop app. In bands mode, the 8 columns are shared between the agents (2 columns each with 4 agents). Brightness capped at about 10 % (USB 500 mA).
- **Board LED** (orange, GPIO21): the most urgent state, as the app picks it (`led` line), even with no matrix wired. The cube applies no priority order of its own.
- **Buzzer**: chime on `waiting`, ding on `done`. Off by default (`BUZZER_PIN = -1`).
- **Waiting for the app**: whenever the app isn't talking to it, a dim white dot (2×2, in the middle) pulses over 3 s: from power-up until the app's first line, at once when the app quits (it says `bye`), and after 30 s without any line (app not installed or not open, crashed, computer asleep). A cube plugged in without the app running shows it is alive.
- **Safety**: with no message for 30 s, the cube drops what it was showing and goes back to the white dot.

### Flashing

Quit the TM-ONE app first (menu bar › Quit TM-ONE): it holds the serial port. Don't open a new Claude Code or Codex session meanwhile: it would open the app again. Then, from the repository root:

```bash
sh firmware/flash.sh              # matrix DIN on D0
sh firmware/flash.sh --pin D3     # another pin
```

The first run downloads `arduino-cli` to `~/.tm-one/tools`, then the ESP32 support for Arduino and the Adafruit NeoPixel library (about 7 GB once installed). Before writing, it saves the board's whole flash to `~/.tm-one/backups/`, and prints the command that puts it back. macOS and Linux.

At power-up, the matrix flashes dim white for 0.2 s, then a white dot pulses until the app talks to it. Open the TM-ONE app again: the window shows **Cube connected · firmware 0.3.0**.

### Settings (top of `tm-one/tm-one.ino`)

| Constant | Default | |
|---|---|---|
| `MATRIX_PIN` | `D0` | matrix DIN, through a 330 Ω resistor (or `--pin`) |
| `MATRIX_SERPENTINE` | `false` | `true` if every other row runs right to left |
| `BRIGHTNESS` | `26` | of 255 |
| `BUZZER_PIN` | `-1` | the buzzer's pin, `-1` for none |

### Wiring

```
XIAO D0 ──330 Ω──▶ matrix DIN
XIAO 3V3 ─────────▶ matrix +      (see "Signal level" below)
XIAO GND ─────────▶ matrix −      1000 µF capacitor between + and −
```

**Signal level.** The ESP32-S3 sends its data at 3.3 V. A WS2812 matrix powered at 5 V needs at least 0.7 × 5 = 3.5 V to read it, so many matrices don't. Symptom: a flash across the matrix at power-up, then nothing, or only the first LED dimly lit. Three ways out:

| Fix | | |
|---|---|---|
| Power the matrix from **3V3** | nothing to add | dimmer, colors a little off, and the XIAO's regulator also feeds the ESP32: keep `BRIGHTNESS` low. Fine for the prototype. |
| A **diode** (1N4001) in series on the matrix's 5 V | one part | the matrix runs at about 4.3 V, so 3.0 V is enough |
| A **level shifter** (74AHCT125) on DIN | one chip | the clean fix, for the final cube |

### Troubleshooting

- **`test`**: sent over the serial port (with the app closed), it lights 1 LED through D0, 2 through D1 … 11 through D10, 3 s each, and blinks the board LED fast. The number of lit LEDs tells which pin the matrix is on. Any `show` line ends it.
- **`sh firmware/flash.sh --sketch test-matrix --no-backup`**: a program with no LED library that cycles the whole matrix green, red, blue. If it lights the matrix, the wiring is fine. Flash `tm-one` again afterwards (without `--sketch`).

## Wi-Fi mode (to do)

So the cube can sit away from the computer. The desktop app keeps the hub and the state logic: it sends the cube the same lines as over USB (`show`, `led`, `sound`, see `../PROTOCOL.md`), over the local network instead. The agents' events never reach the cube.

1. **Wi-Fi**: credentials received over USB on first plug-in, then stored.
2. **mDNS**: the cube announces itself as `tm-one.local`, and the app finds it.
3. **Lines over the network**: a small TCP server that reads the lines of the "USB serial" section, with the same handshake and keepalive.
