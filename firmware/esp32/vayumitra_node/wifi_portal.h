// VayuMitra Wi-Fi + MQTT setup portal (no third-party libraries: built-in ESP32 core only).
//
// How it works:
//   - On boot, loads saved Wi-Fi / MQTT settings from NVS flash ("vmwifi"). If none are saved yet,
//     falls back to the values in secrets.h (ignoring the "your-hotspot-name" placeholder).
//   - If Wi-Fi does not connect within SETUP_AP_AFTER_MS (or you type "portal" in Serial Monitor),
//     it starts a password-protected setup Wi-Fi network (SETUP_AP_SSID) in WIFI_AP_STA mode.
//   - Connect with your phone, pick your 2.4 GHz hotspot, enter the password and MQTT broker IP.
//     The ESP32 tests the connection FIRST; credentials are saved to flash ONLY after Wi-Fi
//     actually connects, and the setup AP turns off a few seconds later so the phone sees the IP.
//   - Everything runs cooperatively in loop(). The gas safetyTask on core 1 never touches this file.
#pragma once

#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <ArduinoJson.h>

#include "config.h"

namespace WifiPortal {

struct Config {
  String ssid;
  String pass;
  String mqttHost;
  uint16_t mqttPort;
  String mqttUser;
  String mqttPass;
};

// Active config (persisted buffer for PubSubClient::setServer, which stores a raw pointer).
inline Config active;
inline char mqttHostBuf[65] = "";

// Optional status callback supplied by the main sketch for the info header.
inline bool (*alarmCheckFn)() = nullptr;

inline Preferences wifiPrefs;
inline WebServer server(80);
inline DNSServer dns;

inline bool apActive = false;
inline bool apManual = false;        // opened by the `portal` command, not because Wi-Fi was lost
inline bool serversStarted = false;
inline bool mqttChangedFlag = false;
inline uint32_t disconnectedSinceMs = 0;
inline uint32_t stopApAtMs = 0;
inline uint32_t lastTryMs = 0;       // last attempt to join the saved network
inline volatile uint8_t lastDiscReason = 0;
inline volatile uint16_t discCount = 0;

// Non-blocking verification state after the phone submits POST /save.
enum VerifyState { V_IDLE, V_PREPARE, V_TESTING, V_OK, V_FAIL };
inline VerifyState verifyState = V_IDLE;
inline Config candidate;
inline uint32_t verifyStartedMs = 0;
inline String verifyMessage = "";
inline String lastAttemptLog = "none";

inline bool isPlaceholderSsid(const String& s) {
  return s.length() == 0 || s == "your-hotspot-name";
}

inline String htmlEscape(const String& s) {
  String out;
  out.reserve(s.length());
  for (char c : s) {
    switch (c) {
      case '&': out += F("&amp;"); break;
      case '<': out += F("&lt;"); break;
      case '>': out += F("&gt;"); break;
      case '"': out += F("&quot;"); break;
      case '\'': out += F("&#39;"); break;
      default: out += c; break;
    }
  }
  return out;
}

inline void syncMqttHostBuf() {
  strlcpy(mqttHostBuf, active.mqttHost.c_str(), sizeof(mqttHostBuf));
}

inline void loadConfig(const char* defSsid, const char* defPass,
                       const char* defHost, uint16_t defPort,
                       const char* defUser, const char* defPassMqtt) {
  wifiPrefs.begin("vmwifi", false);
  String savedSsid = wifiPrefs.getString("ssid", "");
  if (savedSsid.length() > 0) {
    active.ssid = savedSsid;
    active.pass = wifiPrefs.getString("pass", "");
    active.mqttHost = wifiPrefs.getString("mqtt_host", defHost);
    active.mqttPort = (uint16_t)wifiPrefs.getUShort("mqtt_port", defPort);
    active.mqttUser = wifiPrefs.getString("mqtt_user", "");
    active.mqttPass = wifiPrefs.getString("mqtt_pass", "");
    Serial.printf("WIFI: loaded saved network '%s' (MQTT %s:%u)\n",
                  active.ssid.c_str(), active.mqttHost.c_str(), active.mqttPort);
  } else {
    active.ssid = defSsid ? defSsid : "";
    active.pass = defPass ? defPass : "";
    active.mqttHost = defHost ? defHost : "";
    active.mqttPort = defPort ? defPort : 1883;
    active.mqttUser = defUser ? defUser : "";
    active.mqttPass = defPassMqtt ? defPassMqtt : "";
    if (isPlaceholderSsid(active.ssid)) {
      active.ssid = "";
      active.pass = "";
      Serial.println("WIFI: no network saved yet. Setup portal will open shortly.");
    } else {
      Serial.printf("WIFI: using secrets.h network '%s' (MQTT %s:%u)\n",
                    active.ssid.c_str(), active.mqttHost.c_str(), active.mqttPort);
    }
  }
  syncMqttHostBuf();
}

inline void saveConfigToNvs(const Config& c) {
  wifiPrefs.putString("ssid", c.ssid);
  wifiPrefs.putString("pass", c.pass);
  wifiPrefs.putString("mqtt_host", c.mqttHost);
  wifiPrefs.putUShort("mqtt_port", c.mqttPort);
  wifiPrefs.putString("mqtt_user", c.mqttUser);
  wifiPrefs.putString("mqtt_pass", c.mqttPass);
}

inline void resetConfig() {
  wifiPrefs.clear();
  active.ssid = "";
  active.pass = "";
  verifyState = V_IDLE;
  verifyMessage = "";
  WiFi.disconnect(false, true);
  Serial.println("WIFI: saved network erased from flash. Opening setup portal.");
}

inline String reasonText(uint8_t code, wl_status_t st) {
  String msg;
  switch (code) {
    case 201: msg = "Network not found. Check the SSID name and that the hotspot is 2.4 GHz (and stays ON while connected)."; break;
    case 200: msg = "Hotspot disappeared (beacon timeout). Make sure your phone didn't turn off its hotspot."; break;
    case 202:
    case 203:
    case 204:
    case 2:
    case 15:  msg = "Wrong Wi-Fi password or authentication rejected."; break;
    case 205: msg = "Connection failed. Check password, 2.4 GHz band, and set hotspot security to WPA2 (not WPA3-only)."; break;
    case 210:
    case 211: msg = "Incompatible Wi-Fi security. Set the hotspot to WPA2-Personal (not WPA3-only)."; break;
    case 212: msg = "Hotspot signal too weak. Move the phone closer to the ESP32."; break;
    default:  msg = "Could not connect. Check the password, 2.4 GHz band, and WPA2 security."; break;
  }
  msg += " [code " + String(code) + ", status " + String((int)st) + "]";
  return msg;
}

inline const char PORTAL_HTML[] PROGMEM = R"HTML(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>VayuMitra Wi-Fi Setup</title>
<style>
  :root{--bg:#f4f7f6;--card:#fff;--ink:#132a28;--muted:#526966;--acc:#1f6f6a;--bad:#b42318;--ok:#067647;--line:#d5e0de}
  *{box-sizing:border-box}
  body{margin:0;padding:16px;font:15px/1.45 system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--ink)}
  .wrap{max-width:420px;margin:0 auto}
  .card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;box-shadow:0 2px 10px rgba(0,0,0,.04)}
  h1{font-size:20px;margin:0 0 4px}
  .sub{color:var(--muted);font-size:13px;margin:0 0 14px}
  label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}
  input,select{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff;color:var(--ink)}
  .row{display:flex;gap:8px;align-items:center}
  .row>input{flex:1}
  button{border:0;border-radius:8px;padding:11px 14px;font:inherit;font-weight:600;cursor:pointer}
  .btn{background:var(--acc);color:#fff;width:100%;margin-top:16px}
  .btn:disabled{opacity:.6}
  .btn2{background:#e7efed;color:var(--ink);padding:8px 12px;font-size:13px;margin-top:6px}
  .toggle{background:#e7efed;color:var(--ink);padding:10px 12px;font-size:13px}
  details{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}
  summary{cursor:pointer;font-size:13px;color:var(--muted);font-weight:600}
  .msg{margin-top:14px;padding:10px 12px;border-radius:8px;font-size:14px;display:none}
  .msg.show{display:block}
  .msg.wait{background:#eef6ff;color:#1d4ed8;border:1px solid #bfdbfe}
  .msg.ok{background:#ecfdf3;color:var(--ok);border:1px solid #a6f4c5}
  .msg.err{background:#fef3f2;color:var(--bad);border:1px solid #fecdca}
  .pill{display:inline-block;padding:2px 8px;border-radius:99px;font-size:12px;background:#e7efed;color:var(--ink);margin-right:6px}
  .hint{font-size:12px;color:var(--muted);margin:4px 0 0}
</style>
</head>
<body>
<div class="wrap"><div class="card">
  <h1>VayuMitra Setup</h1>
  <p class="sub">
    <span class="pill">Room: __ROOM__</span>
    <span class="pill" id="wst">__WST__</span>
  </p>
  <form id="f" autocomplete="off">
    <label for="net">Nearby 2.4 GHz Wi-Fi</label>
    <select id="net"><option value="">Tap "Scan networks" below…</option></select>
    <button type="button" class="btn2" id="scanBtn">Scan networks</button>

    <label for="ssid">Wi-Fi name (SSID)</label>
    <input id="ssid" name="ssid" maxlength="32" required value="__SSID__" placeholder="Your phone hotspot name">

    <label for="pass">Wi-Fi password</label>
    <div class="row">
      <input id="pass" name="pass" type="password" maxlength="63" placeholder="Leave blank for open Wi-Fi">
      <button type="button" class="toggle" id="eye">Show</button>
    </div>
    <p class="hint">Verified before saving. ESP32 supports 2.4 GHz Wi-Fi only.</p>

    <label for="host">MQTT broker IP (laptop or Raspberry Pi)</label>
    <input id="host" name="host" maxlength="64" required value="__HOST__" placeholder="e.g. 192.168.43.1">

    <label for="port">MQTT port</label>
    <input id="port" name="port" type="number" min="1" max="65535" value="__PORT__">

    <details>
      <summary>Optional MQTT login</summary>
      <label for="muser">MQTT username</label>
      <input id="muser" name="muser" maxlength="64" value="__MUSER__">
      <label for="mpass">MQTT password</label>
      <input id="mpass" name="mpass" type="password" maxlength="64" placeholder="Unchanged if left blank">
    </details>

    <button type="submit" class="btn" id="go">Connect &amp; Verify</button>
  </form>
  <div id="msg" class="msg"></div>
</div></div>
<script>
const $=id=>document.getElementById(id);
const msg=(cls,t)=>{const m=$('msg');m.className='msg show '+cls;m.textContent=t;};
$('eye').onclick=()=>{const p=$('pass');const s=p.type==='password';p.type=s?'text':'password';$('eye').textContent=s?'Hide':'Show';};
$('net').onchange=()=>{if($('net').value)$('ssid').value=$('net').value;};
let scanTimer=null;
async function pollScan(){
  const r=await fetch('/scan');const d=await r.json();
  if(d.scanning){scanTimer=setTimeout(pollScan,800);return;}
  const sel=$('net');sel.innerHTML='<option value="">Choose a network…</option>';
  (d.networks||[]).forEach(n=>{
    const o=document.createElement('option');o.value=n.ssid;
    o.textContent=n.ssid+' ('+n.rssi+' dBm'+(n.open?', open':'')+')';
    sel.appendChild(o);
  });
  $('scanBtn').disabled=false;$('scanBtn').textContent='Scan networks';
  if(!(d.networks||[]).length)msg('err','No 2.4 GHz networks found. Try again or type the SSID.');
}
$('scanBtn').onclick=async()=>{
  clearTimeout(scanTimer);$('scanBtn').disabled=true;$('scanBtn').textContent='Scanning…';
  try{await fetch('/scan?start=1');pollScan();}catch(e){$('scanBtn').disabled=false;$('scanBtn').textContent='Scan networks';msg('err','Scan failed.');}
};
let stateTimer=null;
async function pollState(){
  try{
    const r=await fetch('/state');const d=await r.json();
    $('wst').textContent=d.connected?'Wi-Fi: '+d.ip:'Wi-Fi: offline';
    if(d.verify==='testing'){msg('wait','Testing connection to '+d.target+'…');stateTimer=setTimeout(pollState,1000);}
    else if(d.verify==='ok'){msg('ok',d.message);$('go').disabled=false;}
    else if(d.verify==='fail'){msg('err',d.message);$('go').disabled=false;}
    else{$('go').disabled=false;}
  }catch(e){
    msg('wait','Switching radio channel — reconnecting to setup page…');
    stateTimer=setTimeout(pollState,1500);
  }
}
$('f').onsubmit=async e=>{
  e.preventDefault();clearTimeout(stateTimer);$('go').disabled=true;
  msg('wait','Verifying Wi-Fi password…');
  try{
    const body=new URLSearchParams(new FormData($('f')));
    const r=await fetch('/save',{method:'POST',body});
    const d=await r.json();
    if(!r.ok){msg('err',d.message||'Invalid input.');$('go').disabled=false;return;}
    stateTimer=setTimeout(pollState,1000);
  }catch(err){msg('err','Could not reach ESP32.');$('go').disabled=false;}
};
</script>
</body>
</html>)HTML";

inline String buildPage() {
  String page = FPSTR(PORTAL_HTML);
  String wst = (WiFi.status() == WL_CONNECTED)
                   ? ("Wi-Fi: " + WiFi.localIP().toString())
                   : "Wi-Fi: offline";
  page.replace("__ROOM__", htmlEscape(ROOM_ID));
  page.replace("__WST__", htmlEscape(wst));
  page.replace("__SSID__", htmlEscape(active.ssid));
  page.replace("__HOST__", htmlEscape(active.mqttHost));
  page.replace("__PORT__", String(active.mqttPort));
  page.replace("__MUSER__", htmlEscape(active.mqttUser));
  return page;
}

inline void sendJsonDoc(int code, JsonDocument& doc) {
  String out;
  serializeJson(doc, out);
  server.send(code, "application/json", out);
}

inline void handleRoot() {
  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "text/html", buildPage());
}

inline void handleRedirectToPortal() {
  server.sendHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/", true);
  server.send(302, "text/plain", "");
}

inline void handleScan() {
  if (server.hasArg("start")) {
    WiFi.scanDelete();
    WiFi.scanNetworks(true, false);        // async scan so loop() stays responsive
  }
  int n = WiFi.scanComplete();
  JsonDocument doc;
  if (n == WIFI_SCAN_RUNNING) {
    doc["scanning"] = true;
    sendJsonDoc(200, doc);
    return;
  }
  doc["scanning"] = false;
  JsonArray arr = doc["networks"].to<JsonArray>();
  if (n > 0) {
    // Deduplicate identical SSIDs keeping the strongest signal.
    String seen[20];
    int kept = 0;
    for (int i = 0; i < n && kept < 20; i++) {
      String s = WiFi.SSID(i);
      if (s.length() == 0) continue;
      bool dup = false;
      for (int j = 0; j < kept; j++) if (seen[j] == s) { dup = true; break; }
      if (dup) continue;
      seen[kept++] = s;
      JsonObject o = arr.add<JsonObject>();
      o["ssid"] = s;
      o["rssi"] = WiFi.RSSI(i);
      o["open"] = (WiFi.encryptionType(i) == WIFI_AUTH_OPEN);
    }
    WiFi.scanDelete();
  }
  sendJsonDoc(200, doc);
}

inline void handleState() {
  JsonDocument doc;
  doc["connected"] = (WiFi.status() == WL_CONNECTED);
  doc["ip"] = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : "";
  doc["target"] = candidate.ssid;
  doc["alarm"] = alarmCheckFn ? alarmCheckFn() : false;
  if (verifyState == V_PREPARE || verifyState == V_TESTING) doc["verify"] = "testing";
  else if (verifyState == V_OK) doc["verify"] = "ok";
  else if (verifyState == V_FAIL) doc["verify"] = "fail";
  else doc["verify"] = "idle";
  doc["message"] = verifyMessage;
  doc["reason"] = (uint8_t)lastDiscReason;
  doc["wifi_status"] = (int)WiFi.status();
  sendJsonDoc(200, doc);
}

inline void handleSave() {
  String ssid = server.arg("ssid"); ssid.trim();
  String pass = server.arg("pass");
  String host = server.arg("host"); host.trim();
  long port = server.arg("port").toInt();
  String muser = server.arg("muser"); muser.trim();
  String mpass = server.arg("mpass");

  JsonDocument doc;
  if (ssid.length() < 1 || ssid.length() > 32) {
    doc["message"] = "SSID must be 1 to 32 characters.";
    sendJsonDoc(400, doc);
    return;
  }
  if (pass.length() > 0 && pass.length() < 8) {
    doc["message"] = "WPA2 Wi-Fi password must be at least 8 characters (or blank for open Wi-Fi).";
    sendJsonDoc(400, doc);
    return;
  }
  if (pass.length() > 63) {
    doc["message"] = "Wi-Fi password must be 63 characters or fewer.";
    sendJsonDoc(400, doc);
    return;
  }
  if (host.length() < 1 || host.length() > 64) {
    doc["message"] = "Enter the MQTT broker IP or hostname (max 64 chars).";
    sendJsonDoc(400, doc);
    return;
  }
  if (port < 1 || port > 65535) port = 1883;

  candidate.ssid = ssid;
  candidate.pass = pass;
  candidate.mqttHost = host;
  candidate.mqttPort = (uint16_t)port;
  candidate.mqttUser = muser;
  candidate.mqttPass = mpass.length() > 0 ? mpass : (muser == active.mqttUser ? active.mqttPass : "");

  verifyState = V_PREPARE;
  verifyMessage = "Preparing Wi-Fi test…";
  verifyStartedMs = millis();
  stopApAtMs = 0;

  Serial.printf("PORTAL: preparing to verify Wi-Fi '%s' (MQTT %s:%u)…\n",
                candidate.ssid.c_str(), candidate.mqttHost.c_str(), candidate.mqttPort);
  WiFi.disconnect(false, false);           // finish tearing down old STA before calling WiFi.begin()

  doc["verify"] = "testing";
  sendJsonDoc(202, doc);
}

inline void registerRoutes() {
  if (serversStarted) return;
  server.on("/", HTTP_GET, handleRoot);
  server.on("/scan", HTTP_GET, handleScan);
  server.on("/state", HTTP_GET, handleState);
  server.on("/save", HTTP_POST, handleSave);
  // Common captive-portal probes on Android, iOS, Windows.
  server.on("/generate_204", HTTP_GET, handleRedirectToPortal);
  server.on("/gen_204", HTTP_GET, handleRedirectToPortal);
  server.on("/hotspot-detect.html", HTTP_GET, handleRedirectToPortal);
  server.on("/connecttest.txt", HTTP_GET, handleRedirectToPortal);
  server.on("/fwlink", HTTP_GET, handleRedirectToPortal);
  server.onNotFound(handleRedirectToPortal);
  serversStarted = true;
}

inline void startPortal(const char* why, bool manual = false) {
  if (apActive) return;
  apManual = manual;
  registerRoutes();
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(SETUP_AP_SSID, SETUP_AP_PASS, 1, 0, 2);
  dns.setErrorReplyCode(DNSReplyCode::NoError);
  dns.start(53, "*", WiFi.softAPIP());
  server.begin();
  apActive = true;
  stopApAtMs = 0;
  Serial.printf("PORTAL: setup Wi-Fi ON (%s). Join '%s' (password '%s') and open http://%s/\n",
                why, SETUP_AP_SSID, SETUP_AP_PASS, WiFi.softAPIP().toString().c_str());
}

inline void stopPortal() {
  if (!apActive) return;
  dns.stop();
  server.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  apActive = false;
  stopApAtMs = 0;
  Serial.println("PORTAL: setup Wi-Fi OFF.");
}

inline void joinSavedNetwork() {
  lastTryMs = millis();
  WiFi.begin(active.ssid.c_str(), active.pass.length() ? active.pass.c_str() : nullptr);
}

// Not connected: look for the saved network every WIFI_RETRY_MS. The core's own auto-reconnect is off,
// because while the hotspot is away it rescans non-stop: that keeps the radio at full power (heat) and
// drags the setup network from channel to channel, so phones fall off it.
inline void retrySavedNetwork(uint32_t now) {
  if (active.ssid.length() == 0 || now - lastTryMs < WIFI_RETRY_MS) return;
  if (apActive && WiFi.softAPgetStationNum() > 0) return;    // somebody is using the setup page
  joinSavedNetwork();
}

inline void begin(const char* defSsid, const char* defPass,
                  const char* defHost, uint16_t defPort,
                  const char* defUser, const char* defPassMqtt,
                  bool (*alarmFn)()) {
  alarmCheckFn = alarmFn;
  loadConfig(defSsid, defPass, defHost, defPort, defUser, defPassMqtt);

  WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
    lastDiscReason = info.wifi_sta_disconnected.reason;
    discCount = discCount + 1;
  }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);

  WiFi.setSleep(WIFI_PS_MIN_MODEM);        // radio naps between hotspot beacons: much less heat
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);            // see retrySavedNetwork()
  disconnectedSinceMs = millis();

  if (active.ssid.length() > 0) {
    joinSavedNetwork();
  } else {
    startPortal("no Wi-Fi configured");
  }
}

inline bool consumeMqttChanged() {
  if (!mqttChangedFlag) return false;
  mqttChangedFlag = false;
  return true;
}

inline void tick() {
  uint32_t now = millis();
  bool connected = (WiFi.status() == WL_CONNECTED);

  if (apActive) {
    dns.processNextRequest();
    server.handleClient();
  }

  // Step 1 of verification: give disconnect() 250 ms to finish, then clear reason code & start begin().
  if (verifyState == V_PREPARE) {
    if (now - verifyStartedMs >= 250) {
      lastDiscReason = 0;
      discCount = 0;
      verifyStartedMs = now;
      verifyState = V_TESTING;
      verifyMessage = "Testing connection to " + candidate.ssid + "…";
      WiFi.setAutoReconnect(true);
      WiFi.begin(candidate.ssid.c_str(), candidate.pass.length() ? candidate.pass.c_str() : nullptr);
      Serial.printf("PORTAL: verifying '%s' (pass len %u)…\n",
                    candidate.ssid.c_str(), (unsigned)candidate.pass.length());
    }
    return;
  }

  // Step 2: handle non-blocking credential verification submitted from the phone.
  if (verifyState == V_TESTING) {
    wl_status_t st = WiFi.status();
    // Wait past the initial settle window, and confirm SSID matches candidate.
    if (connected && (now - verifyStartedMs) >= 1000 && WiFi.SSID() == candidate.ssid) {
      active = candidate;
      syncMqttHostBuf();
      saveConfigToNvs(active);
      mqttChangedFlag = true;
      verifyState = V_OK;
      WiFi.setAutoReconnect(false);
      verifyMessage = "Verified and saved! Connected to " + active.ssid +
                      " at " + WiFi.localIP().toString() +
                      ". Turning off setup Wi-Fi in a few seconds.";
      lastAttemptLog = "OK '" + active.ssid + "' ip=" + WiFi.localIP().toString();
      stopApAtMs = now + SETUP_AP_STOP_DELAY_MS;
      disconnectedSinceMs = 0;
      Serial.printf("PORTAL: verified & saved '%s' (%s), MQTT %s:%u\n",
                    active.ssid.c_str(), WiFi.localIP().toString().c_str(),
                    active.mqttHost.c_str(), active.mqttPort);
    } else if (now - verifyStartedMs >= WIFI_VERIFY_TIMEOUT_MS) {
      uint8_t code = lastDiscReason;
      uint16_t cnt = discCount;
      verifyState = V_FAIL;
      verifyMessage = reasonText(code, st);
      lastAttemptLog = "FAIL '" + candidate.ssid + "' code=" + String(code) +
                       " status=" + String((int)st) + " drops=" + String(cnt);
      WiFi.setAutoReconnect(false);
      WiFi.disconnect(false, false);       // keep AP alive; do not overwrite saved NVS config
      lastTryMs = now;                     // then go back to the old network (retrySavedNetwork)
      Serial.printf("PORTAL: %s. Old settings kept.\n", lastAttemptLog.c_str());
    }
    return;
  }

  // Track connection health to auto-open or auto-close the setup AP.
  if (connected) {
    disconnectedSinceMs = 0;
    // Online: the setup network is not needed. Left on, it stops the radio from napping (heat)
    // and leaves a door open for anyone who knows the setup password.
    if (apActive && !stopApAtMs) stopApAtMs = now + (apManual ? SETUP_AP_MANUAL_MS : SETUP_AP_STOP_DELAY_MS);
    if (apActive && (int32_t)(now - stopApAtMs) >= 0) stopPortal();
  } else {
    stopApAtMs = 0;
    retrySavedNetwork(now);
    if (disconnectedSinceMs == 0) disconnectedSinceMs = now;
    if (!apActive && (now - disconnectedSinceMs) >= SETUP_AP_AFTER_MS) {
      startPortal("Wi-Fi offline");
    }
  }
}

inline void setMqtt(const String& host, uint16_t port = 1883) {
  String h = host; h.trim();
  if (h.length() < 1 || h.length() > 64) {
    Serial.println("MQTT: host must be 1 to 64 characters.");
    return;
  }
  if (port < 1) port = 1883;
  active.mqttHost = h;
  active.mqttPort = port;
  syncMqttHostBuf();
  wifiPrefs.putString("mqtt_host", active.mqttHost);
  wifiPrefs.putUShort("mqtt_port", active.mqttPort);
  mqttChangedFlag = true;
  Serial.printf("MQTT: saved broker %s:%u\n", active.mqttHost.c_str(), active.mqttPort);
}

inline void printStatus() {
  Serial.printf("PORTAL: %s", apActive ? "ON" : "off");
  if (apActive) {
    Serial.printf("  SSID '%s'  pass '%s'  http://%s/",
                  SETUP_AP_SSID, SETUP_AP_PASS, WiFi.softAPIP().toString().c_str());
  }
  Serial.printf("  saved '%s'  MQTT %s:%u  last_try: %s\n",
                active.ssid.length() ? active.ssid.c_str() : "(none)",
                active.mqttHost.c_str(), active.mqttPort, lastAttemptLog.c_str());
}

}  // namespace WifiPortal
