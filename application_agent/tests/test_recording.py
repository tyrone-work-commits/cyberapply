import base64,tempfile,time,unittest
from pathlib import Path
from unittest.mock import patch
import av
from application_agent.recording import ApplicationRecording
from application_agent.video_encoder import RecordingEncoder
from application_agent.live_watch import LiveWatch
from application_agent.tests.test_live_watch import Session,SafePage
from application_agent.tests.test_video_encoder import jpeg
from application_agent.runner import run_once

class RecordingTests(unittest.TestCase):
 def test_finalized_mp4_is_seekable_h264(self):
  with tempfile.TemporaryDirectory() as directory:
   path=Path(directory)/'run.mp4';encoder=RecordingEncoder(path)
   for i in range(24):encoder.add(jpeg(30+i*5))
   encoder.close();raw=path.read_bytes();self.assertLess(raw.index(b'moov'),raw.index(b'mdat'))
   with av.open(str(path)) as movie:
    self.assertEqual(len(list(movie.decode(video=0))),24);self.assertEqual(movie.duration,3_000_000)
    movie.seek(1_000_000);self.assertGreater(len(list(movie.decode(video=0))),0)
 def test_records_without_live_viewer_and_cleans_temp_file(self):
  calls=[];watch=LiveWatch(lambda body:(calls.append(body) or {'watching':False}),'request','claim',interval=.01,record=True)
  try:
   session=Session();watch.attach(type('Context',(),{'new_cdp_session':lambda _,page:session})(),SafePage())
   session.handler({'sessionId':1,'data':base64.b64encode(jpeg()).decode()});time.sleep(.5);watch.finish_capture();watch.close()
   info=watch.recording_info;self.assertIsNotNone(info);self.assertFalse(any('video' in body for body in calls))
   with av.open(str(info['path'])) as movie:self.assertGreaterEqual(len(list(movie.decode(video=0))),2)
   watch.cleanup_recording();self.assertFalse(info['path'].exists())
  finally:watch.close();watch.cleanup_recording()
 def test_capture_continues_after_former_duration_size_and_part_cutoffs(self):
  with patch('application_agent.recording.CHECKPOINT_SECONDS',.125):
   parts=[];recording=ApplicationRecording(on_part=lambda info:parts.append(info.copy()))
   recording.frames=8*601;recording.bytes=33_000_000;recording.parts=62
   recording.set_active(True);recording.offer(base64.b64encode(jpeg()).decode())
   deadline=time.monotonic()+5
   while not parts and time.monotonic()<deadline:time.sleep(.05)
   try:
    self.assertTrue(recording.thread.is_alive());self.assertGreater(recording.frames,8*601);self.assertTrue(parts);self.assertGreaterEqual(parts[0]['part'],62)
    recording.finish();self.assertFalse(recording.partial);self.assertNotEqual(recording.reason,'recording_limit')
   finally:
    recording.finish();recording.cleanup()
    for part in parts:part['path'].unlink(missing_ok=True)
 def test_no_browser_frames_leaves_no_recording(self):
  recording=ApplicationRecording();self.assertIsNone(recording.finish());self.assertIsNone(recording.path)
 def test_checkpoint_is_playable_before_the_run_finishes(self):
  import shutil
  with tempfile.TemporaryDirectory() as directory,patch('application_agent.recording.CHECKPOINT_SECONDS',.25):
   parts=[]
   def keep(info):
    target=Path(directory)/f"part-{len(parts)}.mp4";shutil.move(info['path'],target);parts.append({**info,'path':target})
   recording=ApplicationRecording(on_part=keep);recording.set_active(True);recording.offer(base64.b64encode(jpeg()).decode())
   deadline=time.monotonic()+4
   while len(parts)<2 and time.monotonic()<deadline:time.sleep(.05)
   try:
    self.assertGreaterEqual(len(parts),2);self.assertTrue(recording.thread.is_alive())
    with av.open(str(parts[0]['path'])) as movie:self.assertGreater(len(list(movie.decode(video=0))),0)
   finally:recording.finish();recording.cleanup()
 def test_offline_upload_is_retained_and_recovered_without_applying_again(self):
  import json
  from application_agent.recording_delivery import RecordingDelivery,flush_pending,ACTIVE
  with tempfile.TemporaryDirectory() as directory,patch('application_agent.recording_delivery.outbox',return_value=Path(directory)),patch.object(RecordingDelivery,'_pump'),patch('application_agent.runner.call_site',return_value={}) as call:
   delivery=RecordingDelivery('https://site.example','ca2.owner.secret',{'requestId':'fixture','claimId':'claim'})
   path=Path(directory)/'original.mp4';path.write_bytes(b'private fictional media')
   delivery.part({'path':path,'duration':1,'startedAt':'2026-11-01T00:00:00Z','part':0,'partial':False,'reason':''})
   with patch('application_agent.runner.upload_recording',side_effect=OSError('offline')):delivery.finish()
   entries=list(Path(directory).glob('*.media.json'));self.assertEqual(len(entries),1);self.assertEqual(len(list(Path(directory).glob('*.mp4'))),1)
   entry=entries[0];value=json.loads(entry.read_text());value['nextTry']=0;entry.write_text(json.dumps(value))
   with patch('application_agent.runner.upload_recording',return_value={'saved':True}) as upload:flush_pending('https://site.example','ca2.owner.secret');self.assertEqual(upload.call_count,1)
   self.assertFalse(list(Path(directory).glob('*.mp4')));self.assertFalse(list(Path(directory).glob('*.media.json')))
   self.assertTrue(all(args.args[2]=='/api/application-agent/recording-status' for args in call.call_args_list))
 def test_runner_records_application_and_finishes_media_after_single_result(self):
  from types import SimpleNamespace
  calls=[];task={'requestId':'fixture','claimId':'claim'}
  def call(site,token,path,data=None,**kwargs):
   calls.append((path,data))
   if path=='/api/application-agent/location-choices/claim':return {'task':None}
   if path.endswith('/claim'):return {'task':task}
   if '/cv?' in path:return b'fictional CV'
   return {}
  watch=SimpleNamespace(recording_info={'duration':2,'partial':False},recording=None,close=lambda:None,cleanup_recording=lambda:None)
  with patch('application_agent.recording_delivery.RecordingDelivery') as delivery,patch('application_agent.recording_delivery.flush_pending') as flush,patch('application_agent.runner.call_site',side_effect=call),patch('application_agent.live_watch.LiveWatch',return_value=watch) as live,patch('application_agent.runner.execute_application',return_value={'status':'needs_attention','message':'Fixture only'}) as execute,patch('application_agent.login_sessions.LoginSessions'):
   delivery.return_value.finish.side_effect=lambda *_:self.assertTrue(any(path.endswith('/result') for path,_ in calls))
   self.assertTrue(run_once('https://site.example','ca2.owner.secret'));self.assertEqual(execute.call_count,1);delivery.assert_called_once();flush.assert_called_once();self.assertTrue(live.call_args.kwargs['record']);delivery.return_value.observe.assert_called_once_with(None)
  results=[body for path,body in calls if path.endswith('/result')];self.assertEqual(len(results),1);self.assertEqual(results[0]['status'],'needs_attention');self.assertEqual(results[0]['report']['recording']['capture'],'unavailable')

 def test_finished_upload_pending_version_is_reconciled_after_last_media_upload(self):
  import json
  from application_agent.recording_delivery import flush_pending
  with tempfile.TemporaryDirectory() as directory,patch('application_agent.recording_delivery.outbox',return_value=Path(directory)),patch('application_agent.runner.call_site',return_value={}) as call,patch('application_agent.runner.upload_recording') as upload:
   entry=Path(directory)/'fixture.session.json'
   entry.write_text(json.dumps({'task':{'requestId':'fixture','claimId':'claim'},'version':63,'published':63,'publishedState':'upload_pending','finished':True,'parts':61,'code':'recording_limit','lastPublish':0}))
   flush_pending('https://site.example','ca2.owner.secret')
   upload.assert_not_called();self.assertEqual(call.call_count,1)
   self.assertEqual(call.call_args.args[2],'/api/application-agent/recording-status')
   self.assertEqual(call.call_args.args[3]['state'],'saved');self.assertTrue(call.call_args.args[3]['partial'])
   self.assertEqual(json.loads(entry.read_text())['publishedState'],'saved')
   flush_pending('https://site.example','ca2.owner.secret');self.assertEqual(call.call_count,1,'terminal status is not posted repeatedly')

 def test_restart_recovers_saved_parts_and_marks_unfinished_capture_interrupted(self):
  from application_agent.recording_delivery import RecordingDelivery,flush_pending,ACTIVE
  with tempfile.TemporaryDirectory() as directory,patch('application_agent.recording_delivery.outbox',return_value=Path(directory)),patch.object(RecordingDelivery,'_pump'),patch('application_agent.runner.call_site',return_value={}) as call,patch('application_agent.runner.upload_recording',return_value={'saved':True}) as upload:
   delivery=RecordingDelivery('https://site.example','ca2.owner.secret',{'requestId':'fixture','claimId':'claim'})
   path=Path(directory)/'original.mp4';path.write_bytes(b'fictional interrupted capture')
   delivery.part({'path':path,'duration':1,'startedAt':'2026-11-01T00:00:00Z','part':0,'partial':False,'reason':''})
   ACTIVE.discard(str(delivery.path));delivery.stop.set()  # Simulates restarted worker memory, not a normal finish.
   flush_pending('https://site.example','ca2.owner.secret')
   self.assertEqual(upload.call_count,1);self.assertEqual(call.call_args.args[3]['state'],'interrupted');self.assertTrue(call.call_args.args[3]['partial'])
 def test_media_paths_and_owners_cannot_cross_local_namespaces(self):
  import os
  from application_agent.recording_delivery import outbox,media_path
  with tempfile.TemporaryDirectory() as directory,patch.dict(os.environ,{'LOCALAPPDATA':directory}):
   a=outbox('https://site.example','ca2.ownerA.secret');b=outbox('https://site.example','ca2.ownerB.secret');self.assertNotEqual(a,b)
   for name in ['../private.mp4','a'*32+'.mp4/..','C:/private.mp4']:
    with self.assertRaises(ValueError):media_path(a,name)

 def test_backoff_entries_do_not_starve_new_recording_checkpoints(self):
  import json
  from application_agent.recording_delivery import flush_pending
  with tempfile.TemporaryDirectory() as directory,patch('application_agent.recording_delivery.outbox',return_value=Path(directory)),patch('application_agent.runner.upload_recording',return_value={'saved':True}) as upload:
   for index in range(4):
    stem=f'{index:032x}';(Path(directory)/(stem+'.mp4')).write_bytes(b'fictional video')
    (Path(directory)/(stem+'.media.json')).write_text(json.dumps({'task':{'requestId':'fixture','claimId':'claim'},'file':stem+'.mp4','info':{'duration':1},'nextTry':time.time()+100 if index<3 else 0}))
   flush_pending('https://site.example','ca2.owner.secret',limit=1)
   self.assertEqual(upload.call_count,1);self.assertEqual(upload.call_args.args[3]['path'].name,'0'*31+'3.mp4')

 def test_manual_wait_and_new_manual_answers_keep_the_continuous_recording_active(self):
  recording=ApplicationRecording();recording.set_label('manual');recording.set_active(True);recording.offer(base64.b64encode(jpeg(50)).decode());time.sleep(.4)
  try:
   with recording.lock:recording.changed_at=time.monotonic()-10
   time.sleep(.2);before=recording.frames
   deadline=time.monotonic()+3
   while recording.frames<=before and time.monotonic()<deadline:time.sleep(.05)
   self.assertGreater(recording.frames,before)
   recording.offer(base64.b64encode(jpeg(150)).decode());time.sleep(.3);self.assertGreater(recording.frames,before)
   self.assertIsNotNone(recording.finish())
  finally:recording.finish();recording.cleanup()
