package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.*;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** 对数据库中的素材原件做本机只读分析，原件经校验后才交给解码器。 */
@Service
public class MediaQualityService {
    private static final int MAX_SECONDS = 120;
    private static final Map<String, String> FORMATS = Map.ofEntries(
            Map.entry("video/mp4", "mov"), Map.entry("video/webm", "matroska"),
            Map.entry("audio/wav", "wav"), Map.entry("audio/x-wav", "wav"),
            Map.entry("audio/mpeg", "mp3"), Map.entry("audio/mp4", "mov"),
            Map.entry("audio/ogg", "ogg"), Map.entry("audio/flac", "flac"),
            Map.entry("image/png", "png_pipe"), Map.entry("image/jpeg", "jpeg_pipe"),
            Map.entry("image/webp", "webp_pipe"));
    private final MediaService media;
    private final String ffprobe;
    private final String ffmpeg;
    private final Semaphore slots = new Semaphore(1);

    public MediaQualityService(MediaService media,
            @Value("${workbench.ffprobe:${CREATOR_FFPROBE_PATH:ffprobe}}") String ffprobe,
            @Value("${workbench.ffmpeg:${CREATOR_FFMPEG_PATH:ffmpeg}}") String ffmpeg) {
        this.media = media;
        this.ffprobe = ffprobe;
        this.ffmpeg = ffmpeg;
    }

    public JsonObject inspect(JsonObject state, String projectId, String assetId) {
        return inspect(state,projectId,assetId,false);
    }

    public JsonObject inspect(JsonObject state, String projectId, String assetId, boolean transcribe) {
        var asset = projectAsset(state, projectId, assetId);
        var record = assetFile(asset);
        if (!FORMATS.containsKey(record.getMediaType())) throw new BusinessException(400, "请选择支持的图片、视频或音频原件");
        if (!slots.tryAcquire()) throw new BusinessException(409, "已有素材正在测量，请稍后重试");
        Path input = null;
        try {
            input = Files.createTempFile("creator-qa-", ".media");
            copyVerified(record,input);
            var report = probe(input, record.getMediaType());
            report.addProperty("mediaType",record.getMediaType());
            report.addProperty("assetId", assetId);
            report.addProperty("sha256", record.getSha256());
            report.addProperty("scanLimitSeconds", MAX_SECONDS);
            report.addProperty("method", "FFmpeg / ffprobe");
            report.addProperty("pictureScan", record.getMediaType().startsWith("video/"));
            if (record.getMediaType().startsWith("video/")) inspectVideo(input, record.getMediaType(), report);
            if (record.getMediaType().startsWith("image/")) inspectPicture(input,record.getMediaType(),report);
            if (transcribe && record.getMediaType().startsWith("audio/")){
                transcribe(input,record.getMediaType(),report);
                attachScriptVariants(report,asset.has("expectedScript")?asset.get("expectedScript").getAsString():"");
            }
            if (report.has("audio")) inspectAudio(input, record.getMediaType(), report);
            return report;
        } catch (IOException e) {
            throw new BusinessException(503, "无法读取质检临时文件");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        } finally {
            delete(input);
            slots.release();
        }
    }

    private void copyVerified(MediaRecord record,Path input) throws IOException, NoSuchAlgorithmException {
        var digest=MessageDigest.getInstance("SHA-256");
        try(var source=new DigestInputStream(media.resource(record).getInputStream(),digest);var dest=Files.newOutputStream(input)){
            if(source.transferTo(dest)!=record.getByteSize()||!record.getSha256().equals(HexFormat.of().formatHex(digest.digest())))
                throw new BusinessException(409,"原件读取校验失败");
        }
    }

    public JsonObject frame(JsonObject state,String projectId,String assetId,int atMs) {
        var record=assetFile(projectAsset(state,projectId,assetId));
        String mime=record.getMediaType();
        if(!FORMATS.containsKey(mime)||!(mime.startsWith("image/")||mime.startsWith("video/"))||
                atMs<0||atMs>86400000||(mime.startsWith("image/")&&atMs!=0))throw new BusinessException(400,"送审帧类型或时间无效");
        if(!slots.tryAcquire())throw new BusinessException(409,"已有原件正在测量，请稍后重试");
        Path input=null,out=null;
        try{
            input=Files.createTempFile("creator-qa-frame-",".media");
            out=Files.createTempFile("creator-qa-frame-",".jpg");
            copyVerified(record,input);
            run(ffmpeg,List.of("-v","error","-nostdin","-y","-protocol_whitelist","file","-f",FORMATS.get(mime),
                    "-ss",String.valueOf(atMs/1000.0),"-i",input.toString(),"-map","0:v:0","-frames:v","1",
                    "-vf","scale=640:640:force_original_aspect_ratio=decrease","-q:v","5","-threads","1",out.toString()));
            if(Files.size(out)==0||Files.size(out)>240000)throw new BusinessException(409,"此位置未取得可用帧，请调整时间");
            var frame=new JsonObject();
            frame.addProperty("assetId",assetId);frame.addProperty("atMs",atMs);frame.addProperty("sha256",record.getSha256());
            frame.addProperty("jpeg",Base64.getEncoder().encodeToString(Files.readAllBytes(out)));
            return frame;
        }catch(IOException|NoSuchAlgorithmException e){throw new BusinessException(503,"提取审查帧失败");}
        finally{delete(out);delete(input);slots.release();}
    }

