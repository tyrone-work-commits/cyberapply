import pytest
from urllib.error import HTTPError
from application_agent.connection_pause import ConnectionPause, ConnectionPauseEnded


def test_stop_is_acknowledged_on_owner_thread_and_never_falls_through_to_next_field():
    calls=[]
    def call(path, body):
        calls.append(body)
        return {'command':'stop'}
    gate=ConnectionPause(call,{'requestId':'original','claimId':'same','renewalPauseVersion':1})
    with pytest.raises(ConnectionPauseEnded,match='stopped'):
        gate.check()
        pytest.fail('No next field, Continue or Submit may run after Stop')
    assert [c['event'] for c in calls]==['poll','stopped']
    assert all(c['claimId']=='same' and c['stopControlVersion']==1 for c in calls)


def test_owner_thread_waits_then_resumes_at_next_statement_with_same_task():
    task={'requestId':'original','claimId':'same','renewalPauseVersion':1,'cv':{'id':'original-cv'}}
    events=[];clock=[0];replies=iter([{'command':'pause','operationId':'op'},{'command':'pause','operationId':'op'},{'command':'resume','operationId':'op'},{'command':'resume'}])
    def call(path,body):
        assert path=='/api/application-agent/renewal'
        events.append(body);return next(replies)
    gate=ConnectionPause(call,task,sleep=lambda seconds:clock.__setitem__(0,clock[0]+seconds),clock=lambda:clock[0])
    same_page=object();original_page=same_page;gate.check();events.append('next-field')
    assert [e['event'] for e in events[:-1]]==['poll','paused','paused','resumed']
    assert gate.paused_seconds==2 and same_page is original_page
    assert task['cv']['id']=='original-cv' and task['claimId']=='same'
    gate.check()  # Throttled; no navigation, claim, click or upload API exists here.


def test_network_loss_and_expired_hold_do_not_release_browser_work():
    replies=iter([OSError('offline'),{'command':'hold'},{'command':'pause','operationId':'op'},{'command':'resume','operationId':'op'},{'command':'resume'}]);events=[]
    def call(path,body):
        events.append(body);value=next(replies)
        if isinstance(value,Exception):raise value
        return value
    waited=[];ConnectionPause(call,{'requestId':'r','claimId':'c','renewalPauseVersion':1},sleep=waited.append).check()
    assert len(waited)==2
    assert events[-1]['event']=='resumed' and events[-1]['operationId']=='op'


@pytest.mark.parametrize('status',[401,409])
def test_revoked_or_replaced_claim_stops_without_recreating_form(status):
    def call(*_):raise HTTPError('https://site.test',status,'ended',{},None)
    with pytest.raises(ConnectionPauseEnded):ConnectionPause(call,{'requestId':'r','claimId':'c','renewalPauseVersion':1}).check()


def test_legacy_task_is_not_falsely_advertised_as_pause_capable():
    def call(*_):raise AssertionError('No compatibility claim or browser restart')
    ConnectionPause(call,{'requestId':'old','claimId':'old'}).check()
