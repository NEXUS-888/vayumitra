// Host tests for the ESP32 gas safety logic (firmware/esp32/vayumitra_node/gas_rule.h).
// The same cases as tests/python/test_safety.py, so the ESP32 behaves like the tested Python rule.
//
// Run (any PC with g++):
//   g++ -std=c++17 -Wall -I firmware/esp32/vayumitra_node tests/firmware/test_gas_rule.cpp -o test_gas_rule && ./test_gas_rule
#include <cmath>
#include <cstdio>

#include "gas_rule.h"

static int failures = 0;
static int checks = 0;
#define CHECK(cond)                                                     \
  do {                                                                  \
    checks++;                                                           \
    if (!(cond)) {                                                      \
      failures++;                                                       \
      std::printf("  FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);     \
    }                                                                   \
  } while (0)

const float CLEAN = 9.8f;
const float LEAK = 0.5f;
const uint64_t STEP_US = 200000;   // one sample every 200 ms

// Feeds samples every 200 ms and remembers the time.
struct Harness {
  GasRule rule;
  uint64_t now_us = 0;
  GasRule::Result feed(float value, int count = 1) {
    GasRule::Result last = GasRule::NONE;
    for (int i = 0; i < count; i++) {
      GasRule::Result r = rule.onSample(value, now_us);
      if (r != GasRule::NONE) last = r;
      now_us += STEP_US;
    }
    return last;
  }
};

void test_alarm_triggers_within_one_second() {
  Harness h;
  h.feed(CLEAN, 10);
  uint64_t first_leak_us = h.now_us;
  CHECK(h.feed(LEAK, 2) == GasRule::ALARM_ON);
  CHECK(h.rule.alarm);
  CHECK(h.rule.firstCrossUs == first_leak_us);
  CHECK(h.now_us - first_leak_us < 1000000);
}

void test_single_spike_does_not_trigger() {
  Harness h;
  h.feed(CLEAN, 5);
  h.feed(LEAK, 1);
  h.feed(CLEAN, 1);
  h.feed(LEAK, 1);
  h.feed(CLEAN, 5);
  CHECK(!h.rule.alarm);
}

void test_value_at_threshold_does_not_trigger() {
  Harness h;
  h.feed(0.8f, 10);   // "below 0.8" means strictly below, same as Python
  CHECK(!h.rule.alarm);
}

void test_clears_only_after_30_s_clean() {
  Harness h;
  h.feed(LEAK, 3);
  CHECK(h.rule.alarm);
  h.feed(CLEAN, 149);                       // 29.8 s of clean air: still on
  CHECK(h.rule.alarm);
  CHECK(h.feed(CLEAN, 2) == GasRule::ALARM_OFF);
  CHECK(!h.rule.alarm);
}

void test_hysteresis_band_keeps_alarm_on() {
  Harness h;
  h.feed(LEAK, 3);
  h.feed(1.0f, 300);                        // between 0.8 and 1.2 for 60 s: not clean enough
  CHECK(h.rule.alarm);
}

void test_dip_restarts_clear_timer() {
  Harness h;
  h.feed(LEAK, 3);
  h.feed(CLEAN, 100);                       // 20 s clean
  h.feed(1.0f, 1);                          // a dip back into the band
  h.feed(CLEAN, 100);                       // another 20 s: timer restarted, so still on
  CHECK(h.rule.alarm);
  h.feed(CLEAN, 60);
  CHECK(!h.rule.alarm);
}

void test_alarm_can_fire_again_after_clearing() {
  Harness h;
  h.feed(LEAK, 3);
  h.feed(CLEAN, 200);
  CHECK(!h.rule.alarm);
  CHECK(h.feed(LEAK, 2) == GasRule::ALARM_ON);
  CHECK(h.rule.alarmCount == 2);
}

void test_nan_sample_never_counts_as_gas_or_clean() {
  Harness h;
  h.feed(LEAK, 1);
  h.feed(NAN, 1);                           // a bad reading breaks the run of "below"
  h.feed(LEAK, 1);
  CHECK(!h.rule.alarm);
  h.feed(LEAK, 2);
  CHECK(h.rule.alarm);
  h.feed(NAN, 200);                         // bad readings never clear an alarm
  CHECK(h.rule.alarm);
}

// ---- Rs/R0 from the MQ-2 voltage ----
void test_rs_r0_is_clean_air_value_at_calibration_voltage() {
  float r = rsR0FromMv(1000.0f, 1000.0f, 5000.0f);
  CHECK(std::fabs(r - 9.8f) < 0.001f);
}

void test_rs_r0_drops_when_voltage_rises() {
  // More gas -> lower sensor resistance -> higher output voltage -> lower Rs/R0
  CHECK(rsR0FromMv(3000.0f, 1000.0f, 5000.0f) < rsR0FromMv(1500.0f, 1000.0f, 5000.0f));
  CHECK(rsR0FromMv(3000.0f, 1000.0f, 5000.0f) < 9.8f);
}

void test_rs_r0_known_value() {
  // clean: V0 = 1000 mV -> (5000-1000)/1000 = 4.0 ; now: V = 2500 -> (2500)/2500 = 1.0
  // Rs/R0 = 9.8 * 1.0 / 4.0 = 2.45
  CHECK(std::fabs(rsR0FromMv(2500.0f, 1000.0f, 5000.0f) - 2.45f) < 0.001f);
}

void test_rs_r0_bad_input_is_nan() {
  CHECK(std::isnan(rsR0FromMv(0.0f, 1000.0f, 5000.0f)));     // wire unplugged
  CHECK(std::isnan(rsR0FromMv(1000.0f, 0.0f, 5000.0f)));     // not calibrated
  CHECK(std::isnan(rsR0FromMv(5000.0f, 1000.0f, 5000.0f)) == false);  // full gas is a real reading
  CHECK(rsR0FromMv(5000.0f, 1000.0f, 5000.0f) < 0.8f);       // and it is an alarm-level reading
}

// ---- Calibration sanity check ----
void test_calibration_rejects_missing_sensor() {
  CHECK(!calibrationLooksValid(0.0f, 5000.0f));      // GPIO34 tied to GND / sensor not plugged in
  CHECK(!calibrationLooksValid(40.0f, 5000.0f));
  CHECK(!calibrationLooksValid(4500.0f, 5000.0f));   // "clean air" can't be this high: gas present or AO shorted to 5 V
}

void test_calibration_accepts_normal_clean_air() {
  CHECK(!calibrationLooksValid(3500.0f, 5000.0f));   // first switched on near gas: must not be saved as clean air
  CHECK(calibrationLooksValid(150.0f, 5000.0f));     // module with 1k load resistor
  CHECK(calibrationLooksValid(1500.0f, 5000.0f));    // module with 10k load resistor
}

// ---- Fan gate: the single door to the fan ----
void test_fan_command_refused_while_locked() {
  FanGate fan;
  CHECK(fan.request(true));
  CHECK(fan.on);
  fan.locked = true;
  CHECK(!fan.request(false));
  CHECK(fan.on);                            // relay left exactly as it was
  CHECK(fan.refused == 1);
  fan.locked = false;
  CHECK(fan.request(false));
  CHECK(!fan.on);
}

void test_locking_does_not_switch_the_fan() {
  FanGate fan;
  fan.locked = true;                        // fan was off when the alarm came
  CHECK(!fan.request(true));
  CHECK(!fan.on);
  CHECK(fan.switches == 0);
}

// ---- Test Lab: simulated gas (SimGas) ----
const uint64_t SIM_US = 5000000;

void test_simulated_gas_rings_the_same_alarm() {
  Harness h;
  SimGas sim;
  sim.set(0.5f, h.now_us, SIM_US);
  CHECK(h.feed(sim.worst(CLEAN, h.now_us), 2) == GasRule::ALARM_ON);
}

void test_simulated_gas_can_never_hide_a_real_leak() {
  SimGas sim;
  sim.set(9.8f, 0, SIM_US);                        // "simulate clean air" while gas is really leaking
  CHECK(sim.worst(LEAK, 1) == LEAK);
  CHECK(!sim.set(50.0f, 0, SIM_US));               // cleaner than clean air is refused
  sim.set(0.5f, 0, SIM_US);
  CHECK(sim.worst(0.2f, 1) == 0.2f);               // the real one is worse: it counts
}

void test_simulated_gas_runs_out_by_itself() {
  SimGas sim;
  sim.set(0.5f, 0, SIM_US);
  CHECK(sim.active(SIM_US - 1) && sim.worst(CLEAN, SIM_US - 1) == 0.5f);
  CHECK(!sim.active(SIM_US) && sim.worst(CLEAN, SIM_US) == CLEAN);
  sim.set(0.5f, 0, SIM_US);
  sim.stop();
  CHECK(!sim.active(1));
}

void test_simulated_gas_works_while_the_sensor_warms_up_and_bad_numbers_are_refused() {
  SimGas sim;
  CHECK(std::isnan(sim.worst(NAN, 0)));            // nothing simulated: still no reading
  CHECK(!sim.set(NAN, 0, SIM_US) && !sim.set(-1.0f, 0, SIM_US) && !sim.set(0.0f, 0, SIM_US));
  CHECK(!sim.active(1));
  CHECK(sim.set(0.5f, 0, SIM_US) && sim.worst(NAN, 1) == 0.5f);
}

int main() {
  test_alarm_triggers_within_one_second();
  test_single_spike_does_not_trigger();
  test_value_at_threshold_does_not_trigger();
  test_clears_only_after_30_s_clean();
  test_hysteresis_band_keeps_alarm_on();
  test_dip_restarts_clear_timer();
  test_alarm_can_fire_again_after_clearing();
  test_nan_sample_never_counts_as_gas_or_clean();
  test_rs_r0_is_clean_air_value_at_calibration_voltage();
  test_rs_r0_drops_when_voltage_rises();
  test_rs_r0_known_value();
  test_rs_r0_bad_input_is_nan();
  test_calibration_rejects_missing_sensor();
  test_calibration_accepts_normal_clean_air();
  test_fan_command_refused_while_locked();
  test_locking_does_not_switch_the_fan();
  test_simulated_gas_rings_the_same_alarm();
  test_simulated_gas_can_never_hide_a_real_leak();
  test_simulated_gas_runs_out_by_itself();
  test_simulated_gas_works_while_the_sensor_warms_up_and_bad_numbers_are_refused();
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
