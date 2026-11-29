package cn.creator.workbench.service;

import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class ReferenceVideoEvidenceTest {
    @Test
    void keepsShotAndSubtitleTimingAndBoundsContext() {
        var breakdown = JsonParser.parseString("""
                {
                  "summary": {"duration": 42, "verdict": "代码动效"},
                  "shots": [],
                  "packaging": {"text_cues": [{"t0": 0.5, "t1": 1.2, "text": "字幕"}]}
                }
                """).getAsJsonObject();
        var shot = JsonParser.parseString("""
                {
                  "index": 1, "start": 0, "end": 2, "transition_in": "start",
                  "base": {"label_zh": "代码动效", "confidence": 0.8, "measured": ["画面测量"]}
                }
                """);
        for (int index = 0; index < 21; index++) breakdown.getAsJsonArray("shots").add(shot);
        var run = JsonParser.parseString("""
                {"id":"ref_sample","fileName":"中文样片.mp4"}
                """).getAsJsonObject();

        var evidence = ReferenceVideoEvidence.from(breakdown, run);

        assertEquals("中文样片.mp4", evidence.get("fileName").getAsString());
        assertEquals(21, evidence.get("shotCount").getAsInt());
        assertEquals(1, evidence.get("omittedShots").getAsInt());
        var timeline = evidence.getAsJsonArray("timeline");
        assertEquals(20, timeline.size());
        assertEquals("画面测量", timeline.get(0).getAsJsonObject().get("measuredEvidence").getAsString());
        var subtitle = evidence.getAsJsonArray("detectedText").get(0).getAsJsonObject();
        assertEquals(0.5, subtitle.get("startSeconds").getAsDouble());
        assertEquals(1.2, subtitle.get("endSeconds").getAsDouble());
        assertEquals("字幕", subtitle.get("ocrText").getAsString());
    }
}
