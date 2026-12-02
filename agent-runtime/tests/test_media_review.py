import pytest
from fastapi.testclient import TestClient
from app.main import create_app
from test_runtime import NODES, TOKEN, request, wait

@pytest.mark.parametrize("node_id", ["N28","N36","N37"])
def test_text_candidate_cannot_sign_off_an_original(tmp_path,node_id):
    body=request("run_media_review_"+node_id)
    body.update(node=next(n for n in NODES if n["id"]==node_id),fixtureRework=False,executionMode="PLAN_ONLY")
    with TestClient(create_app(tmp_path,TOKEN),headers={"X-Creator-Token":TOKEN}) as client:
        assert client.post("/runs",json=body).status_code==202
        run=wait(client,body["id"],{"FAILED","WAITING_ACCEPTANCE"})
        review=next(a["content"] for a in run["artifacts"] if a["kind"]=="REVIEW")
        assert (review["verdict"],review["reviewScope"],review["mediaStatus"])==("PASS","TEXT_CANDIDATE","NO_ORIGINAL")
        body["id"]+="_bad"
        body["reviewFrames"]=[{"jpeg":"not an image"}]
        assert client.post("/runs",json=body).status_code==400

def test_selected_pixels_reach_only_the_picture_worker(tmp_path,monkeypatch):
    from app.engine import Execution
    from app.models import FixtureModel
    original_delegate=Execution.delegate
    original_generate=FixtureModel._generate
    seen=set()
    def delegate(self,state):
        self.payload["reviewFrames"]=[{"assetId":"comparison","atMs":1000,"jpeg":"fixture-pixel-sentinel"}]
        return original_delegate(self,state)
    def generate(self,messages,*args,**kwargs):
        if any("fixture-pixel-sentinel" in str(m.content) for m in messages):
            seen.add(self.role)
        return original_generate(self,messages,*args,**kwargs)
    monkeypatch.setattr(Execution,"delegate",delegate)
    monkeypatch.setattr(FixtureModel,"_generate",generate)
    body=request("run_picture_input_contract")
    body.update(node=next(n for n in NODES if n["id"]=="N36"),fixtureRework=False,executionMode="PLAN_ONLY")
    with TestClient(create_app(tmp_path,TOKEN),headers={"X-Creator-Token":TOKEN}) as client:
        assert client.post("/runs",json=body).status_code==202
        assert wait(client,body["id"],{"FAILED","WAITING_ACCEPTANCE"})["status"]=="WAITING_ACCEPTANCE"
    assert seen=={"VISUAL_QA"}
