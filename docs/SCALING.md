# Does it scale?

Short answer: one laptop-sized stack carried the message rate of **5,000 rooms**, and the gas alarm
does not depend on the stack at all. The AI budget is what grows with the building, not the computing.
Every number below comes from `python tools/load_test.py` → [`results/LOAD_TEST.md`](../results/LOAD_TEST.md)
(raw: [`results/load_test.json`](../results/load_test.json)).

## How it was measured

Fake rooms replay **real** simulator streams (the physics model + edge feature engine output in
`tests/js/fixtures/`, the 11 scenarios we had then) through the **whole** stack: Mosquitto → Node-RED (per-room
correlation, AI pipeline with replayed real answers and the 3 checks, Promise Ledger, building layer)
→ Telegraf → InfluxDB. Each room sends at 20× real time, so 250 rooms send as many messages per
second as 5,000 real rooms reporting every 5 seconds. The 3 demo rooms kept running alongside.
Host: a laptop running Docker Desktop with 8 CPUs and 8 GB of memory. CPU is `docker stats` (100% = one core).

| Rooms sent (= real rooms) | Feature msgs/s | Event delay median / p95 | AI decisions, all 3 checks passed | Node-RED CPU avg / memory max | Telegraf CPU | InfluxDB CPU avg |
|---|---|---|---|---|---|---|
| 10 (200) | 40 | 6.9 / 10.5 ms | 13 of 13 | 4.1% / 83 MiB | 3.1% | 0.7% |
| 50 (1,000) | 200 | 19.8 / 51.9 ms | 66 of 66 | 11.2% / 118 MiB | 5.7% | 1.4% |
| 100 (2,000) | 400 | 30.4 / 52.2 ms | 130 of 130 | 13.9% / 185 MiB | 8.8% | 2.0% |
| 250 (5,000) | 1,000 | 84.7 / 138.3 ms | 320 of 320 | 30.7% / 218 MiB | 17.2% | 10.1% |

*Event delay* = from the moment a room's feature message is sent to the moment the event it starts
comes back over MQTT (broker + Node-RED + broker).

## Why it scales

- **Each room is independent.** State is kept per room (`node-red/lib/rooms.js`); one room's work never
  waits for another's. Adding a room = starting a device with a new `ROOM_ID`.
- **Safety never touches the stack.** The gas alarm, buzzer and fan lock run on each room's device in
  about 200 ms, with or without the server ([SAFETY.md](SAFETY.md)). A slow or busy server can only
  delay advice, never an alarm.
- **The AI is event-driven.** Readings arrive every 5 s, but Gemini is called only when an event
  starts or changes, grouped and rate-limited per room (`trigger.js`). In the 250-room test, 1,000
  feature messages per second led to about 5 AI decisions per second.
- **Wildcard topics.** Node-RED, Telegraf and the pages subscribe to `vayumitra/+/...`; nothing lists the
  rooms by hand.

## Limits, honestly

- **AI budget, not computing, is the limit.** Live Gemini calls grow with the number of events. The
  free tier covers this demo; a real building needs a paid key (see [DEPLOYMENT.md](DEPLOYMENT.md#ai-cost-and-limits)).
  When the budget runs out, rooms get checked rule-based answers; hazards never wait.
- **One Node-RED holds up to 500 rooms** (`MAX_ROOMS` in `rooms.js`, a guard against junk topics).
  For a campus, run one stack per building, or split rooms across Node-RED instances by topic
  (MQTT shared subscriptions), since rooms do not share state except in the building layer.
- **Same machine.** The load generator ran on the same laptop as the stack and shared its CPU.
- **Simulated input.** The streams come from the physics model, not real sensors; message sizes and
  rates match what the real devices will send.
