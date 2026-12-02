"""Serialize workspace writes while keeping interactive browser controls prompt."""
from contextlib import contextmanager
import threading


class SiteWriteGate:
    def __init__(self):
        self.condition = threading.Condition()
        self.busy = False
        self.controls = 0
        self.background = 0
        self.control_burst = 0

    @contextmanager
    def hold(self, *, control=False):
        with self.condition:
            if control:self.controls += 1
            else:self.background += 1
            try:
                while self.busy or (not control and self.controls and self.control_burst<3) or (control and self.background and self.control_burst>=3):self.condition.wait()
                self.busy = True
                self.control_burst = self.control_burst+1 if control else 0
            finally:
                if control:self.controls -= 1
                else:self.background -= 1
        try:yield
        finally:
            with self.condition:
                self.busy = False
                self.condition.notify_all()