    static JsonObject projectAsset(JsonObject state, String projectId, String assetId) {
        for (var raw : state.getAsJsonArray("assets")) {
            var item = raw.getAsJsonObject();
            if (new JsonPrimitive(assetId).equals(item.get("id")) && new JsonPrimitive(projectId).equals(item.get("projectId"))) return item;
        }
        throw new BusinessException(404, "找不到本作品的素材");
    }

    MediaRecord assetFile(JsonObject asset) {
        String ref = asset.get("fileRef").getAsString();
        if (!ref.matches("/api/v1/files/[A-Za-z0-9_-]{1,64}")) throw new BusinessException(400, "素材原件引用无效");
        return media.find(ref.substring(ref.lastIndexOf('/') + 1));
    }

    void requireVideoProbe() {
        run(ffprobe, List.of("-version"), Map.of(), null, 5);
    }

    long videoDurationMs(byte[] bytes) throws IOException {
        Path input = Files.createTempFile("creator-video-", ".mp4");
        try {
            Files.write(input, bytes);
            var report = probe(input, "video/mp4");
            double duration = seconds(report.getAsJsonObject("video"), "duration");
            if (duration <= 0 || duration > 86400) throw new BusinessException(409, "候选没有可验证的视频轨时长");
            return Math.round(duration * 1000);
        } finally {
            delete(input);
        }
    }

    private JsonObject probe(Path input, String type) {
        var raw = run(ffprobe, List.of("-v", "error", "-protocol_whitelist", "file", "-f", FORMATS.get(type),
                "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,duration,sample_rate,channels",
                "-of", "json", input.toString()));
        var probe = JsonParser.parseString(raw).getAsJsonObject();
        var report = new JsonObject();
        for (var entry : probe.getAsJsonArray("streams")) {
            var stream = entry.getAsJsonObject();
            String kind = stream.get("codec_type").getAsString();
            if ((kind.equals("audio") || kind.equals("video")) && !report.has(kind)) report.add(kind, stream);
        }
        double duration = seconds(probe.getAsJsonObject("format"), "duration");
        if (duration > 0) report.addProperty("durationSeconds", duration);
        if (type.startsWith("audio/") ? !report.has("audio") : !report.has("video")) {
            throw new BusinessException(409, "文件缺少匹配的音频或视频轨");
        }
        report.addProperty("scanComplete", duration > 0 && duration <= MAX_SECONDS);
        return report;
    }

    private void inspectVideo(Path input, String type, JsonObject report) {
        String output = scan(input, type, "0:v:0", "-vf",
                "scale=160:90:flags=area,freezedetect=n=0.002:d=0.5,blackdetect=d=0.5:pix_th=0.10,fps=12,tblend=all_mode=difference,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-");
        double end = Math.min(MAX_SECONDS, seconds(report.getAsJsonObject("video"), "duration"));
        if (end <= 0) end = Math.min(MAX_SECONDS, seconds(report, "durationSeconds"));
        boolean open = recordIntervals(report, "freeze", output, "freeze_start: *", "freeze_end: *", end);
        recordIntervals(report, "black", output, "black_start:", "black_end:", end);
        var time = Pattern.compile("pts_time:([0-9.]+)").matcher(output);
        var diff = Pattern.compile("lavfi\\.signalstats\\.YAVG=([0-9.]+)").matcher(output);
        var windows = new TreeMap<Integer, DoubleSummaryStatistics>();
        while (time.find() && diff.find()) {
            int bucket = (int) Double.parseDouble(time.group(1));
            windows.computeIfAbsent(bucket, ignored -> new DoubleSummaryStatistics()).accept(Double.parseDouble(diff.group(1)));
        }
        var evidence = new JsonArray();
        windows.forEach((start, stats) -> {
            var window = new JsonObject();
            window.addProperty("startSeconds", start);
            window.addProperty("meanLumaDifference", Math.round(stats.getAverage() * 1000) / 1000.0);
            evidence.add(window);
        });
        report.add("motionWindows", evidence);
        report.addProperty("freezeOpenEnded", open && end <= 0);
    }

