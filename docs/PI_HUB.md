# Running the hub on a Raspberry Pi 4

The hub is the same Docker stack as on a laptop. Nothing is rebuilt or rewritten for the Pi.

**Status:** not yet run on a real Pi. Checked so far: every image and Python package we pin has a 64-bit ARM version.
Tick the list below on the real Pi before relying on it.

## Before the event (needs internet, about 30 minutes)

1. Raspberry Pi OS **64-bit** (check: `uname -m` prints `aarch64`). 4 GB of memory or more, a 32 GB card, the official power supply.
2. Install Docker: `curl -fsSL https://get.docker.com | sh`, then `sudo usermod -aG docker $USER`, then log out and in.
3. Get the project: `git clone https://github.com/NEXUS-888/vayumitra.git && cd vayumitra && cp .env.example .env`
4. Download and build everything once: `docker compose -f docker-compose.yml -f docker-compose.esp32.yml up -d --build`

After this it starts without internet. Only new live Gemini answers need it.

## Checklist

- [ ] `docker compose ps` shows every service running.
- [ ] http://localhost:1880/copilot/ opens in the Pi's own browser (the pages are only served on the Pi itself).
- [ ] The Pi and the ESP32 are on the same phone hotspot. `hostname -I` gives the Pi's address; tell the board: `mqtt <address>`.
- [ ] The classroom card shows the real temperature, and changes when you breathe on the sensor.
- [ ] Gas test: the buzzer sounds. **Then unplug the Pi and test again: it must still sound.**
- [ ] After ten minutes: `docker stats --no-stream` and `vcgencmd measure_temp` (add a fan or heat sink above 75 °C).
- [ ] Pull the power, plug it in again: the stack comes back by itself.

## If the Pi is too slow or fails

Use the laptop as the hub (`start_esp32.bat`). Tell the board the laptop's address with `mqtt <address>`. Nothing else changes,
and the gas alarm never depended on the hub.
