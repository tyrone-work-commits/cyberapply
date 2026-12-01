import json
import os
import threading
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from application_agent import presence

class PresenceTests(unittest.TestCase):
 def test_temporary_network_failure_recovers_without_user_action_or_application_calls(self):
  with TemporaryDirectory() as folder:
   path=Path(folder);(path/'status.json').write_text(json.dumps({'pid':os.getpid(),'state':'running'}))
   recovered=threading.Event();attempts=[]
   def publish(*args,**kwargs):
    attempts.append(1)
    if len(attempts)<3:raise OSError('Synthetic temporary disconnection')
    recovered.set();return {'notices':[]}
   with patch('application_agent.presence.publish',side_effect=publish):
    monitor=presence.start(path,'https://fixture.example',interval=.01,get_connection=lambda:'fictional-in-memory')
    self.assertTrue(recovered.wait(2));presence.stop(monitor)
    self.assertGreaterEqual(len(attempts),3);self.assertFalse(monitor.thread.is_alive())

 def test_authenticated_notices_are_delivered_without_a_browser_or_replaying_a_form(self):
  with TemporaryDirectory() as folder:
   path=Path(folder);(path/'status.json').write_text(json.dumps({'pid':os.getpid(),'state':'running'}));seen=threading.Event();calls=[]
   def notified(notices,connection):calls.append((notices,connection));seen.set()
   with patch('application_agent.presence.publish',return_value={'notices':[{'key':'one','kind':'input'}]}) as publish:
    monitor=presence.start(path,'https://example.test',interval=.01,get_connection=lambda:'private-in-memory',on_notices=notified)
    self.assertTrue(seen.wait(2));presence.stop(monitor)
    self.assertEqual(calls[0],([{'key':'one','kind':'input'}],'private-in-memory'));self.assertFalse(monitor.thread.is_alive())
 def test_checkin_uses_private_connection_only_in_auth_headers(self):
  with TemporaryDirectory() as folder:
   path=Path(folder);(path/'connection.dat').write_bytes(b'encrypted-only')
   bundle={'site':'https://example.test','token':'ca2.owner.'+'a'*64,'serviceToken':'private'}
   with patch('application_agent.presence.protect',return_value=json.dumps(bundle).encode()),patch('application_agent.presence.call_site') as call:
    presence.publish(path,'https://example.test','working')
    args,kwargs=call.call_args
    self.assertEqual(args[2],'/api/application-agent/heartbeat');self.assertEqual(args[3]['state'],'working');self.assertEqual(args[3]['recoveryVersion'],1);self.assertTrue(args[3]['workerId']);self.assertEqual(kwargs['timeout'],8)
    self.assertNotIn('private',args[2]);self.assertEqual(kwargs['site_access_token'],'private')
 def test_monitor_reports_during_work_and_stops_cleanly(self):
  with TemporaryDirectory() as folder:
   path=Path(folder);(path/'status.json').write_text(json.dumps({'pid':os.getpid(),'state':'working'}))
   seen=threading.Event()
   with patch('application_agent.presence.publish',side_effect=lambda *args,**kwargs:seen.set()) as publish:
    monitor=presence.start(path,'https://example.test',interval=.01)
    self.assertTrue(seen.wait(2));presence.stop(monitor)
    self.assertFalse(monitor.thread.is_alive());self.assertGreaterEqual(publish.call_count,1)
 def test_other_process_status_is_not_reported(self):
  with TemporaryDirectory() as folder:
   path=Path(folder);(path/'status.json').write_text(json.dumps({'pid':-1,'state':'running'}))
   with patch('application_agent.presence.publish') as publish:
    monitor=presence.start(path,'https://example.test',interval=.01);presence.stop(monitor);publish.assert_not_called()
 def test_active_connection_is_pinned_during_work(self):
  with TemporaryDirectory() as folder:
   path=Path(folder);(path/'status.json').write_text(json.dumps({'pid':os.getpid(),'state':'working'}))
   seen=threading.Event()
   with patch('application_agent.presence.publish',side_effect=lambda *args,**kwargs:seen.set()) as publish:
    monitor=presence.start(path,'https://example.test',interval=.01,get_connection=lambda:'active-private-bundle')
    self.assertTrue(seen.wait(2));presence.stop(monitor)
    self.assertEqual(publish.call_args.kwargs['connection'],'active-private-bundle')

if __name__=='__main__':unittest.main()
