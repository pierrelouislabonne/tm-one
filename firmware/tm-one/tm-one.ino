/*
 * TM-ONE firmware, USB and Bluetooth (v0.7).
 *
 * Board: Seeed XIAO ESP32-S3. Receives the display from the desktop app, over USB serial or over
 * Bluetooth Low Energy (PROTOCOL.md, "USB serial" and "Bluetooth"), and shows it on an 8×8 WS2812
 * matrix, on the board's own LED, and with an optional passive buzzer.
 *
 *   App → cube   hello                      → the cube answers "tm-one 1 <version>"
 *                id                         → "id <12 hex digits>": this cube, among several
 *                show <state> [<state>…]    1 to 4 bands: idle | done | thinking | waiting | error
 *                led <state>                the board's own LED: the state the app picked
 *                spin slow | spin fast      a session is being dragged: a white light circles, until "show"
 *                sound chime | sound ding
 *                bye                        the app is leaving: back to the white dot
 *   USB only     pair <secret>              the app that may drive the cube over Bluetooth → "paired"
 *   Bluetooth    nonce, auth <proof>        the app proves it holds the secret, once per connection
 *   The app makes every choice: the cube applies no priority order of its own.
 *   Whenever there is nothing to show, a dim white dot pulses in the middle: the cube is alive.
 *   While the app shows idle (no agent at work), and whenever the app isn't talking to it: from
 *   power-up until the app's first line, at once when the app says bye (quit), and after 30 s
 *   without any line (app crashed, computer asleep).
 *
 * Flash: sh firmware/flash.sh [--pin D0]
 */
#include <Adafruit_NeoPixel.h>
#include <BLE.h>
#include <HMACBuilder.h>
#include <Preferences.h>
#include <SHA2Builder.h>
#include <esp_random.h>

#if ESP_ARDUINO_VERSION_MAJOR < 4
#error "Needs the ESP32 support for Arduino 4.0 or later, for its BLE library (firmware/flash.sh installs it)"
#endif

// The app talks to the cube over the board's built-in USB: Serial must be that port, not UART0.
#if !ARDUINO_USB_MODE || !ARDUINO_USB_CDC_ON_BOOT
#error "Select USB Mode: Hardware CDC and JTAG, and USB CDC On Boot: Enabled (firmware/flash.sh does)"
#endif

// ------------------------------------------------------------------ wiring
#ifndef MATRIX_PIN
#define MATRIX_PIN D0                // matrix DIN, through a 330 Ω resistor
#endif
const uint8_t MATRIX_W = 8;
const uint8_t MATRIX_H = 8;
const bool MATRIX_SERPENTINE = false;  // true if every other row runs right to left
const uint8_t BRIGHTNESS = 26;         // of 255: about 10 %, the USB port gives 500 mA
const int BUZZER_PIN = -1;             // passive buzzer pin, -1 when there is none
const int STATUS_LED = LED_BUILTIN;    // XIAO ESP32-S3: GPIO21, lit when LOW
const bool STATUS_LED_ACTIVE_LOW = true;

// ------------------------------------------------------------------ protocol
const int PROTOCOL = 1;
const char *VERSION = "0.7.1";  // 0.5.0: error (desktop/lib/link.js, ERROR_SINCE). 0.5.1: smooth breathing. 0.6.0: id. 0.7.0: spin. 0.7.1: slower spin, the dot grows and shrinks
const uint32_t STALE_MS = 30000;
const uint8_t MAX_BANDS = 4;

// ------------------------------------------------------------------ bluetooth
// One GATT service: the app writes its lines to RX, the cube notifies its own on TX.
// Same lines as over USB, cut into pieces of any size: both sides put them back together at "\n".
const char *BLE_NAME = "TM-ONE";
static const BLEUUID SERVICE_UUID("cbc98235-219d-4ac6-bb2e-d0f030589ea2");
static const BLEUUID RX_UUID("cbc98236-219d-4ac6-bb2e-d0f030589ea2");
static const BLEUUID TX_UUID("cbc98237-219d-4ac6-bb2e-d0f030589ea2");
const uint32_t AUTH_MS = 10000;  // a connection that hasn't proved itself by then is dropped
const uint8_t SECRET_LENGTH = 16;

