# Wiring guide: VayuMitra ESP32 node

Build it **one part at a time**. Flash the firmware first (Part A), then add each part and check it
in the Serial Monitor before moving on. If something fails, you know it is the part you just added.

Layout: **one breadboard** for the parts; the **ESP32 stays off the breadboard** and connects with
**female-to-male jumper wires** (female end on the ESP32 pin, male end in the breadboard).

Parts list and pin map: `docs/HARDWARE.md`. Firmware: `firmware/esp32/vayumitra_node/`.

## Before you start: 4 rules

1. **Unplug the USB cable every time you change wiring.** Plug in only to test.
2. **3.3 V parts never touch 5 V.** INMP441, DHT11 and the ESP32 GPIO pins are 3.3 V only.
3. **Find pins by the label printed on the ESP32 board** (e.g. `D34`/`34`, `VIN`, `3V3`), not by
   counting. Different ESP32 boards put pins in different places.
4. Check every wire against the table before plugging in. A wrong 5 V wire can kill the ESP32.

Wires needed: about **25 female-to-male** and **10 male-to-male**.

---

## Part A: Software (do this once, nothing wired yet)

1. Install **Arduino IDE 2** (arduino.cc).
2. *File → Preferences → Additional boards manager URLs*, add:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. *Tools → Board → Boards Manager*: install **esp32 by Espressif Systems** (version 3.x).
4. *Tools → Manage Libraries*: install
   - **PubSubClient** (Nick O'Leary)
   - **ArduinoJson** (Benoit Blanchon), version 7
   - **DHT sensor library** (Adafruit); say yes to also install **Adafruit Unified Sensor**
5. Open `firmware/esp32/vayumitra_node/vayumitra_node.ino`.
6. In that folder, copy `secrets.example.h` to **`secrets.h`** and fill in your phone hotspot name,
   password and the Raspberry Pi's IP address (leave the IP as it is if you don't know it yet).
7. Plug the ESP32 into the laptop. *Tools → Board*: **ESP32 Dev Module**. *Tools → Port*: the new
   COM port. (No port? Install the **CP210x** or **CH340** USB driver; the chip name is printed
   near the USB socket.)
8. Click **Upload**. If it says *"Failed to connect"*, hold the **BOOT** button on the ESP32 until
   uploading starts.
9. *Tools → Serial Monitor*, **115200 baud**. You should see `VayuMitra ESP32 node, room room1` and
   a reading line every 5 s (values say `nan` because nothing is connected yet; that is fine).

---

## Part B: Wiring

### Identify the parts first

| Part | How to tell |
|---|---|
| 330 Ω resistor | bands **orange-orange-brown** (5-band: orange-orange-black-black) |
| 1 kΩ resistor | **brown-black-red** (5-band: brown-black-black-brown) |
| 10 kΩ resistor | **brown-black-orange** (5-band: brown-black-black-red) |
| LED | long leg = + (anode), short leg = − |
| 1N4007 diode | the **grey stripe** end is the cathode |
| BC547 | flat face towards you, legs down: **C - B - E** |
| PN2222A | flat face towards you, legs down: **E - B - C** (opposite of BC547) |
| Active buzzer | sealed black bottom; longer leg / "+" = positive |

**Breadboard basics:** each numbered row has two halves: holes **a-e** are joined together, and
holes **f-j** are joined together (the middle gap separates them). "Row 5 left" means any hole
a-e of row 5; "row 5 right" means any hole f-j of row 5. The long **+ / −** lines along each edge
are the power rails.

### Breadboard plan (half-size board, rows 1-30)

```
 LEFT RAILS          LEFT HALF (a-e): 5 V parts       RIGHT HALF (f-j): 3.3 V parts     RIGHT RAILS
 + = 5 V             rows 1-4    red LED              rows 2-4    DHT11                 + = 3.3 V
 − = GND             rows 6-9    green LED            rows 10-12  mic SCK / WS / SD     − = GND
                     rows 11-19  buzzer + BC547
                     rows 21-24  fan + PN2222A
                     rows 26-30  MQ-2 divider
```

### Step 1: Power rails

| Wire | Type | From | To |
|---|---|---|---|
| P1 | F-M | ESP32 `VIN` (or `5V`) | **left + rail** → label it **5 V** |
| P2 | F-M | ESP32 `GND` | **left − rail** |
| P3 | F-M | ESP32 `3V3` | **right + rail** → label it **3.3 V** |
| P4 | M-M | left − rail | right − rail (joins the two GNDs; **required**) |

✅ **Check:** plug in USB; the ESP32's power LED lights. Unplug.

### Step 2: LEDs (red = gas alarm, green = status)

| Item | From | To |
|---|---|---|
| F-M wire | ESP32 `GPIO18` | row 1 left |
| 330 Ω | row 1 left | row 3 left |
| **Red LED** | long leg row 3 left | short leg row 4 left |
| M-M wire | row 4 left | left − rail (GND) |
| F-M wire | ESP32 `GPIO19` | row 6 left |
| 330 Ω | row 6 left | row 8 left |
| **Green LED** | long leg row 8 left | short leg row 9 left |
| M-M wire | row 9 left | left − rail (GND) |

