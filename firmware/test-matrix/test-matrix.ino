/*
 * TM-ONE matrix test, without any LED library.
 *
 * Sends the WS2812 signal on the matrix pin by toggling it directly (bit-banging),
 * timed with the CPU's cycle counter: green, red, then blue on all 64 LEDs, 1 s each.
 * The board LED changes with every colour.
 *
 * If this lights the matrix and the TM-ONE firmware doesn't, the LED library is at fault.
 * If this doesn't light it either, look at the wiring: solder joints, power, DIN.
 *
 * Flash: sh firmware/flash.sh --sketch test-matrix --no-backup
 */
#include "esp_cpu.h"
#include "soc/gpio_reg.h"

#ifndef MATRIX_PIN
#define MATRIX_PIN D0
#endif
const uint8_t PIXELS = 64;
const uint8_t LEVEL = 10;  // of 255

uint8_t frame[PIXELS * 3];  // G, R, B for each pixel

// WS2812: a 1 is 0.8 µs high, a 0 is 0.4 µs high, each bit lasts 1.25 µs.
void IRAM_ATTR sendFrame(uint32_t mask, const uint8_t *data, uint16_t length) {
  const uint32_t mhz = getCpuFrequencyMhz();
  const uint32_t t0h = mhz * 40 / 100, t1h = mhz * 80 / 100, bit = mhz * 125 / 100;
  portDISABLE_INTERRUPTS();
  uint32_t start = esp_cpu_get_cycle_count();
  for (uint16_t i = 0; i < length; i++) {
    for (uint8_t m = 0x80; m; m >>= 1) {
      uint32_t high = (data[i] & m) ? t1h : t0h;
      while (esp_cpu_get_cycle_count() - start < bit) {}
      start = esp_cpu_get_cycle_count();
      REG_WRITE(GPIO_OUT_W1TS_REG, mask);
      while (esp_cpu_get_cycle_count() - start < high) {}
      REG_WRITE(GPIO_OUT_W1TC_REG, mask);
    }
  }
  portENABLE_INTERRUPTS();
  delayMicroseconds(300);  // latch
}

void setup() {
  Serial.begin(115200);
  pinMode(MATRIX_PIN, OUTPUT);
  digitalWrite(MATRIX_PIN, LOW);
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  static_assert(MATRIX_PIN < 32, "the bit-banging uses the GPIO 0-31 registers");
  const uint8_t colors[3][3] = { { LEVEL, 0, 0 }, { 0, LEVEL, 0 }, { 0, 0, LEVEL } };  // G, R, B
  const char *names[] = { "green", "red", "blue" };
  for (uint8_t c = 0; c < 3; c++) {
    for (uint8_t p = 0; p < PIXELS; p++) memcpy(frame + p * 3, colors[c], 3);
    sendFrame(1UL << MATRIX_PIN, frame, sizeof(frame));
    digitalWrite(LED_BUILTIN, c % 2 ? HIGH : LOW);
    Serial.printf("bit-bang on GPIO%d: %s\n", MATRIX_PIN, names[c]);
    delay(1000);
  }
}
