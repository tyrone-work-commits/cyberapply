"""No traffic: Open has priority over a queue of idle claim checks."""
import threading
import time
from application_agent.site_write_gate import SiteWriteGate


def test_controls_overtake_waiting_claims_and_all_writes_stay_serial():
    gate=SiteWriteGate();held=threading.Event();release=threading.Event();order=[]
    def first():
        with gate.hold():held.set();assert release.wait(3)
    def work(label,control=False):
        with gate.hold(control=control):order.append(label);time.sleep(.005)
    start=threading.Thread(target=first);start.start();assert held.wait(3)
    idle=[threading.Thread(target=work,args=(f'claim{i}',)) for i in range(8)]
    for thread in idle:thread.start()
    control=threading.Thread(target=work,args=('Open',True));control.start()
    deadline=time.monotonic()+3
    with gate.condition:
        while gate.controls!=1 and time.monotonic()<deadline:gate.condition.wait(.01)
        assert gate.controls==1
    release.set()
    for thread in [start,*idle,control]:thread.join(3);assert not thread.is_alive()
    assert order[0]=='Open' and len(order)==9 and len(set(order))==9


def test_network_error_releases_gate_without_repeating_a_write():
    gate=SiteWriteGate();calls=[]
    try:
        with gate.hold(control=True):calls.append('failed');raise OSError('fixture')
    except OSError:pass
    with gate.hold():calls.append('next')
    assert calls==['failed','next'] and not gate.busy and gate.controls==0


def test_frequent_controls_allow_background_work_after_three_controls():
    gate=SiteWriteGate();order=[];release=threading.Event();held=threading.Event()
    def first():
        with gate.hold():held.set();assert release.wait(3)
    def work(label,control):
        with gate.hold(control=control):order.append(label)
    first_thread=threading.Thread(target=first);first_thread.start();assert held.wait(3)
    threads=[threading.Thread(target=work,args=('control',True)) for _ in range(7)]
    threads.append(threading.Thread(target=work,args=('claim',False)))
    for thread in threads:thread.start()
    deadline=time.monotonic()+3
    with gate.condition:
        while (gate.controls<7 or gate.background<1) and time.monotonic()<deadline:gate.condition.wait(.01)
        assert gate.controls==7 and gate.background==1
    release.set()
    for thread in [first_thread,*threads]:thread.join(3);assert not thread.is_alive()
    assert order[:4]==['control','control','control','claim']