// The same states as the app, in the same order (src/states.js): least to most urgent.
enum State : uint8_t { IDLE, DONE, THINKING, WAITING, ERROR };
const char *NAMES[] = { "idle", "done", "thinking", "waiting", "error" };
const uint8_t STATE_COUNT = sizeof(NAMES) / sizeof(NAMES[0]);
const uint8_t RGB[][3] = { { 0, 0, 0 }, { 0, 220, 70 }, { 40, 60, 255 }, { 255, 90, 0 }, { 255, 0, 0 } };

Adafruit_NeoPixel matrix(MATRIX_W * MATRIX_H, MATRIX_PIN, NEO_GRB + NEO_KHZ800);

State bands[MAX_BANDS] = { IDLE };
uint8_t bandCount = 1;
State led = IDLE;  // the board's own LED ("led" line)
uint32_t lastMessage = 0;  // the app's last valid line; 0 when it isn't talking: the white dot
uint16_t spinMs = 0;       // the "spin" line: one turn's duration; 0 when not spinning

// Wiring test ("test" line): lights 1 LED through D0, 2 through D1 … 11 through D10, 3 s each,
// until the next "show" line. The number of lit LEDs tells which pin the matrix is on.
const uint8_t TEST_PINS[] = { D0, D1, D2, D3, D4, D5, D6, D7, D8, D9, D10 };
const uint8_t TEST_COUNT = sizeof(TEST_PINS);
bool testing = false;
int8_t testStep = -1;
uint32_t testSince = 0;

// ------------------------------------------------------------------ sound
struct Note { uint16_t freq, at, duration; };
const Note CHIME[] = { { 1047, 0, 170 }, { 784, 180, 600 } };
const Note DING[] = { { 1319, 0, 300 } };
const Note *melody = nullptr;
uint8_t melodyLength = 0, melodyNext = 0;
uint32_t melodyStart = 0;

void play(const Note *notes, uint8_t length) {
  if (BUZZER_PIN < 0) return;
  melody = notes; melodyLength = length; melodyNext = 0; melodyStart = millis();
}

void updateSound(uint32_t now) {
  while (melody && melodyNext < melodyLength && now - melodyStart >= melody[melodyNext].at) {
    tone(BUZZER_PIN, melody[melodyNext].freq, melody[melodyNext].duration);
    melodyNext++;
  }
  if (melody && melodyNext >= melodyLength) melody = nullptr;
}

// ------------------------------------------------------------------ light
// Same rhythm as the cube in the desktop app: breathing over 2.6 s, blinking over 1.1 s (on 55 %),
// and for an error two short flashes every 1.6 s: a rhythm of its own, whatever colours one sees.
float level(State s, uint32_t now) {
  uint32_t t;
  switch (s) {
    case THINKING: return 0.35f + 0.65f * (0.5f - 0.5f * cosf(2 * PI * (now % 2600) / 2600.0f));
    case WAITING: return (now % 1100) < 605 ? 1.0f : 0.15f;
    case ERROR: t = now % 1600; return (t < 180 || (t >= 320 && t < 500)) ? 1.0f : 0.12f;
    case DONE: return 1.0f;
    default: return 0.0f;
  }
}

uint16_t pixel(uint8_t x, uint8_t y) {
  if (MATRIX_SERPENTINE && (y & 1)) x = MATRIX_W - 1 - x;
  return y * MATRIX_W + x;
}

// At BRIGHTNESS 26 a channel only has 26 real steps: a breath through them shows each step.
// So the brightness is applied here, in floats, and each pixel's channels are dithered in time:
// what a frame can't show (the fraction below 1) is carried to the next, so that over a few
// frames, at 200 a second, the eye sees the exact level in between.
float carry[MATRIX_W * MATRIX_H][3];

uint8_t dither(float v, float &e) {
  float want = v * BRIGHTNESS / 255.0f + e;
  int out = constrain((int)want, 0, 255);
  e = want - out;
  return out;
}

