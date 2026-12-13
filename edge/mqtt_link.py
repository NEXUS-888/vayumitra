"""Small wrapper around paho-mqtt for the edge.

- publish() never blocks and never raises: if the broker is down it just returns False.
  The safety rule relies on this (fire-and-forget).
- Reconnects on its own in a background thread and keeps an `online` flag.
- Incoming commands (fan, camera) land in `inbox`; the main loop picks them up.
- Production: MQTT_USERNAME / MQTT_PASSWORD log in to a locked-down broker, and MQTT_TLS=1
  encrypts the link (optionally MQTT_CA_FILE). See docs/DEPLOYMENT.md.
"""
import json
import os
import queue

import paho.mqtt.client as mqtt

from edge import config


class MqttLink:
    def __init__(self, host="localhost", port=1883, subscribe=(), client_id="vayumitra-edge"):
        self.host, self.port = host, port
        self.topics = list(subscribe)
        self.online = False
        self.inbox = queue.Queue()
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id)
        self.client.on_connect = self._on_connect
        self.client.on_disconnect = self._on_disconnect
        self.client.on_message = self._on_message
        self.client.reconnect_delay_set(min_delay=1, max_delay=10)
        user = os.environ.get("MQTT_USERNAME")
        if user:
            self.client.username_pw_set(user, os.environ.get("MQTT_PASSWORD", ""))
        if os.environ.get("MQTT_TLS") == "1":
            self.client.tls_set(ca_certs=os.environ.get("MQTT_CA_FILE") or None)

    def start(self):
        self.client.connect_async(self.host, self.port, keepalive=15)
        self.client.loop_start()

    def stop(self):
        self.client.loop_stop()
        try:
            self.client.disconnect()
        except Exception:
            pass

    def publish(self, topic, payload):
        """Send a dict as JSON. Returns True if handed to the network, False otherwise."""
        if not self.online:
            return False
        try:
            info = self.client.publish(topic, json.dumps(payload), qos=0,
                                       retain=topic in config.RETAINED_TOPICS)
            return info.rc == mqtt.MQTT_ERR_SUCCESS
        except Exception:
            return False

    def _on_connect(self, client, userdata, flags, reason_code, properties):
        if reason_code == 0:
            self.online = True
            for topic in self.topics:
                client.subscribe(topic, qos=0)

    def _on_disconnect(self, client, userdata, flags, reason_code, properties):
        self.online = False

    def _on_message(self, client, userdata, msg):
        try:
            data = json.loads(msg.payload)
        except (ValueError, UnicodeDecodeError):
            return                                # ignore anything that isn't JSON
        if isinstance(data, dict):                # only JSON objects; a bad message must never
            self.inbox.put((msg.topic, data))     # crash the main loop (the safety rule runs there)


class NullLink:
    """Used with --no-mqtt: behaves like a broker that is down."""
    online = False

    def __init__(self):
        self.inbox = queue.Queue()

    def start(self):
        pass

    def stop(self):
        pass

    def publish(self, topic, payload):
        return False
