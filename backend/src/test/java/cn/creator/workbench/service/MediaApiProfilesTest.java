package cn.creator.workbench.service;

import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class MediaApiProfilesTest {
    @Test
    void ltxProfileIsSelfHostedSeedableAndHasNoPositiveCostRequirement() {
        var profile = JsonParser.parseString("""
                {"id":"ltx-fixture","name":"LTX fixture","protocol":"LTX_PIPELINE",
                 "remoteModelId":"ltx_pipelines.distilled","mediaKind":"VIDEO","maxCount":1,
                 "supportsSeed":true,"supportsCancel":true,"maxPromptChars":10000,
                 "maxReferenceBytes":50000000,"referenceRoles":["FIRST_FRAME","AUDIO"],
                 "durationSeconds":[1],"aspectRatios":["9:16"],"maxCentsPerSecond":0,
                 "pipelineModule":"ltx_pipelines.distilled","pipelineVersion":"1.6.3",
                 "pipelineMode":"IMAGE_TO_VIDEO","frameRate":24}
                """).getAsJsonObject();
        var readiness = JsonParser.parseString("{\"profiles\":[]}").getAsJsonObject();
        var profiles = new com.google.gson.JsonArray();
        profiles.add(profile);
        readiness.add("profiles", profiles);
        var batch = JsonParser.parseString("""
                {"generationSource":"SELF_HOSTED_LTX","mediaKind":"VIDEO","prompt":"动态镜头",
                 "modelSnapshot":{"id":"ltx-fixture","name":"LTX fixture","protocol":"LTX_PIPELINE",
                 "remoteModelId":"ltx_pipelines.distilled","provider":"SELF_HOSTED_LTX"},
                 "parameters":{"durationSeconds":1,"aspectRatio":"9:16"},
                 "references":[{"role":"FIRST_FRAME","fileRef":"/api/v1/files/a","sha256":"x"}]}
                """).getAsJsonObject();
        assertTrue(MediaApiProfiles.isApiBatch(batch));
        assertFalse(MediaApiProfiles.isCloudBatch(batch));
        assertTrue(MediaApiProfiles.isLtxBatch(batch));
        var selected = MediaApiProfiles.require(readiness, batch);
        assertEquals("LTX_PIPELINE", selected.get("protocol").getAsString());
        assertEquals(50_000_000, MediaApiProfiles.validate(selected, batch,
                batch.getAsJsonArray("references"), 1, 0));
        var snapshot = MediaApiProfiles.snapshot(profile);
        assertEquals("SELF_HOSTED_LTX", snapshot.get("provider").getAsString());
    }

    @Test
    void cloudProfileStillRequiresPositiveCostAndMatchesProvider() {
        var profile = JsonParser.parseString("""
                {"id":"jimeng","name":"即梦","protocol":"VOLCENGINE_VISUAL_VIDEO",
                 "remoteModelId":"ti2v_v30_pro_jimeng","mediaKind":"VIDEO","maxCount":1,
                 "supportsSeed":true,"maxPromptChars":800,"maxReferenceBytes":4700000,
                 "referenceRoles":["FIRST_FRAME"],"durationSeconds":[5],
                 "aspectRatios":["16:9"],"maxCentsPerSecond":100}
                """).getAsJsonObject();
        var batch = JsonParser.parseString("""
                {"generationSource":"MEDIA_API","mediaKind":"VIDEO","prompt":"镜头",
                 "modelSnapshot":{"id":"jimeng","name":"即梦","protocol":"VOLCENGINE_VISUAL_VIDEO",
                 "remoteModelId":"ti2v_v30_pro_jimeng"},
                 "parameters":{"durationSeconds":5,"aspectRatio":"16:9"},"references":[]}
                """).getAsJsonObject();
        assertTrue(MediaApiProfiles.isCloudBatch(batch));
        var error = assertThrows(BusinessException.class,
                () -> MediaApiProfiles.validate(profile, batch, batch.getAsJsonArray("references"), 1, 0));
        assertEquals(400, error.getStatus());
        assertEquals(4_700_000, MediaApiProfiles.validate(profile, batch,
                batch.getAsJsonArray("references"), 1, 500));
    }
}