// r, g, b: 0 to 255, before the brightness.
void put(uint16_t i, float r, float g, float b) {
  matrix.setPixelColor(i, dither(r, carry[i][0]), dither(g, carry[i][1]), dither(b, carry[i][2]));
}

void render(uint32_t now) {
  // Bands are vertical: with 4 agents, 2 columns each.
  for (uint8_t x = 0; x < MATRIX_W; x++) {
    State s = bands[x * bandCount / MATRIX_W];
    float k = level(s, now);
    for (uint8_t y = 0; y < MATRIX_H; y++) put(pixel(x, y), RGB[s][0] * k, RGB[s][1] * k, RGB[s][2] * k);
  }
  matrix.show();
  statusLed(level(led, now));
}

// Nothing to show: no app talking to the cube, or every band idle. The same dot either way.
bool nothingToShow() {
  if (!lastMessage) return true;
  for (uint8_t i = 0; i < bandCount; i++) if (bands[i] != IDLE) return false;
  return true;
}

// A dim white dot in the middle, breathing over 3 s: brighter as it grows, dimmer as it shrinks.
// A pixel on its edge is lit in part, so that it grows smoothly. Unlike any state's light.
void renderDot(uint32_t now) {
  float breath = 0.5f - 0.5f * cosf(2 * PI * (now % 3000) / 3000.0f);  // 0 to 1 and back
  float v = 160 * (0.1f + 0.9f * breath);
  float radius = 0.9f + 1.3f * breath;  // in pixels
  for (uint8_t y = 0; y < MATRIX_H; y++)
    for (uint8_t x = 0; x < MATRIX_W; x++) {
      float d = hypotf(x - (MATRIX_W - 1) / 2.0f, y - (MATRIX_H - 1) / 2.0f);
      float lit = v * constrain(radius - d + 0.5f, 0.0f, 1.0f);
      put(pixel(x, y), lit, lit, lit);
    }
  matrix.show();
  statusLed(lastMessage ? level(led, now) : 0);  // the board LED still follows the app's "led" line
}

// A white light circling the middle, its tail fading behind it. The turn is added up frame by
// frame, so that it doesn't jump when its speed changes.
void renderSpin(uint32_t now) {
  static float turn = 0;
  static uint32_t last = 0;
  turn = fmodf(turn + (float)(now - last) / spinMs, 1.0f);
  last = now;
  for (uint8_t y = 0; y < MATRIX_H; y++)
    for (uint8_t x = 0; x < MATRIX_W; x++) {
      float a = atan2f(y - (MATRIX_H - 1) / 2.0f, x - (MATRIX_W - 1) / 2.0f) / (2 * PI);  // -0.5 to 0.5
      float behind = fmodf(turn - a + 2.0f, 1.0f);  // how far behind the head, in turns
      float k = max(0.0f, 1.0f - behind / 0.6f);
      float v = 160 * k * k;
      put(pixel(x, y), v, v, v);
    }
  matrix.show();
  statusLed(level(led, now));
}

void statusLed(float k) {
  uint8_t v = (uint8_t)(k * 255);
  analogWrite(STATUS_LED, STATUS_LED_ACTIVE_LOW ? 255 - v : v);
}

void renderTest(uint32_t now) {
  int8_t step = ((now - testSince) / 3000) % TEST_COUNT;
  if (step != testStep) {
    matrix.clear();
    matrix.show();  // switch off what the previous pin lit
    matrix.setPin(TEST_PINS[step]);
    testStep = step;
    Serial.printf("test D%d: %d LED%s\n", step, step + 1, step ? "s" : "");
  }
  matrix.clear();
  for (uint8_t i = 0; i <= step; i++) matrix.setPixelColor(i, matrix.Color(0, BRIGHTNESS, 0));
  matrix.show();
  statusLed((now / 250) % 2 ? 1.0f : 0.0f);  // fast blinking: test running
}

void stopTest() {
  if (!testing) return;
  testing = false;
  matrix.clear();
  matrix.show();
  matrix.setPin(MATRIX_PIN);
}