✅ **Check:** plug in. The **green LED blinks** ("needs attention": gas sensor and Wi-Fi not ready
yet). That is correct for now.

### Step 3: Buzzer (through a BC547 transistor)

The ESP32 pin is too weak to drive the buzzer, so it switches a transistor, and the transistor
switches the buzzer.

| Item | From | To |
|---|---|---|
| **BC547** | flat face towards you: C in row 12, B in row 13, E in row 14 (left half) | |
| F-M wire | ESP32 `GPIO27` | row 11 left |
| 1 kΩ | row 11 left | row 13 left (base) |
| M-M wire | row 14 left (emitter) | left − rail (GND) |
| **Buzzer** | + leg in row 16 left, − leg in row 19 left (any two free rows) | |
| M-M wire | row 16 left (buzzer +) | left + rail (**5 V**) |
| M-M wire | row 19 left (buzzer −) | row 12 left (collector) |

✅ **Check:** type **`test`** in the Serial Monitor. Short **beep** and the red LED flashes.

### Step 4: Fan (through a 2N2222A / PN2222A transistor and a 1N4007 diode)

| Item | From | To |
|---|---|---|
| **2N2222A / PN2222A** | flat face towards you: E in row 22, B in row 23, C in row 24 (left half) | |
| F-M wire | ESP32 `GPIO23` | row 21 left |
| **330 Ω** | row 21 left | row 23 left (base) |
| **F-M wire** | row 22 left (emitter) | a **second GND pin on the ESP32**, not the − rail (see below) |
| Fan **red** wire | | left + rail (**5 V**) |
| Fan **black** wire | | row 24 left (collector) |
| **1N4007 diode** | **striped end → left + rail (5 V)** | plain end → row 24 left |

**Why the fan needs its own GND wire:** measured on our board, with the fan and the MQ-2 sharing one GND
wire, the gas reading jumps from about 8.3 to 4.7 the moment the fan starts (the fan's current lifts the
shared ground by about 0.24 V). It is not gas, but the screen would say "Vapours". After moving the wire, type `cal`.

Use **330 Ω** here, not 1 kΩ: a motor needs a big current surge to start, and with 1 kΩ the
transistor could not deliver it (tested: the fan did not start with 1 kΩ, did with 330 Ω).
If it is printed "P2N2222A", the outer legs are swapped (C - B - E); if the fan doesn't spin,
flip the transistor (harmless). The diode
protects the transistor when the fan motor stops. **The stripe must face 5 V**, otherwise it
short-circuits the supply. Fan wires are thin: twist the strands tight, or solder them to a
M-M jumper.

✅ **Check:** type **`test`**: beep, then the fan spins for 2 s. If the ESP32 restarts when the fan
starts, the USB port is too weak: power the ESP32 from a phone charger instead.

### Step 5: Window switch

The switch has flat tabs with a small hole in each; they don't fit a breadboard. Solder a wire to
the **middle** tab and to **one outer** tab, or (no soldering iron) push a bare wire through each hole
and twist it tight. A leg cut from a spare 1N4007 diode or resistor works well as that wire. No
switch at all? Use a plain wire on GPIO13: plugged into GND = window open, pulled out = window shut.

| Wire | From | To |
|---|---|---|
| F-M (female end on the ESP32) | switch **middle** tab | ESP32 `GPIO13` |
| M-M | switch **outer** tab | left − rail (GND) |

✅ **Check:** slide it. The Serial Monitor line switches between `window open` and `window shut`.
Mark which side means "open".

### Step 6: DHT11 (right half, 3.3 V)

**3-pin module:** plug it into the right half, one pin per row: rows 2, 3, 4.

| Wire | From | To |
|---|---|---|
| M-M | row of **+ / VCC** | right + rail (**3.3 V**) |
| M-M | row of **− / GND** | right − rail (GND) |
| F-M | ESP32 `GPIO4` | row of **S / OUT / DATA** |

**Bare 4-leg sensor** (grille facing you, legs 1-4 from left): 1 → 3.3 V, 2 → `GPIO4` plus a
**10 kΩ from leg 2 to 3.3 V**, 3 → nothing, 4 → GND.

✅ **Check:** shows the room temperature; breathe on it and humidity rises. `nan` = wrong/loose wire.

### Step 7: INMP441 microphone (right half, 3.3 V only)

Its header pins must be **soldered**. Connect with F-M wires (female end on the mic pins).
**5 V will destroy it.**

| Wire | From | To |
|---|---|---|
| F-M | mic **VDD** | right + rail (**3.3 V**) |
| F-M | mic **GND** | right − rail |
| F-M | mic **L/R** | right − rail (selects the left channel) |
| F-M | mic **SCK** | row 10 right |
| F-M | ESP32 `GPIO26` | row 10 right |
| F-M | mic **WS** | row 11 right |
| F-M | ESP32 `GPIO25` | row 11 right |
| F-M | mic **SD** | row 12 right |
| F-M | ESP32 `GPIO33` | row 12 right |
| 100 nF ("104") | right + rail | right − rail (either way round) |

