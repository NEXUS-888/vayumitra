// Tests for the correlation rules (BUILD_PLAN 4.5): each rule enters, exits and
// tells similar situations apart.
const test = require('node:test');
const assert = require('node:assert/strict');
const { RULES, THRESHOLDS: T, ruleById } = require('../../node-red/lib/rules');
const { stream } = require('./helpers');

// Stale air: CO2 high and rising, humidity rising, temperature steady
const STALE = { co2_avg1: 1250, co2_slope: 20, rh_slope: 1, temp_slope: 0.5, occ_co2: 4, occ_voice: 'present' };

test('rule table is complete and readable', () => {
  const ids = RULES.map((r) => r.id);
  for (const id of ['poor_ventilation', 'crowding', 'occupancy_mismatch', 'heat_discomfort', 'muggy_air',
    'lpg_leak', 'smoke_fire', 'cooking_fumes', 'outdoor_pollution', 'noisy_environment',
    'sensor_fault', 'fan_not_helping']) {
    assert.ok(ids.includes(id), `missing rule ${id}`);
  }
  for (const r of RULES) {
    assert.ok(r.label && r.severity, r.id);
    assert.ok(r.enter.length > 0 && r.exit.length > 0, r.id);
    for (const [label, fn] of [...r.enter, ...r.exit, ...r.support]) {
      assert.equal(typeof label, 'string', r.id);
      assert.equal(typeof fn, 'function', r.id);
    }
    assert.ok(Array.isArray(r.evidence) && r.evidence.length > 0, r.id);
    assert.ok(Array.isArray(r.advice.actions), r.id);
    assert.equal(typeof r.summary, 'function', r.id);
  }
});

test('poor ventilation starts only after 2 minutes of persistence', () => {
  const s = stream();
  s.feed(STALE, 115);
  assert.ok(!s.started().includes('poor_ventilation'));
  s.feed(STALE, 10);
  assert.ok(s.started().includes('poor_ventilation'));
});

test('a short CO2 spike does not raise an event', () => {
  const s = stream();
  s.feed(STALE, 60);
  s.feed({}, 300);
  assert.ok(!s.started().includes('poor_ventilation'));
});

test('hysteresis: no flicker between 900 and 1000 ppm, ends below 900', () => {
  const s = stream();
  s.feed(STALE, 150);
  for (let i = 0; i < 10; i++) {           // wobble around the enter threshold
    s.feed({ ...STALE, co2_avg1: 960, co2_slope: -2 }, 30);
    s.feed({ ...STALE, co2_avg1: 1010 }, 30);
  }
  assert.equal(s.started().filter((t) => t === 'poor_ventilation').length, 1);
  assert.ok(!s.ended().includes('poor_ventilation'));
  s.feed({ co2_avg1: 880, co2_slope: -10 }, 10);
  assert.ok(s.ended().includes('poor_ventilation'));
});

test('crowding from CO2 alone, or CO2 + voice; ends at 3 people', () => {
  const a = stream();
  a.feed({ occ_co2: T.crowdCo2 }, 130);
  assert.ok(a.started().includes('crowding'));
  a.feed({ occ_co2: 3 }, 10);
  assert.ok(a.ended().includes('crowding'));

  const b = stream();
  b.feed({ occ_co2: T.crowdWithVoice, occ_voice: 'present' }, 130);
  assert.ok(b.started().includes('crowding'));

  const c = stream();
  c.feed({ occ_co2: T.crowdWithVoice, occ_voice: 'empty' }, 300);
  assert.ok(!c.started().includes('crowding'), 'voice must confirm the lower count');
});

test('heat discomfort with fresh air -> AC advice, never the fan', () => {
  const s = stream();
  s.feed({ heat_index_c: 34, temp_avg1: 31, temp_slope: 1, co2_avg1: 650 }, 130);
  assert.ok(s.started().includes('heat_discomfort'));
  const rule = ruleById('heat_discomfort');
  assert.ok(rule.advice.actions.includes('advise_ac'));
  assert.ok(rule.advice.forbid.includes('fan_on'));
  s.feed({ heat_index_c: 27 }, 10);
  assert.ok(s.ended().includes('heat_discomfort'));
});

test('heat with stale air is blamed on ventilation, not heat', () => {
  const s = stream();
  s.feed({ ...STALE, heat_index_c: 33, co2_avg1: 1400 }, 300);
  assert.ok(s.started().includes('poor_ventilation'));
  assert.ok(!s.started().includes('heat_discomfort'));
});

test('muggy air (high dew point, mild temperature) -> AC dry mode', () => {
  const s = stream();
  s.feed({ dew_point_c: 22, temp_avg1: 26, heat_index_c: 27 }, 130);
  assert.ok(s.started().includes('muggy_air'));
  assert.ok(ruleById('muggy_air').advice.actions.includes('advise_ac'));
  s.feed({ dew_point_c: 17 }, 10);
  assert.ok(s.ended().includes('muggy_air'));
});

