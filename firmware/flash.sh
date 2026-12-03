#!/bin/sh
# Flashes the TM-ONE firmware onto a XIAO ESP32-S3 (macOS or Linux).
#
#   sh firmware/flash.sh [--pin D0] [--port /dev/cu.usbmodem2101] [--backup] [--sketch test-matrix]
#
#   --pin         the pin wired to the matrix DIN (default D0)
#   --port        the board's serial port (default: the first USB modem found)
#   --backup      first save what the board holds now (its whole flash) to ~/.tm-one/backups/:
#                 for a board that ran something else worth keeping
#   --sketch      another program from this folder: test-matrix lights the matrix without any library
#
# The first run downloads arduino-cli to ~/.tm-one/tools, then the ESP32 support for
# Arduino and the Adafruit NeoPixel library (about 7 GB, in Arduino's usual folder).
# Quit the TM-ONE app first: it holds the serial port while the cube is connected.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
TOOLS="$HOME/.tm-one/tools"
CLI="$TOOLS/arduino-cli"
INDEX=https://espressif.github.io/arduino-esp32/package_esp32_index.json
# On the XIAO ESP32-S3, CDCOnBoot=default means "Enabled" (and =cdc means "Disabled").
FQBN="esp32:esp32:XIAO_ESP32S3:USBMode=hwcdc,CDCOnBoot=default"
FLASH_SIZE=0x800000  # 8 MB on the XIAO ESP32-S3

PIN=D0
PORT=""
BACKUP=0
SKETCH=tm-one
while [ $# -gt 0 ]; do
  case "$1" in
    --pin) PIN="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --backup) BACKUP=1; shift ;;
    --sketch) SKETCH="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done
case "$PIN" in
  D[0-9]|D10|[0-9]|[1-4][0-9]) ;;
  *) echo "Unexpected pin: $PIN (D0 to D10, or a GPIO number)" >&2; exit 1 ;;
esac
case "$SKETCH" in
  tm-one|test-matrix) ;;
  *) echo "Unknown sketch: $SKETCH (tm-one or test-matrix)" >&2; exit 1 ;;
esac

step() { printf '\n▸ %s\n' "$1"; }

# ---------------------------------------------------------------- 1. tools
if [ ! -x "$CLI" ]; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) ARCHIVE=macOS_ARM64 ;;
    Darwin-x86_64) ARCHIVE=macOS_64bit ;;
    Linux-x86_64) ARCHIVE=Linux_64bit ;;
    Linux-aarch64|Linux-arm64) ARCHIVE=Linux_ARM64 ;;
    *) echo "Unsupported system: $(uname -s) $(uname -m)" >&2; exit 1 ;;
  esac
  step "Downloading arduino-cli to $TOOLS"
  mkdir -p "$TOOLS"
  curl -fsSL "https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_${ARCHIVE}.tar.gz" | tar -xz -C "$TOOLS" arduino-cli
fi
if ! "$CLI" core list | grep -q '^esp32:esp32 '; then
  step "Installing the ESP32 support for Arduino (several GB, a few minutes)"
  "$CLI" core update-index --additional-urls "$INDEX"
  "$CLI" core install esp32:esp32 --additional-urls "$INDEX"
  "$CLI" cache clean  # the downloaded archives (about 2 GB) are no longer needed
fi
# The firmware uses the BLE library of version 4.0 and later.
CORE=$("$CLI" core list | awk '$1 == "esp32:esp32" { print $2 }')
if [ "${CORE%%.*}" -lt 4 ] 2>/dev/null; then
  step "Updating the ESP32 support for Arduino from $CORE (the firmware needs 4.0 or later)"
  "$CLI" core update-index --additional-urls "$INDEX"
  "$CLI" core upgrade esp32:esp32 --additional-urls "$INDEX"
  "$CLI" cache clean
fi
if ! "$CLI" lib list | grep -q '^Adafruit NeoPixel '; then
  step "Installing the Adafruit NeoPixel library"
  "$CLI" lib install "Adafruit NeoPixel"
fi

