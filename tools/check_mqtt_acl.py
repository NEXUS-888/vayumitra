"""Proves the production MQTT access rules (mosquitto/production/acl) do what they say.

    python tools/check_mqtt_acl.py            (needs Docker; takes about 20 s)

Starts a throw-away Mosquitto (same image as the stack) with the production password + ACL rules
(TLS left out, so no certificates are needed for the check), then tries allowed and forbidden
actions and checks what a Node-RED subscriber actually receives.
"""
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IMAGE = "eclipse-mosquitto:2.0.23"
NAME = "vayumitra-acl-check"
USERS = {"room1": "pw-room1", "room2": "pw-room2", "nodered": "pw-nodered", "telegraf": "pw-telegraf", "viewer": "pw-viewer"}

# (who, password, topic, should Node-RED receive it?, what it shows)
CASES = [
    ("room2", "pw-room2", "vayumitra/room2/telemetry", True, "a device writes its own room's readings"),
    ("room2", "pw-room2", "vayumitra/room1/telemetry", False, "a device fakes another room's readings"),
    ("room2", "pw-room2", "vayumitra/room1/safety", False, "a device fakes another room's gas alarm"),
    ("room2", "pw-room2", "vayumitra/room2/cmd/fan", False, "a device sends itself a fan command"),
    ("room2", "pw-room2", "vayumitra/room2/esp32", True, "a room's ESP32 board sends its own readings"),
    ("room2", "pw-room2", "vayumitra/room1/esp32", False, "a board fakes another room's board"),
    ("viewer", "pw-viewer", "vayumitra/room1/ask", True, "a person asks a question or types a note"),
    ("viewer", "pw-viewer", "vayumitra/building/aiswitch/set", False, "a visitor flips the live AI switch"),
    ("viewer", "pw-viewer", "vayumitra/room1/cmd/fan", False, "a person switches a fan directly"),
    ("viewer", "pw-viewer", "vayumitra/room1/telemetry", False, "a person fakes readings"),
    ("telegraf", "pw-telegraf", "vayumitra/room1/cmd/fan", False, "the database writer sends a command"),
    ("room2", "wrong-password", "vayumitra/room2/telemetry", False, "a wrong password"),
    (None, None, "vayumitra/room2/telemetry", False, "no login at all"),
]


def sh(*args, check=True):
    return subprocess.run(args, capture_output=True, text=True, check=check)


def main():
    tmp = Path(tempfile.mkdtemp(prefix="vm-acl-"))
    conf = (ROOT / "mosquitto" / "production" / "mosquitto.conf").read_text(encoding="utf-8")
    conf = "\n".join(l for l in conf.splitlines() if not l.startswith(("listener", "protocol", "certfile", "keyfile")))
    (tmp / "mosquitto.conf").write_text(conf + "\nlistener 1883\n", encoding="utf-8", newline="\n")
    (tmp / "acl").write_text((ROOT / "mosquitto" / "production" / "acl").read_text(encoding="utf-8"), encoding="utf-8", newline="\n")
    (tmp / "passwd").write_text("", encoding="utf-8")
    sh("docker", "rm", "-f", NAME, check=False)
    sh("docker", "run", "-d", "--name", NAME, "-v", f"{tmp}:/mosquitto/config", IMAGE)
    try:
        for user, pw in USERS.items():
            sh("docker", "exec", NAME, "mosquitto_passwd", "-b", "/mosquitto/config/passwd", user, pw)
        sh("docker", "exec", NAME, "chmod", "0700", "/mosquitto/config/passwd", check=False)
        sh("docker", "restart", NAME)
        time.sleep(2)
        # Node-RED listens to everything
        sub = subprocess.Popen(["docker", "exec", NAME, "mosquitto_sub", "-u", "nodered", "-P", "pw-nodered",
                                "-t", "vayumitra/#", "-v", "-W", "12"], stdout=subprocess.PIPE, text=True)
        time.sleep(1.5)
        for i, (user, pw, topic, _, _) in enumerate(CASES):
            login = ["-u", user, "-P", pw] if user else []
            sh("docker", "exec", NAME, "mosquitto_pub", *login, "-t", topic, "-m", f'{{"case":{i}}}', check=False)
        out, _ = sub.communicate(timeout=20)
        got = {int(line.split('"case":')[1].rstrip("}")) for line in out.splitlines() if '"case":' in line}
        ok = True
        print(f"{'result':8} {'who':9} {'topic':28} what")
        for i, (user, _, topic, allowed, what) in enumerate(CASES):
            passed = (i in got) == allowed
            ok &= passed
            verdict = ("allowed" if i in got else "blocked")
            print(f"{('PASS' if passed else 'FAIL') + ' ' + verdict:16} {str(user):9} {topic:28} {what}")
        print("\nAll access rules behave as documented." if ok else "\nSOME RULES DID NOT BEHAVE AS DOCUMENTED.")
        rows = [{"who": u, "topic": t, "should_be_allowed": a, "allowed": i in got, "pass": (i in got) == a, "what": w}
                for i, (u, _, t, a, w) in enumerate(CASES)]
        (ROOT / "results" / "mqtt_acl.json").write_text(json.dumps({
            "generated_at": time.strftime("%Y-%m-%d %H:%M"), "cases": len(rows),
            "passed": sum(r["pass"] for r in rows), "rows": rows}, indent=2) + "\n", encoding="utf-8", newline="\n")
        sys.exit(0 if ok else 1)
    finally:
        sh("docker", "rm", "-f", NAME, check=False)


if __name__ == "__main__":
    main()