test('gas alarm without combustion signs = LPG leak, starts immediately', () => {
  const s = stream();
  s.feed({ gas_rs_r0: 1.5, gas_slope: -0.5 }, 30);
  const msgs = s.safety({ alarm: true, gas_rs_r0: 0.79, fan_locked: true, latency_ms: 210 });
  assert.equal(msgs[0].type, 'lpg_leak');
  assert.equal(msgs[0].state, 'started');
  assert.ok(!s.started().includes('smoke_fire'));
  assert.ok(ruleById('lpg_leak').advice.forbid.includes('fan_on'));
  s.safety({ alarm: false, gas_rs_r0: 1.3 });
  assert.ok(s.ended().includes('lpg_leak'));
});

test('gas alarm with smoke, heat and CO2 rising = smoke/fire, not LPG', () => {
  const s = stream();
  const FIRE = { pm25_avg1: 900, pm25_slope: 300, temp_slope: 4, co2_slope: 40, rh_slope: -8, gas_rs_r0: 1.0, gas_slope: -2 };
  s.feed(FIRE, 30);
  s.safety({ alarm: true, gas_rs_r0: 0.78, fan_locked: true });
  s.feed(FIRE, 10);
  assert.ok(s.started().includes('smoke_fire'));
  assert.ok(!s.started().includes('lpg_leak'));
  // Fire out, smoke falling, alarm still on: must stay smoke_fire (not flip to LPG)
  s.feed({ pm25_avg1: 1500, pm25_slope: -150, temp_slope: -0.5, gas_rs_r0: 0.7 }, 300);
  assert.ok(!s.started().includes('lpg_leak'));
  s.safety({ alarm: false, gas_rs_r0: 1.25 });
  s.feed({ pm25_avg1: 900, pm25_slope: -70 }, 10);
  assert.ok(s.ended().includes('smoke_fire'));
});

test('cooking: particles + heat + moisture, gas well above alarm = cooking, no hazard', () => {
  const s = stream();
  s.feed({ pm25_avg1: 220, pm25_slope: 40, gas_rs_r0: 6.5, gas_slope: -0.5, temp_slope: 1.5, rh_slope: 6, window_open: true }, 130);
  assert.deepEqual(s.started(), ['cooking_fumes']);
  s.feed({ pm25_avg1: 35, pm25_slope: -10 }, 10);
  assert.ok(s.ended().includes('cooking_fumes'));
});

test('outdoor pollution vs stale air need OPPOSITE window advice', () => {
  const s = stream();
  s.feed({ window_open: true, pm25_avg1: 90, pm25_slope: 5, co2_avg1: 620 }, 130);
  assert.ok(s.started().includes('outdoor_pollution'));
  const outdoor = ruleById('outdoor_pollution').advice;
  const stale = ruleById('poor_ventilation').advice;
  assert.ok(outdoor.actions.includes('advise_close_window'));
  assert.ok(outdoor.forbid.includes('advise_open_window'));
  assert.ok(stale.actions.includes('advise_open_window'));
  assert.ok(!stale.actions.includes('advise_close_window'));
  s.feed({ window_open: false, pm25_avg1: 90 }, 10);         // occupants close the window
  assert.ok(s.ended().includes('outdoor_pollution'));
});

test('noise must stay above 55 dBA for 10 minutes', () => {
  const s = stream();
  s.feed({ noise_avg5: 60 }, 590);
  assert.ok(!s.started().includes('noisy_environment'));
  s.feed({ noise_avg5: 60 }, 15);
  assert.ok(s.started().includes('noisy_environment'));
  s.feed({ noise_avg5: 49 }, 10);
  assert.ok(s.ended().includes('noisy_environment'));
});

test('frozen CO2 sensor -> sensor_fault, and NO ventilation events from the bad reading', () => {
  const s = stream();
  s.feed({ ...STALE, fault_flatline: ['co2'], occ_co2: 7 }, 600);
  assert.deepEqual(s.started(), ['sensor_fault']);
  assert.ok(ruleById('sensor_fault').advice.actions.includes('advise_check_sensor'));
});

test('sensor_fault ends after 2 minutes without faults', () => {
  const s = stream();
  s.feed({ fault_jump: ['temp'] }, 5);
  assert.ok(s.started().includes('sensor_fault'));
  s.feed({}, 100);
  assert.ok(!s.ended().includes('sensor_fault'));
  s.feed({}, 30);
  assert.ok(s.ended().includes('sensor_fault'));
});

test('closed loop: fan on 10 min but CO2 still rising -> fan_not_helping', () => {
  const s = stream();
  s.feed({ ...STALE, fan_on: true, ach: 4.5 }, 9 * 60);
  assert.ok(!s.started().includes('fan_not_helping'));
  s.feed({ ...STALE, fan_on: true, ach: 4.5 }, 3 * 60);
  assert.ok(s.started().includes('fan_not_helping'));
  assert.ok(ruleById('fan_not_helping').advice.actions.includes('advise_open_window'));
  s.feed({ ...STALE, fan_on: true, co2_slope: -5 }, 10);
  assert.ok(s.ended().includes('fan_not_helping'));
});

