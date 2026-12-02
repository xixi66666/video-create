package cn.creator.workbench.service;

import com.google.gson.*;
import java.io.IOException;
import java.nio.file.*;
import java.util.regex.Pattern;

/** 从本机配置取得离线识别模型，只向媒体报告写入识别片段。 */
final class LocalTranscript {
    private LocalTranscript() {}

    static Path configuredModel() throws IOException {
        Path base=Path.of("").toAbsolutePath().normalize();
        Path config=base.resolve("model.local");
        if(!Files.isRegularFile(config) && base.getFileName().toString().equals("backend"))config=base.resolveSibling("model.local");
        if(!Files.isRegularFile(config))return null;
        var settings=JsonParser.parseString(Files.readString(config)).getAsJsonObject().getAsJsonObject("mediaQuality");
        if(settings==null||!settings.has("asr"))return null;
        var entry=settings.getAsJsonObject("asr").get("modelFile");
        if(entry==null||!entry.isJsonPrimitive()||!entry.getAsJsonPrimitive().isString()||entry.getAsString().isBlank())throw new IOException("离线识别权重配置无效");
        String path=entry.getAsString();
        Path model=config.getParent().resolve(path).normalize();
        if(!Files.isRegularFile(model)||!model.getFileName().toString().matches("[A-Za-z0-9_.-]+"))throw new IOException("离线识别权重不可用");
        return model;
    }

    private static final Pattern CUE=Pattern.compile("(?m)^(\\d{2}:\\d{2}:\\d{2},\\d{3}) --> (\\d{2}:\\d{2}:\\d{2},\\d{3})\\R([^\\r\\n]+)");
    private static double seconds(String t){
        return Integer.parseInt(t.substring(0,2))*3600+Integer.parseInt(t.substring(3,5))*60+
                Integer.parseInt(t.substring(6,8))+Integer.parseInt(t.substring(9))/1000.0;
    }

    static void fromSrt(String srt,double duration,JsonObject report){
        var words=new JsonArray();
        var phrases=new JsonArray();
        var matches=CUE.matcher(srt);
        double start=0,end=0;
        var text=new StringBuilder();
        while(matches.find()){
            double a=seconds(matches.group(1)),b=Math.min(duration,seconds(matches.group(2)));
            String part=matches.group(3).trim();
            if(a>=b||part.isBlank())continue;
            if(text.isEmpty())start=a;
            end=b;
            words.add(segment(a,b,part));text.append(part);
            if(part.matches(".*[。！？.!?]$")||text.length()>=60){
                phrases.add(segment(start,end,text.toString()));text.setLength(0);
            }
        }
        if(!text.isEmpty())phrases.add(segment(start,end,text.toString()));
        report.add("speechWords",words);report.add("speechSegments",phrases);
        report.addProperty("speechStatus",words.isEmpty()?"NO_SPEECH":"TRANSCRIBED");
    }
    private static JsonObject segment(double start,double end,String text){
        var result=new JsonObject();
        result.addProperty("startSeconds",start);result.addProperty("endSeconds",end);result.addProperty("text",text);
        return result;
    }
}
