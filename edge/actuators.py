"""Simulated buzzer, LED and fan relay.

On the Raspberry Pi these become GPIO pins (see docs/HARDWARE.md). Every change is recorded
in `history` so tests and the KPI report can check exactly what happened and in which order.

`set_fan` is the single door to the fan relay. While the fan is locked (gas alarm), every
fan command is refused, whoever sends it. This is defence in depth: Node-RED also blocks it.
"""
import time


class Actuators:
    def __init__(self):
        self.buzzer = False
        self.led = False
        self.fan_on = False
        self.fan_locked = False
        self.fan_switch_count = 0      # how many times the relay physically switched
        self.history = []              # [{name, value, source, wall_ns}]

    def _log(self, name, value, source):
        self.history.append({"name": name, "value": value, "source": source,
                             "wall_ns": time.perf_counter_ns()})

    def set_buzzer(self, on, source="safety"):
        self.buzzer = on
        self._log("buzzer", on, source)

    def set_led(self, on, source="safety"):
        self.led = on
        self._log("led", on, source)

    def lock_fan(self):
        """Freeze the relay exactly as it is. Switching electrics in a gas leak can make a spark."""
        self.fan_locked = True
        self._log("fan_locked", True, "safety")

    def unlock_fan(self):
        self.fan_locked = False
        self._log("fan_locked", False, "safety")

    def set_fan(self, on, source):
        """Switch the fan. Returns True if done, False if refused because the fan is locked."""
        if self.fan_locked:
            self._log("fan_refused", on, source)
            return False
        if on != self.fan_on:
            self.fan_on = on
            self.fan_switch_count += 1
            self._log("fan", on, source)
        return True

    def snapshot(self):
        return {"buzzer": self.buzzer, "led": self.led,
                "fan_on": self.fan_on, "fan_locked": self.fan_locked}