// ------------------------------------------------------------------ lines
// Lines come from USB or from the Bluetooth connection; the answers go back the same way.
enum Source : uint8_t { FROM_USB, FROM_BLE };

struct LineReader {
  char line[96];
  uint8_t length = 0;
  bool overflow = false;
  void reset() { length = 0; overflow = false; }
  // Adds one character; returns the finished line at "\n", or nullptr. Lines too long are dropped.
  char *feed(char c) {
    if (c == '\r') return nullptr;
    if (c == '\n') {
      line[length] = 0;
      bool keep = !overflow;
      reset();
      return keep ? line : nullptr;
    }
    if (length < sizeof(line) - 1) line[length++] = c;
    else overflow = true;
    return nullptr;
  }
};

void reply(Source from, const char *text);
void handle(char *line, Source from);
void sendId(Source from);

int stateFromName(const char *name) {
  for (uint8_t i = 0; i < STATE_COUNT; i++) if (!strcmp(name, NAMES[i])) return i;
  return -1;
}

// ------------------------------------------------------------------ pairing
// The app that last paired the cube over USB holds the same secret: over Bluetooth, only it may
// drive the cube. It proves it on each connection with HMAC-SHA256(secret, nonce), so the secret
// never travels over the air and an old proof is worth nothing.
Preferences prefs;
uint8_t secret[SECRET_LENGTH];
bool paired = false;

int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// Reads exactly `length` bytes written as 2 × `length` hex digits.
bool fromHex(const char *hex, uint8_t *out, size_t length) {
  if (strlen(hex) != length * 2) return false;
  for (size_t i = 0; i < length; i++) {
    int hi = hexValue(hex[2 * i]), lo = hexValue(hex[2 * i + 1]);
    if (hi < 0 || lo < 0) return false;
    out[i] = (uint8_t)(hi << 4 | lo);
  }
  return true;
}

void loadSecret() {
  prefs.begin("tm-one", false);
  paired = prefs.getBytes("secret", secret, SECRET_LENGTH) == SECRET_LENGTH;
}

// ------------------------------------------------------------------ bluetooth
// The BLE stack calls back from its own task: it only queues what happened, and loop() handles it,
// so that the display is only ever changed from one place.
enum BleKind : uint8_t { BLE_CONNECTED, BLE_DATA, BLE_DISCONNECTED };
struct BleEvent {
  BleKind kind;
  uint16_t conn;
  uint8_t length;
  char data[64];
};
// Declared here, after their types: the Arduino builder would put its own declarations above them.
void queueBle(BleKind kind, uint16_t conn, const uint8_t *data, size_t length);
void bleEvent(BleEvent &e);
QueueHandle_t bleEvents = nullptr;
BLEServer bleServer;
BLECharacteristic bleTx;
BLEAdvertising bleAdv;
// How far startBle() got, for the "ble" line: the step that failed and the stack's reason.
const char *bleStep = "off";
const char *bleReason = "";

// The one connection the cube listens to.
struct {
  bool connected = false;
  uint16_t conn = 0;
  bool authed = false;
  bool dropping = false;  // disconnect asked, waiting for the stack to confirm it
  uint32_t since = 0;
  char nonce[2 * SECRET_LENGTH + 1] = "";
  LineReader reader;
} peer;

void queueBle(BleKind kind, uint16_t conn, const uint8_t *data, size_t length) {
  if (!bleEvents) return;
  BleEvent e;
  e.kind = kind;
  e.conn = conn;
  do {  // in pieces of 64: a long write never gets lost
    size_t n = length > sizeof(e.data) ? sizeof(e.data) : length;
    e.length = (uint8_t)n;
    if (n) memcpy(e.data, data, n);
    xQueueSend(bleEvents, &e, 0);
    data += n;
    length -= n;
  } while (length);
}

bool bleFailed(const char *step, const char *reason = "") {
  bleStep = step;
  bleReason = reason;
  return false;
}

