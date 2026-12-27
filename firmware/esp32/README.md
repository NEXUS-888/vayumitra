# VayuMitra ESP32 node (finale hardware)

Arduino firmware for the in-room sensor node: DHT11, INMP441 microphone, MQ-2 gas sensor,
buzzer, LEDs, fan and a window switch. The **gas safety rule runs on the ESP32 itself**, so the
alarm works even with Wi-Fi, the Raspberry Pi or the AI down.

| File | What it is |
|---|---|
| `vayumitra_node/vayumitra_node.ino` | main program: safety task, mic task, Wi-Fi/MQTT loop |
| `vayumitra_node/gas_rule.h` | the gas rule and fan lock, plain C++ (a port of `edge/safety.py`) |
| `vayumitra_node/config.h` | pins, timings, mic settings |
| `vayumitra_node/mic_health.h` | checks the mic sends real sound (a dead mic reports `mic_ok: false`, no noise numbers), speech detector, dBA filter |
| `vayumitra_node/wifi_portal.h` | Wi-Fi setup page on your phone, reconnecting, and keeping the radio cool |
| `mic_diag/mic_diag.ino` | separate test program: is the INMP441 alive? (flash it, read the Serial Monitor, then flash `vayumitra_node` again) |
| `vayumitra_node/secrets.example.h` | copy to `secrets.h` with your Wi-Fi and Pi address (not committed) |

- How to install, flash and wire it, step by step: `docs/WIRING.md`
- Parts and pin map: `docs/HARDWARE.md`

Test the gas rule on a PC (no ESP32 needed), from the repo root:

```
g++ -std=c++17 -Wall -I firmware/esp32/vayumitra_node tests/firmware/test_gas_rule.cpp -o test_gas_rule
./test_gas_rule
```

Serial Monitor (115200 baud) commands: `status` (also chip temperature), `mqtt <ip>` (hub address), `portal` (setup page), `wifi`, `wifi_drop` (test: lose Wi-Fi, reconnect by itself), `wifi_reset`, `cal` (re-calibrate the MQ-2 in clean air), `uncal` (erase it), `mic` (raw mic signal check), `switch` (watch the window switch 15 s), `fan` (spin the fan 5 s), `led` (blink the red LED),
`test` (beep + fan for 2 s).