# ---------------------------------------------------------------- 2. board
if [ -z "$PORT" ]; then
  PORT=$(ls /dev/cu.usbmodem* /dev/ttyACM* 2>/dev/null | head -n 1 || true)
fi
if [ -z "$PORT" ]; then
  echo "No board found. Plug the XIAO ESP32-S3 in, or pass --port." >&2
  exit 1
fi
# The app would open the port again when the board restarts during flashing: the packaged app,
# or the one run from this repository (npm run desktop).
# Matched on the executable path only: a shell whose command line mentions it is not the app.
if ps -axo comm= | grep -Eq '/TM-ONE\.app/Contents/MacOS/TM-ONE$|/desktop/node_modules/electron/dist/'; then
  echo "The TM-ONE app is running. Quit it from the menu bar (Quit TM-ONE), then run this again." >&2
  exit 1
fi
if command -v lsof >/dev/null 2>&1 && lsof "$PORT" >/dev/null 2>&1; then
  echo "$PORT is in use by another program (serial monitor?). Close it, then run this again." >&2
  exit 1
fi
echo "Board: $PORT · matrix on $PIN"

# ---------------------------------------------------------------- 3. backup
if [ "$BACKUP" = 1 ]; then
  DATA=$("$CLI" config get directories.data 2>/dev/null || true)
  [ -n "$DATA" ] || DATA="$HOME/Library/Arduino15"
  ESPTOOL=$(ls "$DATA"/packages/esp32/tools/esptool_py/*/esptool "$DATA"/packages/esp32/tools/esptool_py/*/esptool.py 2>/dev/null | tail -n 1 || true)
  if [ -z "$ESPTOOL" ]; then
    echo "esptool not found in $DATA: cannot back up. Run again without --backup to flash anyway." >&2
    exit 1
  fi
  mkdir -p "$HOME/.tm-one/backups"
  SAVED="$HOME/.tm-one/backups/xiao-esp32s3-$(date +%Y%m%d-%H%M%S).bin"
  step "Saving the board's current flash to $SAVED (a minute or two)"
  # In 1 MB pieces, each tried 3 times: a long read over USB can stop halfway.
  CHUNK=0x100000
  COUNT=$((FLASH_SIZE / CHUNK))
  PARTS=$(mktemp -d)
  i=0
  while [ "$i" -lt "$COUNT" ]; do
    OFFSET=$(printf '0x%x' $((i * CHUNK)))
    tries=1
    until "$ESPTOOL" --chip esp32s3 --port "$PORT" --baud 921600 read_flash "$OFFSET" "$CHUNK" "$PARTS/$i.bin" >"$PARTS/log" 2>&1; do
      if [ "$tries" -ge 3 ]; then
        tail -n 5 "$PARTS/log" >&2
        echo "Backup failed at $OFFSET. Nothing was written to the board. Run again, or without --backup." >&2
        rm -rf "$PARTS"
        exit 1
      fi
      tries=$((tries + 1))
      echo "  $OFFSET: read interrupted, trying again ($tries/3)"
      sleep 1
    done
    i=$((i + 1))
    echo "  $i/$COUNT MB"
  done
  i=0
  : > "$SAVED"
  while [ "$i" -lt "$COUNT" ]; do cat "$PARTS/$i.bin" >> "$SAVED"; i=$((i + 1)); done
  rm -rf "$PARTS"
fi

# ---------------------------------------------------------------- 4. firmware
step "Compiling $SKETCH"
"$CLI" compile --fqbn "$FQBN" --build-property "compiler.cpp.extra_flags=-DMATRIX_PIN=$PIN" "$HERE/$SKETCH"
step "Flashing"
"$CLI" upload --fqbn "$FQBN" --port "$PORT" "$HERE/$SKETCH"

printf '\nDone. The matrix flashes briefly at start-up, then a white dot pulses until the app talks to it. Open the TM-ONE app again: it pairs with the cube, which then also works over Bluetooth.\n'
if [ "$BACKUP" = 1 ]; then
  printf 'To put the old program back: "%s" --chip esp32s3 --port %s write_flash 0 "%s"\n' "$ESPTOOL" "$PORT" "$SAVED"
fi
