package cn.creator.workbench.service;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class VideoPostToolsTest {
    @TempDir Path temp;

    private VideoPostTools tools(String configJson, String video2x, String facefusion) throws Exception {
        Path config = temp.resolve("model.local");
        if (configJson != null) Files.writeString(config, configJson);
        return new VideoPostTools(new VideoPostConfig(config.toString()), "ffmpeg", "ffprobe",
                video2x, facefusion, 30, 30);
    }

    private static final String ENABLED_CONFIG = """
            {"videoPost":{"enabled":true,
              "video2x":{"enabled":true,"executable":"C:/secret-tools/video2x.exe",
                "realesrganModels":["realesrgan-plus"],"rifeModels":["rife-v4.6"]},
              "facefusion":{"enabled":true,"executable":"C:/secret-tools/facefusion.exe",
                "lipSyncerModels":["edtalk_256"],"executionProviders":["directml"]}}}
            """;

    @Test
    void optionalToolsDefaultOffFromModelLocalAndDoNotLeakPaths() throws Exception {
        var missing = tools(null, "C:/missing-secret/video2x.exe", "C:/missing-secret/facefusion.exe");
        var readiness = missing.readiness();
        var video2x = readiness.getAsJsonObject("video2x");
        assertFalse(video2x.get("enabled").getAsBoolean());
        assertFalse(video2x.get("available").getAsBoolean());
        assertTrue(video2x.get("message").getAsString().contains("默认关闭"));
        var face = readiness.getAsJsonObject("facefusion");
        assertFalse(face.get("enabled").getAsBoolean());
        assertFalse(face.get("available").getAsBoolean());
        assertTrue(face.get("message").getAsString().contains("默认关闭"));
        assertFalse(readiness.toString().contains("missing-secret"));
        assertFalse(readiness.toString().contains("\"executable\""));
        assertTrue(face.get("requiresRealTest").getAsBoolean());

        var missingVideo2x = assertThrows(BusinessException.class, missing::realesrgan);
        assertEquals(503, missingVideo2x.getStatus());
        assertTrue(missingVideo2x.getMessage().contains("Video2X"));
        assertFalse(missingVideo2x.getMessage().contains("missing-secret"));
        var missingFace = assertThrows(BusinessException.class, missing::facefusion);
        assertEquals(503, missingFace.getStatus());
        assertTrue(missingFace.getMessage().contains("FaceFusion"));
        assertFalse(missingFace.getMessage().contains("missing-secret"));
        assertEquals(24, readiness.get("defaultFps").getAsInt());
        assertEquals(50L * 1024 * 1024, readiness.get("maxOutputBytes").getAsLong());
    }

    @Test
    void enabledButMissingExecutableOrWhitelistIsNotReadyAndConfiguredPathIsRedacted() throws Exception {
        var tools = tools(ENABLED_CONFIG, "C:/missing-secret/video2x.exe", "C:/missing-secret/facefusion.exe");
        var readiness = tools.readiness();
        var video2x = readiness.getAsJsonObject("video2x");
        assertTrue(video2x.get("enabled").getAsBoolean());
        assertFalse(video2x.get("available").getAsBoolean());
        assertFalse(video2x.getAsJsonObject("realesrgan").get("available").getAsBoolean());
        assertFalse(video2x.getAsJsonObject("rife").get("available").getAsBoolean());
        assertTrue(video2x.get("message").getAsString().contains("未找到本机 Video2X 可执行文件"));
        var face = readiness.getAsJsonObject("facefusion");
        assertTrue(face.get("enabled").getAsBoolean());
        assertFalse(face.get("available").getAsBoolean());
        assertTrue(face.get("message").getAsString().contains("未找到本机 FaceFusion 可执行文件"));
        assertEquals("lip_syncer", face.get("processor").getAsString());
        assertEquals("directml", face.get("executionProvider").getAsString());
        String json = readiness.toString();
        assertFalse(json.contains("secret-tools"));
        assertFalse(json.contains("missing-secret"));
        assertFalse(json.contains("\"executable\""));
        var error = assertThrows(BusinessException.class, tools::rife);
        assertEquals(503, error.getStatus());
        assertTrue(error.getMessage().contains("Video2X"));
        assertFalse(error.getMessage().contains("secret-tools"));
        assertFalse(error.getMessage().contains("missing-secret"));

        String badWhitelist = """
                {"videoPost":{"enabled":true,
                  "video2x":{"enabled":true,"executable":"ffmpeg","realesrganModels":[],"rifeModels":["rife-v4.6"]},
                  "facefusion":{"enabled":true,"executable":"ffmpeg","lipSyncerModels":["../evil"],"executionProviders":["cpu"]}}}
                """;
        var invalid = tools(badWhitelist, "ffmpeg", "ffmpeg").readiness();
        assertFalse(invalid.getAsJsonObject("video2x").get("available").getAsBoolean());
        assertTrue(invalid.getAsJsonObject("video2x").get("message").getAsString().contains("白名单"));
        assertFalse(invalid.getAsJsonObject("facefusion").get("available").getAsBoolean());
        assertTrue(invalid.getAsJsonObject("facefusion").get("message").getAsString().contains("directml"));
    }

    @Test
    void cliArgumentsUseVideo2xMultiplierFaceFusionShortFlagsAndRestrictedDemuxers() throws Exception {
        String enabledWithFfmpeg = ENABLED_CONFIG
                .replace("C:/secret-tools/video2x.exe", "ffmpeg")
                .replace("C:/secret-tools/facefusion.exe", "ffmpeg");
        var tools = tools(enabledWithFfmpeg, "ffmpeg", "ffmpeg");
        var readiness = tools.readiness();
        assertTrue(readiness.getAsJsonObject("video2x").getAsJsonObject("realesrgan").get("available").getAsBoolean());
        assertEquals("realesrgan-plus", readiness.getAsJsonObject("video2x").getAsJsonObject("realesrgan").get("selectedModel").getAsString());
        assertEquals("rife-v4.6", readiness.getAsJsonObject("video2x").getAsJsonObject("rife").get("selectedModel").getAsString());
        assertTrue(readiness.getAsJsonObject("facefusion").get("available").getAsBoolean());
        assertEquals("edtalk_256", readiness.getAsJsonObject("facefusion").get("selectedModel").getAsString());
        assertFalse(readiness.toString().contains("\"executable\""));

        var renderer = new VideoPostRenderer(tools);
        List<String> rife = renderer.rifeArgs(Path.of("in.mp4"), Path.of("out.mp4"), "rife-v4.6");
        assertTrue(rife.containsAll(List.of("-p", "rife", "--rife-model", "rife-v4.6", "-m", "2")));
        assertFalse(rife.contains("-s"), "RIFE 6.x 倍率必须使用 -m/--frame-rate-mul，不能使用缩放 -s");
        assertEquals("2", rife.get(rife.indexOf("-m") + 1));

        List<String> esrgan = renderer.realesrganArgs(Path.of("in.mp4"), Path.of("out.mp4"), "realesrgan-plus");
        assertTrue(esrgan.containsAll(List.of("-p", "realesrgan", "--realesrgan-model", "realesrgan-plus", "-s", "4")));

        List<String> face = renderer.faceFusionArgs(Path.of("audio.wav"), Path.of("video.mp4"), Path.of("face.mp4"),
                "edtalk_256", "directml");
        assertEquals("headless-run", face.get(0));
        assertTrue(face.containsAll(List.of("-s", "audio.wav", "-t", "video.mp4", "-o", "face.mp4",
                "--processors", "lip_syncer", "--lip-syncer-model", "edtalk_256",
                "--execution-providers", "directml")));
        assertFalse(face.contains("--source"));
        assertFalse(face.contains("--target"));
        assertFalse(face.contains("--output"));

        List<String> probe = renderer.probeArgs(Path.of("input.wav"));
        assertTrue(probe.containsAll(List.of("-protocol_whitelist", "file")));
        assertTrue(probe.contains("-format_whitelist"));
        String probeFormats = probe.get(probe.indexOf("-format_whitelist") + 1);
        assertFalse(probeFormats.contains("concat"));
        assertFalse(probeFormats.contains("http"));
        assertFalse(probeFormats.contains("hls"));

        List<String> trim = renderer.trimArgs(Path.of("in.mp4"), Path.of("out.mp4"), 100, 1100);
        assertTrue(trim.containsAll(List.of("-protocol_whitelist", "file")));
        assertTrue(trim.contains("-format_whitelist"));
        assertEquals(VideoPostTools.FFMPEG_VIDEO_FORMATS, trim.get(trim.indexOf("-format_whitelist") + 1));

        List<String> compose = renderer.composeArgs(
                List.of(Path.of("clip1.mp4"), Path.of("clip2.mp4")),
                List.of(new VideoPostRenderer.AudioInput(Path.of("line.wav"), 100)),
                Path.of("output.mp4"), 360, 640, 24, 2000, false);
        assertEquals(3, compose.stream().filter("-format_whitelist"::equals).count());
        assertEquals(3, compose.stream().filter("-protocol_whitelist"::equals).count());
        assertEquals(3, compose.stream().filter("file"::equals).count());
    }

    @Test
    void errorOutputRedactsLocalPathsButKeepsUsefulNumbers() {
        String raw = "Error opening 'C:\\\\Users\\\\secret\\\\clip.mp4' and \\\\server\\share\\a.wav or /home/user/a.wav at 48/1 ffmpeg -i C:/tmp/x";
        String clean = VideoPostTools.sanitize(raw);
        assertFalse(clean.contains("Users"));
        assertFalse(clean.contains("secret"));
        assertFalse(clean.contains("server"));
        assertFalse(clean.contains("/home/user"));
        assertFalse(clean.contains("C:/tmp"));
        assertFalse(clean.contains("C:\\\\"));
        assertTrue(clean.contains("48/1"));
        assertEquals("<本机路径>", VideoPostTools.sanitize("C:\\Users\\secret\\a.mp4"));
    }

    @Test
    void fixedFilterOnlyUsesGeneratedNumericParametersAndSeparatesSilentAudio() throws Exception {
        var tools = tools(ENABLED_CONFIG, "ffmpeg", "ffmpeg");
        var renderer = new VideoPostRenderer(tools);
        var audio = List.of(new VideoPostRenderer.AudioInput(Path.of("a.wav"), 100),
                new VideoPostRenderer.AudioInput(Path.of("b.wav"), 2100));
        String mixed = renderer.buildFilter(2, audio, 768, 432, 24, 4000, false);
        assertTrue(mixed.contains("[0:v]fps=24,scale=768:432:force_original_aspect_ratio=increase"));
        assertTrue(mixed.contains("concat=n=2:v=1:a=0[vout]"));
        assertTrue(mixed.contains("[2:a]aresample=48000"));
        assertTrue(mixed.contains("adelay=100:all=1[a0]"));
        assertTrue(mixed.contains("adelay=2100:all=1[a1]"));
        assertTrue(mixed.contains("amix=inputs=2:duration=longest:normalize=0"));
        assertTrue(mixed.contains("apad=whole_dur=4.000,atrim=duration=4.000"));
        String silent = renderer.buildFilter(2, List.of(), 360, 640, 48, 4000, true);
        assertTrue(silent.contains("fps=48,scale=360:640"));
        assertFalse(silent.contains("amix"));
        assertFalse(silent.contains("adelay"));
        String single = renderer.buildFilter(1, List.of(new VideoPostRenderer.AudioInput(Path.of("a.wav"), 0)),
                1080, 1920, 48, 2500, false);
        assertTrue(single.contains("[v0]null[vout]"));
        assertTrue(single.contains("apad=whole_dur=2.500"));
        assertFalse(single.contains("concat"));
    }
}
