# Firmware

Target: **Seeed XIAO ESP32-S3** + **WS2812 8×8** matrix + optional passive piezo buzzer.

## USB and Bluetooth (v0.4, this folder)

Plugged into the computer, the cube gets the display from the desktop app (`../desktop/`) over USB serial, following the "USB serial" section of `../PROTOCOL.md`. Unplugged (on a USB charger, say), it gets the same lines over Bluetooth Low Energy, from the app it was last paired with: "Bluetooth" section.

- **Matrix**: breathing blue, blinking amber, solid green, and from firmware 0.5.0 double-blinking red (`error`; the app sends older firmware `waiting` instead), with the same rhythm as the cube in the desktop app. In bands mode, the 8 columns are shared between the agents (2 columns each with 4 agents). Brightness capped at about 10 % (USB 500 mA).
- **Board LED** (orange, GPIO21): the most urgent state, as the app picks it (`led` line), even with no matrix wired. The cube applies no priority order of its own.
- **Buzzer**: chime on `waiting` and `error`, ding on `done`, when the app says so (`sound` line). Off by default (`BUZZER_PIN = -1`).
- **White dot**: whenever there is nothing to show, a dim white dot in the middle breathes over 3 s, growing and shrinking, so that the cube always looks alive. While the app shows idle (no active agent), and whenever the app isn't talking to it: from power-up until the app's first line, at once when the app quits (it says `bye`), and after 30 s without any line (app not installed or not open, crashed, computer asleep).
- **Safety**: with no message for 30 s, the cube drops what it was showing and goes back to the white dot.
- **Bluetooth**: see [below](#bluetooth).

### Flashing

**From the app**: it carries this firmware, built for a matrix on D0. A cube with an older one gets **Update the Cube** (window, menu bar), a board without TM-ONE gets **Install TM-ONE**. Nothing else to install. Changing anything in `tm-one/` means raising `VERSION` in `tm-one.ino`: the apps only offer a newer version, and a release refuses otherwise.

**With `flash.sh`**: for another matrix pin, to keep a backup of what the board held, or without the app. Quit the TM-ONE app first (menu bar › Quit TM-ONE): it holds the serial port. Don't open a new Claude Code or Codex session meanwhile: it would open the app again. Then, from the repository root:

```bash
sh firmware/flash.sh              # matrix DIN on D0
sh firmware/flash.sh --pin D3     # another pin
sh firmware/flash.sh --backup     # first save what the board holds (a board that ran something else)
```

The first run downloads `arduino-cli` to `~/.tm-one/tools`, then the ESP32 support for Arduino and the Adafruit NeoPixel library (about 7 GB once installed). The firmware needs the ESP32 support 4.0 or later, for its BLE library: an older one is updated first. Bluetooth, the pairing secret's storage and HMAC all come with it: no other library. With `--backup`, it first saves the board's whole flash to `~/.tm-one/backups/` (a minute or two), and prints the command that puts it back: only worth it for a board that ran something you want to keep. macOS and Linux.

At power-up, the matrix flashes dim white for 0.2 s, then a white dot pulses until the app talks to it. Open the TM-ONE app again: the window shows **Cube connected · firmware 0.4.0**, and the app pairs with the cube.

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
- **`sh firmware/flash.sh --sketch test-matrix`**: a program with no LED library that cycles the whole matrix green, red, blue. If it lights the matrix, the wiring is fine. Flash `tm-one` again afterwards (without `--sketch`).

## Bluetooth

So the cube can sit away from the computer, on any USB power supply. The desktop app keeps the hub and the state logic: it sends the cube the same lines as over USB (`show`, `led`, `sound`, `bye`, see `../PROTOCOL.md`), over Bluetooth Low Energy. The agents' events never reach the cube.

1. **Pairing, over USB**: every time the cube answers the app over USB, the app gives it its secret (`pair`). The cube keeps it in its flash: it belongs to the last computer it was plugged into.
2. **Unplugged**: the cube advertises as `TM-ONE`. The app finds it, proves it holds the secret (a fresh challenge each time, answered with an HMAC: the secret never goes over the air), then talks to it as over USB. A cube that has never been paired, or was paired elsewhere, turns it away.
3. **Plugged in again**: the app goes back to USB and lets go of the Bluetooth connection.

- **One connection at a time**: a second one is refused while the app is connected; one that doesn't prove itself within 10 s is dropped.
- **Range**: about 10 m indoors, less through walls. Out of reach (or the computer asleep), the cube keeps its last light for 30 s, then shows its white dot until the app finds it again.
- **No Wi-Fi**: nothing to set up, nothing exposed on the network, and the cube works on any network, or none.
- **Not yet tried on a real cube.** The firmware compiles against the ESP32 support 4.0.0, and the app's side is tested against a simulated cube.

### Checking it by hand

From firmware 0.6.0, the line `id` gets the chip's address (`id f412fa1c2b3d`), over USB and over Bluetooth once the app has proved itself: the app tells several cubes apart by it.

A BLE app on a phone (nRF Connect, LightBlue) shows a cube advertising `TM-ONE` with the service `cbc98235-219d-4ac6-bb2e-d0f030589ea2`. Subscribe to TX (`…237`), write `hello\n` to RX (`…236`): the cube answers `tm-one 1 0.4.0`. `nonce\n` gets a challenge, or `unpaired` before the cube has ever been plugged into the app. Anything else is ignored without the proof.

The cube doesn't show up? Over USB (serial monitor, any baud rate), the line `ble` gets its Bluetooth state: `ble advertising 1c:29:04:…` when it's waiting for the app, or `ble failed <step>` with the step where Bluetooth didn't start (from firmware 0.4.3).