bool startBle() {
  bleEvents = xQueueCreate(32, sizeof(BleEvent));
  if (!bleEvents) return bleFailed("queue");
  BTStatus status = BLE.begin(BLE_NAME);
  if (!status) return bleFailed("begin", status.toString());  // the cube still works over USB
  bleServer = BLE.createServer();
  if (!bleServer) return bleFailed("server");
  bleServer.onConnect([](BLEServer &, const BLEConnInfo &c) { queueBle(BLE_CONNECTED, c.getHandle(), nullptr, 0); });
  bleServer.onDisconnect([](BLEServer &, const BLEConnInfo &c, uint8_t) { queueBle(BLE_DISCONNECTED, c.getHandle(), nullptr, 0); });
  bleServer.advertiseOnDisconnect(true);  // the stack advertises again after every disconnection
  BLEService service = bleServer.createService(SERVICE_UUID);
  if (!service) return bleFailed("service");
  BLECharacteristic rx = service.createCharacteristic(RX_UUID, BLEProperty::Write | BLEProperty::WriteNR, BLEPermission::WriteOpen);
  // Notify only, and nothing to read: the library refuses a read permission without the Read property.
  bleTx = service.createCharacteristic(TX_UUID, BLEProperty::Notify, BLEPermission::None);
  if (!rx || !bleTx) return bleFailed("characteristics");
  rx.onWrite([](BLECharacteristic &c, const BLEConnInfo &conn) {
    size_t length = 0;
    const uint8_t *data = c.getValue(&length);
    if (data && length) queueBle(BLE_DATA, conn.getHandle(), data, length);
  });
  status = bleServer.start();
  if (!status) return bleFailed("start", status.toString());
  // The service in the advertisement, the name in the scan response: the app looks for the service.
  bleAdv = BLE.getAdvertising();
  if (!bleAdv) return bleFailed("advertising");
  bleAdv.addServiceUUID(SERVICE_UUID);
  bleAdv.setName(BLE_NAME);
  status = bleAdv.start();
  if (!status) return bleFailed("advertise", status.toString());
  bleStep = "ready";
  return true;
}

// Answer to "ble": "ble <state> <address>", the state being advertising, connected, authed or
// idle (started, neither advertising nor connected), or "ble failed <step> [<reason>]".
void sendBleState() {
  char text[80];
  if (strcmp(bleStep, "ready")) {
    snprintf(text, sizeof(text), "ble failed %s%s%s\n", bleStep, *bleReason ? " " : "", bleReason);
  } else {
    const char *state = peer.authed ? "authed" : peer.connected ? "connected" : bleAdv.isAdvertising() ? "advertising" : "idle";
    snprintf(text, sizeof(text), "ble %s %s\n", state, BLE.getAddress().toString().c_str());
  }
  Serial.print(text);  // over USB only
}

void dropPeer() {
  if (!peer.connected || peer.dropping) return;
  peer.dropping = true;
  peer.authed = false;
  bleServer.disconnect(peer.conn);
}

void bleEvent(BleEvent &e) {
  switch (e.kind) {
    case BLE_CONNECTED:
      // A second connection while the app is there: refused. Otherwise the newest one gets its chance.
      if (peer.connected && peer.authed) { bleServer.disconnect(e.conn); return; }
      if (peer.connected) bleServer.disconnect(peer.conn);
      peer.connected = true;
      peer.conn = e.conn;
      peer.authed = false;
      peer.dropping = false;
      peer.since = millis();
      peer.nonce[0] = 0;
      peer.reader.reset();
      return;
    case BLE_DISCONNECTED:
      if (!peer.connected || e.conn != peer.conn) return;
      // Like USB without "bye": the last display stays until STALE_MS, so that a short drop doesn't show.
      peer.connected = false;
      peer.authed = false;
      return;
    case BLE_DATA:
      if (!peer.connected || e.conn != peer.conn) return;
      for (uint8_t i = 0; i < e.length; i++) {
        char *line = peer.reader.feed(e.data[i]);
        if (line) handle(line, FROM_BLE);
      }
      return;
  }
}