    private void inspectPicture(Path input,String type,JsonObject report) {
        String output = scan(input,type,"0:v:0","-vf","scale=320:-2:out_range=tv,format=yuv420p,signalstats,metadata=mode=print:file=-");
        var picture = new JsonObject();
        for (var key : List.of("YMIN","YAVG","YMAX")) {
            var match = Pattern.compile("lavfi\\.signalstats\\."+key+"=([0-9.]+)").matcher(output);
            if (!match.find()) throw new BusinessException(409,"未能取得静帧亮度");
            picture.addProperty(key, Double.parseDouble(match.group(1)));
        }
        double min=picture.get("YMIN").getAsDouble(),max=picture.get("YMAX").getAsDouble();
        picture.addProperty("flag",max<=20?"BLACK":min>=230?"WHITE":max-min<8?"LOW_CONTRAST":"NONE");
        report.add("picture",picture);
        report.addProperty("pictureScan",true);
        report.addProperty("scanComplete",true);
    }

    static void attachScriptVariants(JsonObject report,String script){
        if(!System.getProperty("os.name").startsWith("Windows") || !report.has("speechSegments"))return;
        var characters=new StringBuilder(script);
        for(var raw:report.getAsJsonArray("speechSegments"))characters.append(raw.getAsJsonObject().get("text").getAsString());
        StringBuilder observed=new StringBuilder();
        characters.codePoints().filter(c->c>=0x3400&&c<=0x9fff).distinct().limit(6000).forEach(observed::appendCodePoint);
        if(observed.isEmpty())return;
        String command="$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.Strings]::StrConv($env:CREATOR_QA_CHARACTERS,[Microsoft.VisualBasic.VbStrConv]::SimplifiedChinese,2052)";
        String encoded=Base64.getEncoder().encodeToString(command.getBytes(java.nio.charset.StandardCharsets.UTF_16LE));
        String exe=Path.of(System.getenv("SystemRoot"),"System32","WindowsPowerShell","v1.0","powershell.exe").toString();
        try {
            String simple=run(exe,List.of("-NoProfile","-NonInteractive","-EncodedCommand",encoded),Map.of("CREATOR_QA_CHARACTERS",observed.toString())).strip();
            if(simple.length()!=observed.length())return;
            var folds=new JsonObject();
            for(int i=0;i<simple.length();i++)if(observed.charAt(i)!=simple.charAt(i))folds.addProperty(String.valueOf(observed.charAt(i)),String.valueOf(simple.charAt(i)));
            if(!folds.isEmpty())report.add("speechVariants",folds);
        }catch(BusinessException ignored){/* 字形转换不可用时保留原文，仍可逐句试听。 */}
    }

