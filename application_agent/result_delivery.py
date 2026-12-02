"""Encrypted outcome metadata outbox. Never opens, queues or submits an employer form."""
import hashlib
import json
import os
from pathlib import Path
import threading
import uuid
from urllib.error import HTTPError
from .secure_storage import protect

_lock = threading.RLock()
MAX_REPORT_BYTES = 180_000
MAX_PENDING_REPORTS = 100


def outbox(site, token):
    # Rotated credentials never read or send another connection's pending reports.
    key = hashlib.sha256((site + '\n' + token).encode()).hexdigest()
    return Path(os.environ['LOCALAPPDATA']) / 'CyberApply' / 'application-agent' / 'reports' / key


def enqueue(site, token, body):
    record = {**body, 'deliveryId': str(uuid.uuid4())}
    raw = json.dumps({'version': 1, 'body': record}, ensure_ascii=False).encode()
    if len(raw) > MAX_REPORT_BYTES:
        raise ValueError('The preparation report exceeds encrypted recovery storage.')
    with _lock:
        folder = outbox(site, token)
        folder.mkdir(parents=True, exist_ok=True)
        if len(list(folder.glob('*.report'))) + len(list(folder.glob('*.blocked'))) >= MAX_PENDING_REPORTS:
            raise ValueError('Pending preparation report storage is full; no form was replayed.')
        path = folder / (record['deliveryId'] + '.report')
        pending = path.with_suffix('.tmp')
        # No plaintext applicant answers, tokens or CV files are written here.
        with pending.open('wb') as file:
            file.write(protect(raw))
            file.flush()
            os.fsync(file.fileno())
        pending.replace(path)
        return path


def deliver(path, call):
    with _lock:
        if not path.exists():
            return True
        if path.stat().st_size > MAX_REPORT_BYTES + 4096:
            raise ValueError('Invalid encrypted preparation report size.')
        saved = json.loads(protect(path.read_bytes(), decrypt=True))
        body = saved['body']
        if saved.get('version') != 1 or path.stem != body.get('deliveryId'):
            raise ValueError('Invalid saved preparation report.')
        try:
            reply = call('/api/application-agent/result', body)
        except HTTPError as error:
            if error.code in (400, 404, 409, 410, 413):
                # A deleted/replaced/invalid claim stays blocked; never recreate it.
                path.rename(path.with_suffix('.blocked'))
            raise
        if not isinstance(reply, dict) or reply.get('recorded') is not True:
            raise ValueError('Preparation report acknowledgment was not confirmed.')
        path.unlink()
        return True


def flush_pending(site, token, call, limit=2):
    folder = outbox(site, token)
    if not folder.exists():
        return 0
    count = 0
    for path in sorted(folder.glob('*.report'))[:limit]:
        try:
            if deliver(path, call):
                count += 1
        except Exception:
            pass  # Keep failed metadata private; never repeat employer interactions.
    return count


def publish_result(site, token, task, result, call):
    body = {'requestId': task['requestId'], 'claimId': task['claimId'], **result}
    if task.get('resultDeliveryVersion') != 1:
        return call('/api/application-agent/result', body)
    path = enqueue(site, token, body)
    return deliver(path, call)
