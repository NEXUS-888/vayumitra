// Copy this file to secrets.h (same folder) and fill in your values.
// secrets.h is in .gitignore, so your Wi-Fi password never goes to GitHub.
#pragma once

#define WIFI_SSID     "your-hotspot-name"
#define WIFI_PASSWORD "your-hotspot-password"

#define MQTT_HOST     "192.168.1.50"   // the Raspberry Pi's IP address on the same Wi-Fi
#define MQTT_PORT     1883
#define MQTT_USER     ""               // leave empty for the local demo broker
#define MQTT_PASS     ""