    private void transcribe(Path input,String type,JsonObject report) {
        Path wav=null;
        try {
            Path model=LocalTranscript.configuredModel();
            if(model!=null){
                String filter="whisper=model="+model.getFileName()+":language=zh:use_gpu=false:queue=15:max_len=2:destination=-:format=srt";
                String cues=run(ffmpeg,List.of("-hide_banner","-v","error","-nostdin","-protocol_whitelist","file","-f",FORMATS.get(type),
                        "-t",String.valueOf(MAX_SECONDS),"-i",input.toString(),"-map","0:a:0","-af",filter,"-f","null","-"),
                        Map.of(),model.getParent(),100);
                report.addProperty("speechEngine","本机 Whisper");
                LocalTranscript.fromSrt(cues,Math.min(MAX_SECONDS,seconds(report,"durationSeconds")),report);
                return;
            }
            if (!System.getProperty("os.name").startsWith("Windows")) throw new IOException("Windows required");
            report.addProperty("speechEngine","Windows 普通话");
            wav=Files.createTempFile("creator-qa-speech-",".wav");
            run(ffmpeg,List.of("-v","error","-nostdin","-y","-protocol_whitelist","file","-f",FORMATS.get(type),
                    "-i",input.toString(),"-map","0:a:0","-t",String.valueOf(MAX_SECONDS),"-ac","1","-ar","16000","-c:a","pcm_s16le",wav.toString()));
            String script;
            try(var stream=MediaQualityService.class.getResourceAsStream("/qa-transcribe.ps1")){
                if(stream==null) throw new IOException("Missing transcriber");
                script=new String(stream.readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
            }
            String encoded=Base64.getEncoder().encodeToString(script.getBytes(java.nio.charset.StandardCharsets.UTF_16LE));
            String exe=Path.of(System.getenv("SystemRoot"),"System32","WindowsPowerShell","v1.0","powershell.exe").toString();
            var output=run(exe,List.of("-NoLogo","-NoProfile","-NonInteractive","-EncodedCommand",encoded),Map.of("CREATOR_QA_TEMP_WAV",wav.toString()));
            var phrases=JsonParser.parseString(output.trim()).getAsJsonArray();
            report.add("speechSegments",phrases);
            report.addProperty("speechStatus",phrases.isEmpty()?"NO_SPEECH":"TRANSCRIBED");
        } catch (IOException | BusinessException | JsonParseException | IllegalStateException | InvalidPathException e) {
            report.addProperty("speechStatus","UNAVAILABLE");
        } finally { delete(wav); }
    }

    private void inspectAudio(Path input, String type, JsonObject report) {
        String output = scan(input, type, "0:a:0", "-af",
                "silencedetect=n=-45dB:d=0.45,loudnorm=print_format=json");
        double end = seconds(report.getAsJsonObject("audio"), "duration");
        if (end <= 0) end = seconds(report, "durationSeconds");
        recordIntervals(report, "silence", output, "silence_start: *", "silence_end: *", Math.min(MAX_SECONDS, end));
        var stats = Pattern.compile("\\{\\s*\"input_i\"[^{}]*}", Pattern.DOTALL).matcher(output);
        if (stats.find()) {
            var data = JsonParser.parseString(stats.group()).getAsJsonObject();
            for (var entry : Map.of("input_i", "integratedLufs", "input_tp", "truePeakDbtp").entrySet()) {
                if (data.has(entry.getKey())) {
                    try { double value = data.get(entry.getKey()).getAsDouble(); if (Double.isFinite(value)) report.addProperty(entry.getValue(), value); }
                    catch (NumberFormatException ignored) { /* 无声时 FFmpeg 返回 -inf。 */ }
                }
            }
        }
    }

    private String scan(Path input, String type, String stream, String filterFlag, String filter) {
        return run(ffmpeg, List.of("-hide_banner", "-nostdin", "-nostats", "-v", "info", "-xerror", "-threads", "2",
                "-protocol_whitelist", "file", "-f", FORMATS.get(type), "-t", Integer.toString(MAX_SECONDS), "-i", input.toString(), "-map", stream,
                "-t", Integer.toString(MAX_SECONDS), "-filter_threads", "2", filterFlag, filter, "-f", "null", "-"));
    }

    private static boolean recordIntervals(JsonObject report, String key, String text, String startKey, String endKey, double end) {
        var matches = Pattern.compile("(" + startKey + "|" + endKey + ")(-?[0-9]+(?:\\.[0-9]+)?)").matcher(text);
        var intervals = new JsonArray();
        double start = -1;
        while (matches.find()) {
            double value = Math.max(0, Double.parseDouble(matches.group(2)));
            if (matches.group(1).contains("_start")) start = value;
            else if (start >= 0) { addInterval(intervals, start, end > 0 ? Math.min(end, value) : value); start = -1; }
        }
        if (start >= 0 && end > start) addInterval(intervals, start, end);
        report.add(key, intervals);
        return start >= 0;
    }

    private static void addInterval(JsonArray intervals, double start, double end) {
        if (end <= start) return;
        var interval = new JsonObject();
        interval.addProperty("startSeconds", start);
        interval.addProperty("endSeconds", end);
        intervals.add(interval);
    }

    private static double seconds(JsonObject data, String key) {
        if (data == null || !data.has(key)) return 0;
        try { double value = data.get(key).getAsDouble(); return Double.isFinite(value) ? value : 0; }
        catch (NumberFormatException e) { return 0; }
    }

    private static String run(String executable, List<String> args) {
        return run(executable,args,Map.of());
    }

    private static String run(String executable,List<String> args, Map<String,String> environment) {
        return run(executable,args,environment,null,35);
    }

    private static String run(String executable,List<String> args, Map<String,String> environment,Path directory,int timeout) {
        Path output = null;
        Process process = null;
        try {
            output = Files.createTempFile("creator-qa-log-", ".txt");
            var command = new ArrayList<String>();
            command.add(executable);
            command.addAll(args);
            var builder = new ProcessBuilder(command).redirectErrorStream(true).redirectOutput(output.toFile());
            builder.environment().putAll(environment);
            if(directory!=null)builder.directory(directory.toFile());
            process = builder.start();
            process.getOutputStream().close();
            if (!process.waitFor(timeout, TimeUnit.SECONDS)) throw new BusinessException(503, "媒体测量超时，请截取较短的样片重试");
            if (process.exitValue() != 0 || Files.size(output) > 2_000_000) throw new BusinessException(409, "媒体格式无法解码或测量结果过大");
            return Files.readString(output);
        } catch (IOException e) {
            throw new BusinessException(503, "无法运行本机媒体工具，请检查 FFmpeg 与 ffprobe 配置");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(503, "媒体测量已中断");
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
            delete(output);
        }
    }

    private static void delete(Path file) {
        if (file != null) try { Files.deleteIfExists(file); } catch (IOException ignored) { /* 临时文件由系统回收。 */ }
    }
}
