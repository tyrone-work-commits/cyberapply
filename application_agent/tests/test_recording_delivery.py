import json,tempfile,time,unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from application_agent.recording_delivery import flush_pending

def media(folder,index,claim,started):
    stem=f'{index:032x}';video=folder/(stem+'.mp4');video.write_bytes(b'fictional private video')
    task={'requestId':'fictional-request','claimId':claim}
    row={'task':task,'file':video.name,'info':{'part':index,'duration':1,'startedAt':started}}
    entry=folder/(stem+'.media.json');entry.write_text(json.dumps(row))
    return task,entry,video

class RecordingDeliveryTests(unittest.TestCase):
    def test_a_rejected_old_claim_is_paused_without_deleting_or_starving_current_footage(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);task,entry,video=media(folder,0,'old','2026-11-01');media(folder,1,'new','2026-11-02')
            journal=folder/'old.session.json';journal.write_text(json.dumps({'task':task,'parts':1,'version':1,'finished':True}))
            calls=[]
            def upload(_site,_token,task,*_args):
                calls.append(task['claimId'])
                if task['claimId']=='old':raise HTTPError('https://site.example',409,'Unlinked old claim',{},None)
            with patch('application_agent.recording_delivery.outbox',return_value=folder),patch('application_agent.runner.upload_recording',side_effect=upload),patch('application_agent.runner.call_site',return_value={}):
                flush_pending('https://site.example','ca2.owner.secret')
                self.assertCountEqual(calls,['new','old']);self.assertTrue(video.exists());self.assertTrue(entry.exists())
                self.assertTrue(json.loads(journal.read_text())['paused'])
                flush_pending('https://site.example','ca2.owner.secret');self.assertEqual(calls.count('old'),1)

    def test_batches_interleave_attempts_and_skip_damaged_journals(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory)
            for index in range(6):media(folder,index,'long-old','2026-11-01')
            media(folder,9,'current','2026-11-02');(folder/'broken.media.json').write_text('{')
            calls=[]
            with patch('application_agent.recording_delivery.outbox',return_value=folder),patch('application_agent.runner.upload_recording',side_effect=lambda _s,_t,task,*_:calls.append(task['claimId'])):
                flush_pending('https://site.example','ca2.owner.secret',limit=2)
            self.assertCountEqual(calls,['long-old','current'])

    def test_permanent_missing_destination_keeps_local_footage_for_recovery(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);task,entry,video=media(folder,0,'missing','2026-11-01')
            (folder/'missing.session.json').write_text(json.dumps({'task':task,'parts':1,'version':1,'finished':True}))
            with patch('application_agent.recording_delivery.outbox',return_value=folder),patch('application_agent.runner.upload_recording',side_effect=HTTPError('https://site.example',404,'Missing',{},None)):
                flush_pending('https://site.example','ca2.owner.secret')
            self.assertTrue(video.exists());self.assertTrue(entry.exists())

    def test_deleted_application_discards_queued_local_video_without_recreating_application(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);task,entry,video=media(folder,0,'deleted','2026-11-01')
            with patch('application_agent.recording_delivery.outbox',return_value=folder),patch('application_agent.runner.upload_recording',side_effect=HTTPError('https://site.example',410,'Application deleted',{},None)) as upload,patch('application_agent.runner.call_site') as call:
                flush_pending('https://site.example','ca2.owner.secret')
            self.assertFalse(video.exists());self.assertFalse(entry.exists());self.assertEqual(upload.call_count,1);call.assert_not_called()
