from types import SimpleNamespace
from unittest.mock import patch
import tempfile
from pathlib import Path
from urllib.error import URLError
from application_agent import preparation_recovery as recovery
from application_agent import result_delivery as delivery

CHECK={'requestId':'fictional','claimId':'claim','checkId':'check','cvId':'original','cvSha256':'a'*64}

def test_existing_window_recovers_only_matching_claim_and_cv_without_browser_calls():
    task={**CHECK,'cv':{'id':'original','sha256':'a'*64}}
    window=SimpleNamespace(page=object(),session_id='same-session',recovery_scope=recovery.scope_key('https://fixture.test','fictional-token'))
    recovery.register(window,task)
    try:
        with tempfile.TemporaryDirectory() as directory,patch.object(delivery,'outbox',return_value=Path(directory)):
            result=recovery.inspect_original(CHECK,'https://fixture.test','fictional-token',lambda *_: (_ for _ in ()).throw(AssertionError('No browser/API action expected')))
            assert result['outcome']=='active' and result['sessionId']=='same-session'
            assert task['manualFinalSubmitOnly'] is True
            assert recovery.inspect_original({**CHECK,'claimId':'foreign'},'https://fixture.test','fictional-token',lambda *_:None)['outcome']=='not_found'
            assert recovery.inspect_original({**CHECK,'cvId':'different'},'https://fixture.test','fictional-token',lambda *_:None)['outcome']=='not_found'
            assert recovery.inspect_original(CHECK,'https://fixture.test','another-owner-token',lambda *_:None)['outcome']=='not_found'
    finally:recovery.unregister(window)

def test_saved_report_recovery_only_delivers_original_metadata_and_keeps_failures():
    with tempfile.TemporaryDirectory() as directory,patch.object(delivery,'outbox',return_value=Path(directory)),patch.object(delivery,'protect',side_effect=lambda raw,decrypt=False:raw):
        path=delivery.enqueue('https://fixture.test','token',{'requestId':'fictional','claimId':'claim','status':'needs_attention','message':'Fictional'})
        calls=[]
        result=recovery.inspect_original(CHECK,'https://fixture.test','token',lambda path,body:calls.append((path,body)) or {'recorded':True})
        assert result['outcome']=='report_recovered' and len(calls)==1
        assert calls[0][0]=='/api/application-agent/result' and not path.exists()
        path=delivery.enqueue('https://fixture.test','token',{'requestId':'fictional','claimId':'claim','status':'needs_attention','message':'Fictional'})
        result=recovery.inspect_original(CHECK,'https://fixture.test','token',lambda *_:(_ for _ in ()).throw(URLError('offline')))
        assert result['outcome']=='report_pending' and path.exists()

def test_handling_is_bounded_and_acknowledged_per_check_without_claim_or_submit_calls():
    calls=[]
    with patch.object(recovery,'inspect_original',return_value={**CHECK,'workerId':recovery.WORKER_ID,'outcome':'not_found'}):
        check={**CHECK,'checkId':'unique-check-for-ack'}
        def call(path,body):calls.append((path,body));return {'recorded':True}
        recovery.handle_checks([check],'https://fixture.test','token',call)
        recovery.handle_checks([check],'https://fixture.test','token',call)
    assert len(calls)==1 and calls[0][0]=='/api/application-agent/preparation-recovery'
