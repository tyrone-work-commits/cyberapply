"""Cooperative pause on the browser owner thread; never restarts a form."""
import time
from urllib.error import HTTPError


class ConnectionPauseEnded(RuntimeError):
    pass


class ConnectionPause:
    def __init__(self, call, task, interval=2, sleep=time.sleep, clock=time.monotonic):
        self.call, self.task, self.interval = call, task, interval
        self.sleep, self.clock, self.next_poll = sleep, clock, 0
        self.paused_seconds = 0

    def check(self):
        if self.task.get('renewalPauseVersion') != 1 or self.clock() < self.next_poll:
            return
        ids = {k: self.task[k] for k in ('requestId', 'claimId')}
        event, operation, waiting_at = 'poll', None, None
        while True:
            try:
                reply = self.call('/api/application-agent/renewal', {
                    **ids, 'stopControlVersion': 1, 'event': event, **({'operationId': operation} if operation else {})})
                command = reply.get('command')
                if command == 'stop':
                    try:self.call('/api/application-agent/renewal', {**ids, 'stopControlVersion': 1, 'event': 'stopped'})
                    finally:raise ConnectionPauseEnded('You stopped this application’s agent. No employer action will be replayed.')
                if command == 'resume':
                    operation = reply.get('operationId')
                    if operation and event != 'resumed':
                        event = 'resumed'
                        continue
                    if waiting_at is not None:self.paused_seconds += self.clock() - waiting_at
                    self.next_poll = self.clock() + self.interval
                    return
                if command == 'pause':
                    if waiting_at is None:waiting_at=self.clock()
                    operation = reply.get('operationId')
                    if operation and event != 'paused':
                        event = 'paused'
                        continue
                # Expired connection / offline: keep this exact page and wait.
            except ConnectionPauseEnded:
                raise
            except HTTPError as error:
                if error.code in (401, 409):
                    raise ConnectionPauseEnded('The original claim or connection ended while paused. No form was restarted.') from None
            except Exception:
                pass  # An unacknowledged pause never authorizes browser work.
            if waiting_at is None:waiting_at=self.clock()
            self.sleep(self.interval)