void updateBle() {
  BleEvent e;
  while (bleEvents && xQueueReceive(bleEvents, &e, 0) == pdTRUE) bleEvent(e);
}

// Notifications carry at most MTU - 3 bytes: longer answers go in pieces, put back together by the app.
void notifyPeer(const char *text) {
  if (!peer.connected || !bleTx) return;
  uint16_t mtu = bleServer.getPeerMTU(peer.conn);
  size_t chunk = mtu > 23 ? mtu - 3 : 20;
  size_t length = strlen(text);
  for (size_t at = 0; at < length; at += chunk) {
    size_t n = length - at < chunk ? length - at : chunk;
    bleTx.notify(peer.conn, (const uint8_t *)text + at, n);
  }
}

// "nonce": a fresh challenge for this connection. Unpaired, the cube has nothing to check it against.
void sendNonce() {
  if (!paired) { notifyPeer("unpaired\n"); return; }
  uint8_t bytes[SECRET_LENGTH];
  esp_fill_random(bytes, sizeof(bytes));
  for (uint8_t i = 0; i < SECRET_LENGTH; i++) sprintf(peer.nonce + 2 * i, "%02x", bytes[i]);
  char text[2 * SECRET_LENGTH + 8];
  snprintf(text, sizeof(text), "nonce %s\n", peer.nonce);
  notifyPeer(text);
}

// "auth <proof>": HMAC-SHA256(secret, nonce as written), in hex. One try per nonce.
void checkAuth(const char *proof) {
  uint8_t expected[32], given[32];
  bool ok = paired && peer.nonce[0] && fromHex(proof, given, sizeof(given));
  if (ok) {
    SHA256Builder sha;
    HMACBuilder hmac(&sha);
    hmac.setKey(secret, SECRET_LENGTH);
    hmac.begin();
    hmac.add((const uint8_t *)peer.nonce, strlen(peer.nonce));
    hmac.calculate();
    hmac.getBytes(expected);
    uint8_t diff = 0;  // every byte compared: the time taken says nothing about the proof
    for (uint8_t i = 0; i < sizeof(expected); i++) diff |= expected[i] ^ given[i];
    ok = diff == 0;
  }
  peer.nonce[0] = 0;
  peer.authed = ok;
  notifyPeer(ok ? "auth ok\n" : "auth failed\n");
  if (!ok) dropPeer();
}

// "pair <secret>", over USB only: plugging the cube into a computer gives it to that computer's app.
void pair(const char *hex) {
  uint8_t next[SECRET_LENGTH];
  if (!fromHex(hex, next, SECRET_LENGTH)) return;
  if (!paired || memcmp(next, secret, SECRET_LENGTH)) {
    memcpy(secret, next, SECRET_LENGTH);
    paired = prefs.putBytes("secret", secret, SECRET_LENGTH) == SECRET_LENGTH;
    if (peer.authed) dropPeer();  // the app it was paired with before: no longer
  }
  reply(FROM_USB, paired ? "paired\n" : "pair failed\n");
}

// ------------------------------------------------------------------ the app's lines
void reply(Source from, const char *text) {
  if (from == FROM_USB) Serial.print(text);
  else notifyPeer(text);
}

// "id": the chip's factory MAC address, 12 hex digits. The same over USB and Bluetooth, so that an
// app driving several cubes knows which one it reaches: macOS never tells it a Bluetooth address.
void sendId(Source from) {
  uint64_t mac = ESP.getEfuseMac();
  char text[20] = "id ";
  for (uint8_t i = 0; i < 6; i++) sprintf(text + 3 + 2 * i, "%02x", (uint8_t)(mac >> (8 * i)));
  strcat(text, "\n");
  reply(from, text);
}

