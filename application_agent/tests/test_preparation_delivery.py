import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from application_agent.claim_heartbeat import ClaimHeartbeat
from application_agent import result_delivery as delivery


class PreparationDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder = Path(self.temp.name)
        self.paths = patch.object(delivery, 'outbox', side_effect=lambda site, token: self.folder / token)
        self.paths.start()
        self.crypto = patch.object(delivery, 'protect', side_effect=lambda raw, decrypt=False: raw[7:][::-1] if decrypt else b'ENCtest' + raw[::-1])
        self.crypto.start()
        self.task = {'requestId': 'fictional-request', 'claimId': 'fictional-claim', 'resultDeliveryVersion': 1}
        self.result = {'status': 'needs_attention', 'message': 'Fictional saved report', 'report': {'journey': {'possible_delivery': False}}}

    def tearDown(self):
        self.crypto.stop()
        self.paths.stop()
        self.temp.cleanup()

    def test_lost_ack_keeps_encrypted_report_and_resends_only_same_identified_metadata(self):
        calls = []
        def lost(path, body):
            calls.append((path, body))
            raise URLError('Fictional connection lost after metadata commit')
        with self.assertRaises(URLError):
            delivery.publish_result('https://fixture.test', 'owner', self.task, self.result, lost)
        path = next((self.folder / 'owner').glob('*.report'))
        self.assertNotIn(b'Fictional saved report', path.read_bytes())
        self.assertEqual(delivery.flush_pending('https://fixture.test', 'owner', lambda path, body: calls.append((path, body)) or {'recorded': True}), 1)
        self.assertEqual(calls[0], calls[1])
        self.assertEqual(calls[1][0], '/api/application-agent/result')
        self.assertFalse(path.exists())

    def test_blocked_claim_is_not_recreated_and_does_not_block_other_reports(self):
        path = delivery.enqueue('https://fixture.test', 'owner', {**self.task, **self.result})
        with self.assertRaises(HTTPError):
            delivery.deliver(path, lambda *_: (_ for _ in ()).throw(HTTPError('https://fixture.test', 409, 'Claim changed', {}, None)))
        self.assertFalse(path.exists())
        self.assertTrue(path.with_suffix('.blocked').exists())
        self.assertEqual(delivery.flush_pending('https://fixture.test', 'owner', lambda *_: self.fail('Blocked report was replayed')), 0)
        self.assertEqual(delivery.flush_pending('https://fixture.test', 'another-owner', lambda *_: self.fail('Owner crossed')), 0)

    def test_unconfirmed_ack_and_corruption_do_not_erase_a_report(self):
        path = delivery.enqueue('https://fixture.test', 'owner', {**self.task, **self.result})
        with self.assertRaises(ValueError):
            delivery.deliver(path, lambda *_: {})
        self.assertTrue(path.exists())
        path.write_bytes(b'corrupt')
        self.assertEqual(delivery.flush_pending('https://fixture.test', 'owner', lambda *_: self.fail('Corrupt report sent')), 0)
        self.assertTrue(path.exists())

    def test_legacy_server_gets_one_result_call_without_new_recovery(self):
        calls = []
        delivery.publish_result('https://fixture.test', 'owner', {'requestId': 'old', 'claimId': 'old'}, self.result, lambda path, body: calls.append((path, body)))
        self.assertEqual(len(calls), 1)
        self.assertNotIn('deliveryId', calls[0][1])
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_real_runner_saves_failed_report_delivery_without_executing_a_form_twice(self):
        from application_agent import runner
        task = {**self.task, 'claimId': '00000000-0000-4000-8000-000000000001'}
        calls = []
        def call(site, token, path, data=None, **kwargs):
            calls.append(path)
            if path == '/api/application-agent/claim':
                return {'task': task}
            if path.startswith('/api/application-agent/cv?'):
                return b'Fictional test CV'
            if path == '/api/application-agent/result':
                raise URLError('Fictional acknowledgment lost')
            raise AssertionError(path)
        with patch.object(runner, 'call_site', side_effect=call), patch.object(runner, 'execute_application', return_value=self.result) as execute, patch('application_agent.live_watch.LiveWatch'), patch('sys.platform', 'linux'):
            with self.assertRaises(URLError):
                runner.run_once('https://fixture.test', 'owner', parallel=True)
            self.assertEqual(execute.call_count, 1)
            self.assertEqual(delivery.flush_pending('https://fixture.test', 'owner', lambda path, body: {'recorded': True}), 1)
            self.assertEqual(execute.call_count, 1)
        self.assertEqual(calls.count('/api/application-agent/claim'), 1)
        self.assertEqual(calls.count('/api/application-agent/result'), 1)

    def test_current_windows_user_can_recover_encrypted_report(self):
        import sys
        if sys.platform != 'win32':
            self.skipTest('Windows encryption integration')
        self.crypto.stop()
        try:
            path = delivery.enqueue('https://fixture.test', 'owner', {**self.task, **self.result})
            self.assertNotIn(b'Fictional saved report', path.read_bytes())
            self.assertTrue(delivery.deliver(path, lambda path, body: {'recorded': True}))
        finally:
            self.crypto.start()

    def test_keepalive_is_exact_claim_metadata_and_updates_local_deadline(self):
        calls = []
        task = {**self.task, 'claimHeartbeatVersion': 1, 'expiresAt': 'old'}
        heartbeat = ClaimHeartbeat(lambda path, body: calls.append((path, body)) or {'received': True, 'expiresAt': 'new'}, task)
        heartbeat.tick()
        self.assertEqual(calls, [('/api/application-agent/claim-heartbeat', {'requestId': 'fictional-request', 'claimId': 'fictional-claim'})])
        self.assertEqual(task['expiresAt'], 'new')

    def test_keepalive_recovers_metadata_failure_and_stops_cleanly(self):
        calls = []
        recovered = threading.Event()
        def call(path, body):
            calls.append(path)
            if len(calls) == 1:
                raise URLError('offline')
            recovered.set()
            return {'received': True}
        with ClaimHeartbeat(call, {**self.task, 'claimHeartbeatVersion': 1}, interval=.01) as heartbeat:
            self.assertTrue(recovered.wait(2))
        self.assertFalse(heartbeat.thread.is_alive())
        self.assertTrue(all(path == '/api/application-agent/claim-heartbeat' for path in calls))
