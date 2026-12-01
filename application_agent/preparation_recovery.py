"""Inspect an explicitly requested original preparation; never open a replacement page."""
import threading
import hashlib
from uuid import uuid4
from . import result_delivery

WORKER_ID = str(uuid4())
_lock = threading.RLock()
_active = {}
_handled = set()


def scope_key(site, token):
    return hashlib.sha256((site + '\n' + token).encode()).hexdigest()


def register(window, task):
    if not getattr(window, 'recovery_scope', None):
        return
    with _lock:
        _active[(window.recovery_scope, task['requestId'], task['claimId'])] = (window, task)


def unregister(window):
    with _lock:
        for key, (current, _) in list(_active.items()):
            if current is window:
                del _active[key]


def inspect_original(check, site, token, call):
    ids = {key: check[key] for key in ('requestId', 'claimId', 'checkId')}
    with _lock:
        active = _active.get((scope_key(site, token), check['requestId'], check['claimId']))
        if active:
            window, task = active
            cv = task.get('cv') or {}
            if window.page is not None and cv.get('id') == check.get('cvId') and cv.get('sha256') == check.get('cvSha256'):
                # Set this before restoring reporting authorization. The existing
                # owner thread reads the same task; final Submit becomes manual.
                task['manualFinalSubmitOnly'] = True
                return {**ids, 'workerId': WORKER_ID, 'outcome': 'active', 'sessionId': window.session_id,
                        'cvId': cv['id'], 'cvSha256': cv['sha256']}
    folder = result_delivery.outbox(site, token)
    if folder.exists():
        for path in sorted(folder.glob('*.report'))[:result_delivery.MAX_PENDING_REPORTS]:
            try:
                if path.stat().st_size > result_delivery.MAX_REPORT_BYTES + 4096:
                    continue
                saved = result_delivery.json.loads(result_delivery.protect(path.read_bytes(), decrypt=True))
                body = saved.get('body') or {}
                if saved.get('version') != 1 or body.get('requestId') != ids['requestId'] or body.get('claimId') != ids['claimId']:
                    continue
                try:
                    result_delivery.deliver(path, call)
                    return {**ids, 'workerId': WORKER_ID, 'outcome': 'report_recovered'}
                except Exception:
                    return {**ids, 'workerId': WORKER_ID, 'outcome': 'report_pending' if path.exists() else 'not_found'}
            except Exception:
                continue
    return {**ids, 'workerId': WORKER_ID, 'outcome': 'not_found'}


def handle_checks(checks, site, token, call):
    for check in checks[:2]:
        if not isinstance(check, dict) or not all(check.get(k) for k in ('requestId', 'claimId', 'checkId')):
            continue
        key = (site, check['requestId'], check['claimId'], check['checkId'])
        with _lock:
            if key in _handled:
                continue
        try:
            outcome = inspect_original(check, site, token, call)
            reply = call('/api/application-agent/preparation-recovery', outcome)
            if reply.get('recorded') is True and outcome['outcome'] != 'report_pending':
                with _lock:
                    if len(_handled) >= 200:
                        _handled.clear()
                    _handled.add(key)
        except Exception:
            pass  # A later metadata check may retry; no browser action is replayed.
