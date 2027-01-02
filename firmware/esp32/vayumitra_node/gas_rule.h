// Gas safety logic for the ESP32: pure C++, no Arduino calls, so it can be tested on a PC
// (tests/firmware/test_gas_rule.cpp). It is a line-by-line port of edge/safety.py and uses the
// same numbers as edge/config.py.
#pragma once
#include <cmath>
#include <cstdint>

// MQ-2 Rs/R0 from the measured output voltage.
//   The module output is the voltage across its load resistor RL:  V = Vc * RL / (Rs + RL)
//   so  Rs = RL * (Vc - V) / V.  Dividing by the same thing in clean air (V0), RL cancels out:
//   Rs/R0 = 9.8 * [(Vc - V) / V] / [(Vc - V0) / V0]      (9.8 = clean-air Rs/R0, MQ-2 datasheet)
// Returns NAN when the reading cannot be trusted (wire unplugged, not calibrated).
inline float rsR0FromMv(float v_mv, float v0_mv, float vc_mv, float clean_ratio = 9.8f) {
  if (v_mv < 20.0f || v0_mv < 20.0f || v0_mv >= vc_mv) return NAN;
  if (v_mv > vc_mv) v_mv = vc_mv;
  float now = (vc_mv - v_mv) / v_mv;
  float clean = (vc_mv - v0_mv) / v0_mv;
  return clean_ratio * now / clean;
}

// Is this a believable clean-air voltage? Rejects a sensor that is not plugged in (about 0 V) and
// "clean air" that is really gas or a wiring fault. Real modules read roughly 0.1-2.5 V in clean air
// depending on their load resistor, so anything above half the supply (2.5 V) is refused: calibrating
// in gas would teach the board that gas is normal, and the alarm would stay silent.
inline bool calibrationLooksValid(float v0_mv, float vc_mv) {
  return v0_mv >= 60.0f && v0_mv <= 0.5f * vc_mv;
}

// The gas rule. Call onSample() for every reading (every 200 ms).
struct GasRule {
  enum Result { NONE, ALARM_ON, ALARM_OFF };

  // Same thresholds as edge/config.py. Rs/R0: LOWER means MORE gas.
  float alarmBelow = 0.8f;          // about 900 ppm LPG
  float clearAbove = 1.2f;          // about 380 ppm LPG; the gap stops flicker
  int debounceSamples = 2;          // 2 in a row (~400 ms): one noisy sample can't trigger
  uint64_t clearHoldUs = 30000000;  // air must stay clean 30 s before the alarm clears

  bool alarm = false;
  int alarmCount = 0;
  uint64_t firstCrossUs = 0;        // time of the first sample of the run that raised the alarm

  Result onSample(float rs_r0, uint64_t now_us) {
    bool bad = std::isnan(rs_r0);
    if (!alarm) {
      if (!bad && rs_r0 < alarmBelow) {
        if (below_ == 0) firstCrossUs = now_us;
        below_++;
        if (below_ >= debounceSamples) {
          alarm = true;
          alarmCount++;
          cleanTiming_ = false;
          return ALARM_ON;
        }
      } else {
        below_ = 0;                 // a single noisy (or bad) sample doesn't count
      }
      return NONE;
    }
    // Alarm is on: clear only after the air stays above the clear threshold for 30 s.
    if (!bad && rs_r0 > clearAbove) {
      if (!cleanTiming_) {
        cleanTiming_ = true;
        cleanSinceUs_ = now_us;
      }
      if (now_us - cleanSinceUs_ >= clearHoldUs) {
        alarm = false;
        below_ = 0;
        cleanTiming_ = false;
        return ALARM_OFF;
      }
    } else {
      cleanTiming_ = false;         // any dip (or bad reading) restarts the 30 s timer
    }
    return NONE;
  }

 private:
  int below_ = 0;
  bool cleanTiming_ = false;
  uint64_t cleanSinceUs_ = 0;
};

// Test Lab: a simulated gas level, to show the alarm without a lighter (order cmd/sim).
// It can only ADD gas: the rule always gets the worse of the real and the simulated value, so it
// can never hide a real leak. It runs out by itself if the orders stop coming.
struct SimGas {
  float ratio = NAN;
  uint64_t untilUs = 0;

  // Returns false (and changes nothing) for a value that makes no sense. 9.8 = clean air.
  bool set(float rs_r0, uint64_t now_us, uint64_t valid_us) {
    if (std::isnan(rs_r0) || rs_r0 <= 0.0f || rs_r0 > 9.8f) return false;
    ratio = rs_r0;
    untilUs = now_us + valid_us;
    return true;
  }
  void stop() { untilUs = 0; }
  bool active(uint64_t now_us) const { return now_us < untilUs; }
  float worst(float real, uint64_t now_us) const {
    if (!active(now_us)) return real;
    return (std::isnan(real) || ratio < real) ? ratio : real;
  }
};

// The single door to the fan. While locked (gas alarm), every request is refused and the fan is
// left exactly as it was: switching electrics in a gas leak can make a spark.
struct FanGate {
  bool on = false;
  bool locked = false;
  int switches = 0;                 // how many times the fan was actually switched
  int refused = 0;

  // Returns true if done, false if refused because the fan is locked.
  bool request(bool want_on) {
    if (locked) {
      refused++;
      return false;
    }
    if (want_on != on) {
      on = want_on;
      switches++;
    }
    return true;
  }
};
