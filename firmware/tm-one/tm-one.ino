/*
 * TM-ONE firmware, USB mode (v0.3).
 *
 * Board: Seeed XIAO ESP32-S3. Receives the display over USB serial from the desktop app
 * (PROTOCOL.md, "USB serial") and shows it on an 8×8 WS2812 matrix, on the board's own LED,
 * and with an optional passive buzzer.
 *
 *   App → cube   hello                      → the cube answers "tm-one 1 <version>"
 *                show <state> [<state>…]    1 to 4 bands: idle | thinking | waiting | done
 *                led <state>                the board's own LED: the state the app picked
 *                sound chime | sound ding
 *                bye                        the app is leaving: back to the waiting dot
 *   The app makes every choice: the cube applies no priority order of its own.
 *   Whenever the app isn't talking to it, a dim white dot pulses in the middle: the cube is alive and
 *   waiting for the app. From power-up until the app's first line, at once when the app says bye
 *   (quit), and after 30 s without any line (app crashed, computer asleep).
 *
 * Flash: sh firmware/flash.sh [--pin D0]
 */
#include <Adafruit_NeoPixel.h>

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
const char *VERSION = "0.3.0";
const uint32_t STALE_MS = 30000;
const uint8_t MAX_BANDS = 4;

enum State : uint8_t { IDLE, DONE, THINKING, WAITING };
const char *NAMES[] = { "idle", "done", "thinking", "waiting" };
const uint8_t RGB[][3] = { { 0, 0, 0 }, { 0, 220, 70 }, { 40, 60, 255 }, { 255, 90, 0 } };

Adafruit_NeoPixel matrix(MATRIX_W * MATRIX_H, MATRIX_PIN, NEO_GRB + NEO_KHZ800);

State bands[MAX_BANDS] = { IDLE };
uint8_t bandCount = 1;
State led = IDLE;  // the board's own LED ("led" line)
uint32_t lastMessage = 0;  // the app's last valid line; 0 when it isn't talking: the waiting dot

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
// Same rhythm as the cube in the desktop app: breathing over 2.6 s, blinking over 1.1 s (on 55 %).
float level(State s, uint32_t now) {
  switch (s) {
    case THINKING: return 0.35f + 0.65f * (0.5f - 0.5f * cosf(2 * PI * (now % 2600) / 2600.0f));
    case WAITING: return (now % 1100) < 605 ? 1.0f : 0.15f;
    case DONE: return 1.0f;
    default: return 0.0f;
  }
}

uint16_t pixel(uint8_t x, uint8_t y) {
  if (MATRIX_SERPENTINE && (y & 1)) x = MATRIX_W - 1 - x;
  return y * MATRIX_W + x;
}

void render(uint32_t now) {
  // Bands are vertical: with 4 agents, 2 columns each.
  for (uint8_t x = 0; x < MATRIX_W; x++) {
    State s = bands[x * bandCount / MATRIX_W];
    float k = level(s, now);
    uint32_t c = matrix.Color((uint8_t)(RGB[s][0] * k), (uint8_t)(RGB[s][1] * k), (uint8_t)(RGB[s][2] * k));
    for (uint8_t y = 0; y < MATRIX_H; y++) matrix.setPixelColor(pixel(x, y), c);
  }
  matrix.show();
  statusLed(level(led, now));
}

// No app yet: a dim white dot, 2×2 in the middle, pulsing over 3 s. Unlike any state's light.
void renderWaitingForApp(uint32_t now) {
  float k = 0.1f + 0.9f * (0.5f - 0.5f * cosf(2 * PI * (now % 3000) / 3000.0f));
  uint8_t v = (uint8_t)(160 * k);
  matrix.clear();
  for (uint8_t y = MATRIX_H / 2 - 1; y <= MATRIX_H / 2; y++)
    for (uint8_t x = MATRIX_W / 2 - 1; x <= MATRIX_W / 2; x++) matrix.setPixelColor(pixel(x, y), matrix.Color(v, v, v));
  matrix.show();
  statusLed(0);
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
  for (uint8_t i = 0; i <= step; i++) matrix.setPixelColor(i, matrix.Color(0, 255, 0));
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

// ------------------------------------------------------------------ serial
int stateFromName(const char *name) {
  for (uint8_t i = 0; i < 4; i++) if (!strcmp(name, NAMES[i])) return i;
  return -1;
}

void handle(char *line) {
  if (!strcmp(line, "hello")) {
    Serial.printf("tm-one %d %s\n", PROTOCOL, VERSION);
    lastMessage = millis();
    return;
  }
  if (!strcmp(line, "test")) {
    testing = true;
    testStep = -1;
    testSince = millis();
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
  if (!strcmp(line, "bye")) {  // the app is quitting: back to the waiting dot, no 30 s wait
    stopTest();
    bands[0] = IDLE; bandCount = 1; led = IDLE; lastMessage = 0;
    return;
  }
}

void readSerial() {
  static char line[96];
  static uint8_t length = 0;
  static bool overflow = false;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line[length] = 0;
      if (!overflow) handle(line);
      length = 0; overflow = false;
    } else if (length < sizeof(line) - 1) {
      line[length++] = c;
    } else {
      overflow = true;
    }
  }
}

// ------------------------------------------------------------------ main
void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // never block when no app is listening
  pinMode(STATUS_LED, OUTPUT);
  if (BUZZER_PIN >= 0) pinMode(BUZZER_PIN, OUTPUT);
  matrix.begin();
  matrix.setBrightness(BRIGHTNESS);
  // Short dim flash at power-up: the matrix is wired and alive.
  matrix.fill(matrix.Color(60, 60, 60));
  matrix.show();
  delay(200);
  matrix.clear();
  matrix.show();
}

void loop() {
  static uint32_t lastFrame = 0;
  uint32_t now = millis();
  readSerial();
  if (lastMessage && now - lastMessage > STALE_MS) {
    bands[0] = IDLE; bandCount = 1; led = IDLE; lastMessage = 0;
  }
  updateSound(now);
  if (now - lastFrame >= 20) {  // 50 frames per second
    lastFrame = now;
    if (testing) renderTest(now);
    else if (!lastMessage) renderWaitingForApp(now);
    else render(now);
  }
}