test('occupancy mismatch: camera count and CO2 estimate differ by 3 or more', () => {
  const s = stream();
  s.feed({ occ_co2: 2 }, 30);
  s.camera({ people_count: 6, file: 'x.jpg', faces_blurred: 6 });
  s.feed({ occ_co2: 2 }, 10);
  assert.ok(s.started().includes('occupancy_mismatch'));
  s.camera({ people_count: 3, file: 'y.jpg', faces_blurred: 3 });
  s.feed({ occ_co2: 2 }, 10);
  assert.ok(s.ended().includes('occupancy_mismatch'));
});

test('stock photos (simulation) never feed the people count; only a real camera does', () => {
  const s = stream();
  s.feed({ occ_co2: 2 }, 30);
  s.camera({ people_count: 9, file: 'x.jpg', faces_blurred: 9, source: 'stock_photo' });
  s.feed({ occ_co2: 2 }, 30);
  assert.ok(!s.started().includes('occupancy_mismatch'));
});

// ---- Air Audit: a measured weak fan becomes an event ----
const AUDIT_WEAK = { ...STALE, co2_avg1: 1300, co2_slope: -25, occ_voice: 'empty', window_open: false,
  audit_fan_pct: 33, audit_ach_measured: 1.82, audit_ach_assumed: 4.5, audit_precision_pct: 0.9 };

test('weak_fan: an Air Audit measuring the fan below 60% raises it at once, with the numbers', () => {
  const s = stream();
  s.feed(AUDIT_WEAK, 5);
  assert.ok(s.started().includes('weak_fan'));
  const ev = s.events.find((e) => e.type === 'weak_fan' && e.state === 'started');
  assert.equal(ev.evidence.audit_fan_pct, 33);
  assert.equal(ev.evidence.audit_ach_measured, 1.82);
  assert.ok(ruleById('weak_fan').advice.actions.includes('advise_service_fan'));
});

test('weak_fan: no audit yet (null), or a healthy fan, raises nothing', () => {
  const s = stream();
  s.feed({ ...STALE, audit_fan_pct: null, audit_ach_measured: null }, 300);
  s.feed({ ...STALE, audit_fan_pct: 96, audit_ach_measured: 4.3 }, 300);
  assert.ok(!s.started().includes('weak_fan'));
});

test('weak_fan: ends when a later audit finds the fan repaired', () => {
  const s = stream();
  s.feed(AUDIT_WEAK, 5);
  s.feed({ ...AUDIT_WEAK, audit_fan_pct: 95, audit_ach_measured: 4.3 }, 5);
  assert.ok(s.events.some((e) => e.type === 'weak_fan' && e.state === 'ended'));
});

test('poor ventilation summary says "falling" when CO2 is falling (no "rising -27")', () => {
  const s = ruleById('poor_ventilation').summary;
  assert.match(s({ co2_avg1: 1271, co2_slope: -27, occ_co2: 4, window_open: false }), /falling 27 ppm\/min/);
  assert.match(s({ co2_avg1: 1117, co2_slope: 56, occ_co2: 6, window_open: false }), /rising 56 ppm\/min/);
});

// Found by hand in the Test Lab: "too hot" forbids the fan, and it kept forbidding it after the air
// went stale. The other order (stale first, then hot) already worked.
for (const [id, before] of [['heat_discomfort', { heat_index_c: 34, temp_avg1: 33, temp_slope: 0.5 }],
  ['muggy_air', { dew_point_c: 24, temp_avg1: 26, rh_avg1: 90 }]]) {
  test(`${id} gives way when the air also becomes stale, so the fan is allowed again`, () => {
    const s = stream();
    s.feed({ ...before, co2_avg1: 700 }, 300);
    assert.ok(s.started().includes(id));
    s.feed({ ...before, ...STALE, temp_avg1: before.temp_avg1 }, 300);
    assert.ok(s.started().includes('poor_ventilation'));
    assert.ok(s.ended().includes(id));
  });
}

// Found on the real board: after a hot spell CO2 already stood at 1,800 ppm, but not rising any more
test('air that already is very stale counts, also when CO2 stands still', () => {
  const s = stream();
  s.feed({ ...STALE, co2_avg1: 1800, co2_slope: -0.3, rh_slope: -0.2, temp_slope: 0 }, 300);
  assert.ok(s.started().includes('poor_ventilation'));
  const mild = stream();
  mild.feed({ ...STALE, co2_avg1: 1250, co2_slope: -0.3 }, 300);          // below 1,500 it must be rising
  assert.ok(!mild.started().includes('poor_ventilation'));
});

test('a room that cools down can be stale, a room that heats up is not called stale', () => {
  const cooling = stream();
  cooling.feed({ ...STALE, temp_slope: -15 }, 300);
  assert.ok(cooling.started().includes('poor_ventilation'));
  const heating = stream();
  heating.feed({ ...STALE, co2_avg1: 1800, temp_slope: 5 }, 300);
  assert.ok(!heating.started().includes('poor_ventilation'));
});