void handle(char *line, Source from) {
  if (!strcmp(line, "hello")) {
    char text[40];
    snprintf(text, sizeof(text), "tm-one %d %s\n", PROTOCOL, VERSION);
    reply(from, text);
    if (from == FROM_USB || peer.authed) lastMessage = millis();  // a stranger's hello doesn't wake the display
    return;
  }
  if (from == FROM_USB && !strncmp(line, "pair ", 5)) { pair(line + 5); return; }
  if (from == FROM_USB && !strcmp(line, "ble")) { sendBleState(); return; }
  if (from == FROM_BLE && !peer.authed) {
    // Until it has proved itself, a Bluetooth connection can only say hello and prove itself.
    if (!strcmp(line, "nonce")) sendNonce();
    else if (!strncmp(line, "auth ", 5)) checkAuth(line + 5);
    return;
  }
  if (!strcmp(line, "id")) { sendId(from); return; }
  if (!strcmp(line, "test")) {
    testing = true;
    testStep = -1;
    testSince = millis();
    return;
  }
  if (!strcmp(line, "spin slow") || !strcmp(line, "spin fast")) {
    stopTest();
    spinMs = !strcmp(line, "spin fast") ? 500 : 3000;
    lastMessage = millis();
    return;
  }
  if (!strncmp(line, "show ", 5)) {
    stopTest();
    State next[MAX_BANDS];
    uint8_t n = 0;
    for (char *t = strtok(line + 5, " "); t && n < MAX_BANDS; t = strtok(nullptr, " ")) {
      int s = stateFromName(t);
      if (s < 0) return;  // unknown state: ignore the whole line
      next[n++] = (State)s;
    }
    if (!n) return;
    spinMs = 0;
    memcpy(bands, next, sizeof(next));
    bandCount = n;
    led = next[0];  // until the "led" line that follows: right with a single band, for apps that never send it
    lastMessage = millis();
    return;
  }
  if (!strncmp(line, "led ", 4)) {
    int s = stateFromName(line + 4);
    if (s < 0) return;
    led = (State)s;
    lastMessage = millis();
    return;
  }
  if (!strcmp(line, "sound chime")) { play(CHIME, 2); lastMessage = millis(); return; }
  if (!strcmp(line, "sound ding")) { play(DING, 1); lastMessage = millis(); return; }
  if (!strcmp(line, "bye")) {  // the app is quitting: back to the white dot, no 30 s wait
    stopTest();
    bands[0] = IDLE; bandCount = 1; led = IDLE; lastMessage = 0; spinMs = 0;
    return;
  }
}

void readSerial() {
  static LineReader reader;
  while (Serial.available()) {
    char *line = reader.feed(Serial.read());
    if (line) handle(line, FROM_USB);
  }
}

// ------------------------------------------------------------------ main
void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // never block when no app is listening
  pinMode(STATUS_LED, OUTPUT);
  if (BUZZER_PIN >= 0) pinMode(BUZZER_PIN, OUTPUT);
  matrix.begin();
  // No matrix.setBrightness(): put() applies BRIGHTNESS itself, finer than the library would.
  // Short dim flash at power-up: the matrix is wired and alive.
  const uint8_t flash = 60 * BRIGHTNESS / 255;
  matrix.fill(matrix.Color(flash, flash, flash));
  matrix.show();
  delay(200);
  matrix.clear();
  matrix.show();
  loadSecret();
  startBle();
}

void loop() {
  static uint32_t lastFrame = 0;
  readSerial();
  updateBle();
  // The clock is read after the lines, which stamp themselves with millis() (lastMessage, peer.since,
  // melodyStart, testSince). Read before, it could be a millisecond older than those stamps, and
  // `now - lastMessage` would wrap around to 49 days: the cube would drop its display for the white
  // dot until the next keepalive, at random.
  uint32_t now = millis();
  if (peer.connected && !peer.authed && now - peer.since > AUTH_MS) dropPeer();
  if (lastMessage && now - lastMessage > STALE_MS) {
    bands[0] = IDLE; bandCount = 1; led = IDLE; lastMessage = 0; spinMs = 0;
  }
  updateSound(now);
  if (now - lastFrame >= 5) {  // 200 frames per second, for the dithering (a frame takes about 2 ms)
    lastFrame = now;
    if (testing) renderTest(now);
    else if (spinMs) renderSpin(now);
    else if (nothingToShow()) renderDot(now);
    else render(now);
  }
}