(With female-to-female wires you could connect SCK/WS/SD straight to the ESP32 and skip rows 10-12.)

✅ **Check:** quiet room: `noise` about 35-50 dB. Talk: it jumps, and `voice` goes above 0.3.
`MIC: I2S start failed` or a stuck value = check SCK/WS/SD and that L/R is on GND.

### Step 8: MQ-2 gas sensor (left half, with a voltage divider)

The MQ-2 runs on 5 V and its AO output can reach 5 V, but `GPIO34` takes at most 3.3 V. The
divider scales it to two-thirds. **Never connect AO straight to GPIO34.**

```
MQ-2 AO ──[10k]──● row 28 ──[10k]── row 30 ──[10k]── GND rail
                 │
              GPIO34
```

| Item | From | To |
|---|---|---|
| F-M | MQ-2 **VCC** | left + rail (**5 V**) |
| F-M | MQ-2 **GND** | left − rail |
| F-M | MQ-2 **AO** | row 26 left |
| 10 kΩ | row 26 left | row 28 left |
| F-M | ESP32 `GPIO34` | row 28 left |
| 10 kΩ | row 28 left | row 30 left |
| 10 kΩ | row 30 left | left − rail (GND) |
| 100 nF ("104") | left + rail | left − rail, near the MQ-2 wires |
| MQ-2 **DO** | **nothing** | |

✅ **Check:**
1. The MQ-2 gets **warm**. Normal (it has a heater).
2. The line shows `(warming up)` for the first 2 minutes; the gas alarm is not armed yet.
3. After 2 minutes, the first time only, it **auto-calibrates** for 10 s and prints
   `GAS: calibrated` (saved; survives restarts). **Keep lighters away during this.**
4. A new MQ-2 drifts for its first **24-48 hours** powered on. After that, type **`cal`** once in
   clean air.

### Step 9: Gas alarm test (with a supervisor, in a ventilated room)

1. Hold an **unlit** butane lighter near the MQ-2 and press the gas button 1-2 s. **Never a flame.**
2. Within about a second: **buzzer on, red LED on, green LED off**, and the Serial Monitor prints
   `*** GAS ALARM ***`. The fan is **locked** exactly as it was.
3. Move the lighter away. The alarm clears after **30 s** of clean air.

The alarm runs entirely on the ESP32: it works with Wi-Fi, the Pi or the AI down.

### Final check before every power-on

- [ ] Left + rail = 5 V (from VIN), right + rail = 3.3 V (from 3V3). Labelled. Never joined.
- [ ] The two − rails are joined.
- [ ] INMP441 and DHT11 are on the **right** (3.3 V) rail.
- [ ] MQ-2 AO goes **through the divider**, never straight to GPIO34.
- [ ] Diode stripe on the 5 V side.
- [ ] Transistor legs: BC547 = C-B-E, PN2222A = E-B-C.

---

## Part C: Connect to the Raspberry Pi

The hub can be the Raspberry Pi or a laptop.

1. Turn on your **phone hotspot** (2.4 GHz); connect the hub to it.
2. On the hub: `docker compose -f docker-compose.yml -f docker-compose.esp32.yml up -d --build`
   (Windows laptop: just double-click `start_esp32.bat`)
3. Find the hub's IP address (Pi: `hostname -I`, Windows: `ipconfig`).
4. Tell the ESP32, no upload needed:
   - **Phone:** if the ESP32 has no Wi-Fi, it opens its own network `VayuMitra-Setup-room1` (password in
     `config.h`). Join it, open http://192.168.4.1, pick your hotspot and enter the hub's IP. It switches
     itself off once connected.
   - **Serial Monitor:** `mqtt <IP>` changes only the hub address; `portal` opens the setup page by hand.
5. `status` should say `Wi-Fi ok  MQTT ok`, and the green LED goes **steady**.

## Troubleshooting

| Problem | Likely cause |
|---|---|
| No COM port | USB driver (CP210x / CH340), or a charge-only USB cable |
| Upload fails | Hold **BOOT** while it says "Connecting…" |
| ESP32 restarts when the fan starts | Weak USB port: use a phone charger (1 A or more) |
| Fan never spins | PN2222A legs reversed (E/C swapped), or diode stripe on the wrong side |
| Buzzer silent on `test` | BC547 legs reversed, or passive buzzer used |
| `T nan` | DHT11 data not on GPIO4, or bare sensor without the 10 kΩ pull-up |
| Gas `0 mV` / green keeps blinking after warm-up | AO wire or divider loose; row 28 must go to GPIO34 |
| Readings jump around randomly | a loose female connector on the ESP32 pins: press each one on firmly |
| `MQTT not reachable` | The hub's IP changed (type `mqtt <new IP>`), hub not on the same hotspot, or started without `docker-compose.esp32.yml` |
| Gas tile says "Vapours" whenever the fan runs | The fan shares the MQ-2's GND wire: give the fan its own (Step 4) |
