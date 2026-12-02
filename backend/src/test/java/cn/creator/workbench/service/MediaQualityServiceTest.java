package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.ByteArrayResource;

import java.io.IOException;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;
import static org.mockito.Mockito.*;

class MediaQualityServiceTest {
    @TempDir Path temp;

    @Test void locatesFrozenTailAndSilenceInRealMedia() throws Exception {
        assumeTrue(available("ffmpeg") && available("ffprobe"), "Requires local FFmpeg tools");
        Path video = temp.resolve("motion-then-freeze.mp4");
        var generator = new ProcessBuilder("ffmpeg", "-nostdin", "-v", "error",
                "-f", "lavfi", "-i", "testsrc2=s=160x90:r=24:d=2",
                "-f", "lavfi", "-i", "sine=f=440:d=2", "-vf", "tpad=stop_mode=clone:stop_duration=2",
                "-af", "apad=pad_dur=2", "-c:v", "libx264", "-crf", "0", "-c:a", "aac", "-t", "4", video.toString())
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        assertTrue(generator.waitFor(15, TimeUnit.SECONDS));
        assertEquals(0, generator.exitValue());
        byte[] bytes = Files.readAllBytes(video);
        var file = new MediaRecord();
        file.setMediaType("video/mp4");
        file.setByteSize(bytes.length);
        file.setSha256(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)));
        var media = mock(MediaService.class);
        when(media.find("one")).thenReturn(file);
        when(media.resource(file)).thenReturn(new ByteArrayResource(bytes));
        var state = JsonParser.parseString("""
            {"assets":[{"id":"test","projectId":"project","fileRef":"/api/v1/files/one"}]}
            """).getAsJsonObject();
        var quality = new MediaQualityService(media, "ffprobe", "ffmpeg");

        assertEquals(4000, quality.videoDurationMs(bytes));
        var report = quality.inspect(state, "project", "test");
        assertEquals(file.getSha256(), report.get("sha256").getAsString());
        assertTrue(report.get("scanComplete").getAsBoolean());
        var freeze = report.getAsJsonArray("freeze");
        assertEquals(1, freeze.size());
        assertEquals(2.0, freeze.get(0).getAsJsonObject().get("startSeconds").getAsDouble(), 0.13);
        assertEquals(4.0, freeze.get(0).getAsJsonObject().get("endSeconds").getAsDouble(), 0.01);
        assertEquals(2.0, report.getAsJsonArray("silence").get(0).getAsJsonObject().get("startSeconds").getAsDouble(), 0.1);
        assertTrue(report.has("truePeakDbtp"));
        var windows = report.getAsJsonArray("motionWindows");
        assertTrue(windows.get(0).getAsJsonObject().get("meanLumaDifference").getAsDouble() > windows.get(3).getAsJsonObject().get("meanLumaDifference").getAsDouble());
        assertEquals(404, assertThrows(BusinessException.class, () -> quality.inspect(state, "other", "test")).getStatus());
    }

    @Test void distinguishesBlackWhiteAndNormalReferencePixels() throws Exception {
        assumeTrue(available("ffmpeg")&&available("ffprobe"));
        for(String expected:java.util.List.of("BLACK","WHITE","NONE")){
            var img=new java.awt.image.BufferedImage(100,100,java.awt.image.BufferedImage.TYPE_INT_RGB);
            for(int y=0;y<100;y++)for(int x=0;x<100;x++){
                int color=expected.equals("WHITE")||expected.equals("NONE")&&x>50?0xffffff:0;
                img.setRGB(x,y,color);
            }
            var output=new java.io.ByteArrayOutputStream();
            javax.imageio.ImageIO.write(img,"png",output);
            byte[] bytes=output.toByteArray();
            var file=new MediaRecord();file.setMediaType("image/png");file.setByteSize(bytes.length);
            file.setSha256(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)));
            var media=mock(MediaService.class);
            when(media.find("one")).thenReturn(file);when(media.resource(file)).thenReturn(new ByteArrayResource(bytes));
            var state=JsonParser.parseString("{\"assets\":[{\"id\":\"a\",\"projectId\":\"p\",\"fileRef\":\"/api/v1/files/one\"}]}").getAsJsonObject();
            var quality=new MediaQualityService(media,"ffprobe","ffmpeg");
            var report=quality.inspect(state,"p","a");
            assertTrue(report.get("scanComplete").getAsBoolean());
            assertEquals(expected,report.getAsJsonObject("picture").get("flag").getAsString());
            var frame=quality.frame(state,"p","a",0);
            assertEquals(file.getSha256(),frame.get("sha256").getAsString());
            assertTrue(java.util.Base64.getDecoder().decode(frame.get("jpeg").getAsString()).length>20);
        }
    }

    @Test void windowsSpeechVariantsKeepTraditionalTranscriptAndMatchScript(){
        assumeTrue(System.getProperty("os.name").startsWith("Windows"));
        var report=JsonParser.parseString("{\"speechSegments\":[{\"text\":\"記住別惹事\"}]}").getAsJsonObject();
        MediaQualityService.attachScriptVariants(report,"记住别惹事");
        assertEquals("記住別惹事",report.getAsJsonArray("speechSegments").get(0).getAsJsonObject().get("text").getAsString());
        assertEquals("记住别惹事",MediaReview.normalized("記住別惹事",report));
        assertNotEquals(MediaReview.normalized("护",report),MediaReview.normalized("互",report));
    }

    private static boolean available(String name) throws InterruptedException {
        try {
            var version = new ProcessBuilder(name, "-version").redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            return version.waitFor(5, TimeUnit.SECONDS) && version.exitValue() == 0;
        } catch (IOException ignored) {
            return false;
        }
    }
}
