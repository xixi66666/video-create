package cn.creator.workbench.service;

import com.google.gson.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class MediaReviewTest {
    private static JsonObject json(String s){return JsonParser.parseString(s).getAsJsonObject();}
    private final JsonObject report=json("""
        {"sha256":"original","durationSeconds":4,"scanComplete":true,"audio":{}}
        """);
    private final JsonObject form=json("""
        {"status":"CONFIRMED","sha256":"original","checked":true,"note":"试听了全句","lines":[
        {"startSeconds":0,"endSeconds":4,"expected":"下山吧。","heard":"下山吧","checked":true}]}
        """);
    @Test void signedMasterCannotBeUsedForDifferentFileOrChecksum(){
        var asset=json("{\"id\":\"a\",\"fileRef\":\"/api/v1/files/one\"}");
        assertThrows(BusinessException.class,()->MediaReview.matchOutput("N37","{\"fileRef\":\"/api/v1/files/two\"}",asset,report));
        assertThrows(BusinessException.class,()->MediaReview.matchOutput("N37","{\"fileRef\":\"a\",\"checksum\":\"other\"}",asset,report));
        MediaReview.matchOutput("N37","{\"fileRef\":\"a\",\"checksum\":\"original\"}",asset,report);
    }
    @Test void whisperTimecodesAreClippedToOriginalDuration(){
        var result=new JsonObject();
        LocalTranscript.fromSrt("0\n00:00:00,000 --> 00:00:00,400\n下山\n\n1\n00:00:00,400 --> 00:00:01,000\n吧。\n",.8,result);
        assertEquals(.8,result.getAsJsonArray("speechWords").get(1).getAsJsonObject().get("endSeconds").getAsDouble());
        assertEquals("下山吧。",result.getAsJsonArray("speechSegments").get(0).getAsJsonObject().get("text").getAsString());
    }
    @Test void hearingCheckRejectsWrongWordOrMissingReview() {
        var receipt=MediaReview.measurement(null,report,new JsonObject());
        assertEquals("PENDING",receipt.get("status").getAsString());
        assertEquals("CONFIRMED",MediaReview.decision("N28",new JsonObject(),receipt,form).get("status").getAsString());
        var row=form.getAsJsonArray("lines").get(0).getAsJsonObject();
        row.addProperty("heard","上山吧");
        assertThrows(BusinessException.class,()->MediaReview.decision("N28",new JsonObject(),receipt,form));
        form.addProperty("status","REWORK");
        assertEquals("REWORK",MediaReview.decision("N28",new JsonObject(),receipt,form).get("status").getAsString());
        form.addProperty("sha256","other");
        assertThrows(BusinessException.class,()->MediaReview.decision("N28",new JsonObject(),receipt,form));
    }
    @Test void videoNeedsManualEvidenceForUnscannedTailAndVisibleDialogue(){
        report.addProperty("scanComplete",false);
        var receipt=MediaReview.measurement(null,report,new JsonObject());
        var project=new JsonObject();
        form.add("lines",new JsonArray());
        assertThrows(BusinessException.class,()->MediaReview.decision("N37",project,receipt,form));
        form.addProperty("tailReviewed",true);
        form.addProperty("externalCutReviewed",true);
        assertThrows(BusinessException.class,()->MediaReview.decision("N37",project,receipt,form));
        form.addProperty("noVisibleDialogue",true);
        assertEquals("CONFIRMED",MediaReview.decision("N37",project,receipt,form).get("status").getAsString());
    }
}
