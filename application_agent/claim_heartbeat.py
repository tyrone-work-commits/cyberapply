"""Keep an executing claim alive without accessing the employer or reviving a run."""
import threading


class ClaimHeartbeat:
    def __init__(self, call, task, interval=60):
        self.call, self.task, self.interval = call, task, interval
        self.stopped = threading.Event()
        self.thread = None

    def tick(self):
        reply = self.call('/api/application-agent/claim-heartbeat', {
            'requestId': self.task['requestId'], 'claimId': self.task['claimId']})
        if reply.get('received') is True and isinstance(reply.get('expiresAt'), str):
            self.task['expiresAt'] = reply['expiresAt']

    def __enter__(self):
        if self.task.get('claimHeartbeatVersion') != 1:
            return self
        def loop():
            while not self.stopped.is_set():
                try:
                    self.tick()
                except Exception:
                    pass  # Failed metadata cannot restart or submit an employer form.
                self.stopped.wait(self.interval)
        self.thread = threading.Thread(target=loop, name='CyberApply claim heartbeat', daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stopped.set()
        if self.thread:
            self.thread.join(timeout=10)
