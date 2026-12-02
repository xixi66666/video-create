package cn.creator.workbench.service;

import com.google.gson.*;
import java.time.Instant;
import java.util.*;

/** 人工签收只对同一原件和同一版制作依据有效。技术报告只接受服务端测量结果。 */
final class MediaReview {
    static final Set<String> NODES=Set.of("N28","N36","N37");
    private MediaReview() {}

    static void requireType(String node,String mime) {
        boolean accepted=switch(node) {
            case "N28" -> mime.startsWith("audio/");
            case "N36" -> mime.startsWith("image/") || mime.startsWith("video/");
            case "N37" -> mime.startsWith("video/");
            default -> false;
        };
        if (!accepted) throw new BusinessException(400,"原件类型与质检节点不符");
    }

    static JsonObject context(JsonObject project, JsonObject definition) {
        var key=new JsonObject();
        for(var raw:definition.getAsJsonArray("dependsOn")) {
            String id=raw.getAsString();
            var dep=project.getAsJsonObject("nodes").getAsJsonObject(id);
            var stamp=new JsonObject();
            for(String field:List.of("revision","status","visualInputRevision"))if(dep.has(field))stamp.add(field,dep.get(field));
            key.add(id,stamp);
        }
        if ("N37".equals(definition.get("id").getAsString()))
            key.addProperty("timeline",WorkspaceService.shaText(ReviewTimeline.from(project).toString()));
        if ("N28".equals(definition.get("id").getAsString()) && project.has("voiceCast"))
            key.addProperty("cast",WorkspaceService.shaText(project.get("voiceCast").toString()));
        return key;
    }

    static JsonObject measurement(JsonObject previous,JsonObject report,JsonObject context) {
        var review=new JsonObject();
        if (previous != null && report.equals(previous.get("report")) && context.equals(previous.get("context"))) return previous;
        review.add("context",context);
        review.add("report",report);
        review.addProperty("status","PENDING");
        review.addProperty("measuredAt",Instant.now().toString());
        return review;
    }

    static JsonObject decision(String node, JsonObject project, JsonObject review, JsonObject data) {
        var report=review.getAsJsonObject("report");
        if (!report.get("sha256").equals(data.get("sha256"))) throw conflict("原件版本变化，请重新测量");
        String status=field(data,"status",12);
        if (!Set.of("PENDING","CONFIRMED","REWORK").contains(status)) throw conflict("请选择有效的复核结果");
        String note=field(data,"note",4000);
        boolean confirmed=status.equals("CONFIRMED"), noMouth=yes(data,"noVisibleDialogue"),tail=yes(data,"tailReviewed");
        if (!status.equals("PENDING") && note.isBlank()) throw conflict("请写下实际复核位置和结果");
        if (confirmed && !yes(data,"checked")) throw conflict("请确认已实际看片或试听");
        if (confirmed && !report.get("scanComplete").getAsBoolean() && !tail) throw conflict("扫描未覆盖全片，请复核剩余部分并记录结果");
        JsonArray rows=new JsonArray();
        var supplied=data.get("lines");
        if(supplied==null || !supplied.isJsonArray() || supplied.getAsJsonArray().size()>1000) throw conflict("逐句记录格式无效");
        double duration=report.has("durationSeconds")?report.get("durationSeconds").getAsDouble():0;
        double lastStart=-1;
        for(var raw:supplied.getAsJsonArray()) {
            if(!raw.isJsonObject())throw conflict("逐句记录格式无效");
            var row=raw.getAsJsonObject();
            double start=number(row,"startSeconds"),end=number(row,"endSeconds");
            if(start<lastStart || end<=start || end>duration+0.002) throw conflict("逐句时间须按起点排序并落在原件内");
            lastStart=start;
            String expected=field(row,"expected",2000),heard=field(row,"heard",2000);
            if(confirmed && (expected.isBlank() || !yes(row,"checked")))throw conflict("请逐句填写台词并试听或核对口型");
            if(confirmed && node.equals("N28") && (heard.isBlank() || !normalized(expected,report).equals(normalized(heard,report))))throw conflict("稿音仍有差异，请复听修正实听转写或记录返工");
            var line=new JsonObject();
            line.addProperty("startSeconds",start);line.addProperty("endSeconds",end);
            line.addProperty("expected",expected);line.addProperty("heard",heard);line.addProperty("checked",yes(row,"checked"));
            rows.add(line);
        }
        if(confirmed && node.equals("N28") && rows.isEmpty())throw conflict("请至少完成一条稿音比对");
        if(node.equals("N37") && confirmed) {
            if(!rows.isEmpty() && !report.has("audio"))throw conflict("母版没有可供核对口型的最终音轨");
            if((rows.isEmpty() && !noMouth)||(!rows.isEmpty() && noMouth))throw conflict("请逐句核对可见对白，或明确记录全片无可见对白的原因");
            var plan=ReviewTimeline.from(project);
            if(!plan.get("sourceNode").getAsString().isEmpty()) {
                for(var raw:plan.getAsJsonArray("shots")) {
                    var shot=raw.getAsJsonObject();
                    if(shot.has("gaps") && !shot.getAsJsonArray("gaps").isEmpty()) throw conflict("采用表仍有画面缺口，请返回剪辑更新交接");
                    for(var segment:shot.getAsJsonArray("segments"))
                        if(!segment.getAsJsonObject().get("active").getAsBoolean())throw conflict("采用已撤销，请重新交接剪辑方案");
                }
            } else if(!yes(data,"externalCutReviewed")) throw conflict("没有剪辑交接，请对照外部剪辑记录逐镜复核并注明依据");
        }
        var result=review.deepCopy();
        result.addProperty("status",status);result.addProperty("note",note);result.add("lines",rows);
        result.addProperty("checked",yes(data,"checked"));result.addProperty("noVisibleDialogue",noMouth);
        result.addProperty("tailReviewed",tail);result.addProperty("externalCutReviewed",yes(data,"externalCutReviewed"));
        result.addProperty("referenceAssetId",field(data,"referenceAssetId",100));
        result.addProperty("reviewedAt",Instant.now().toString());
        return result;
    }

    static void matchOutput(String node,String text,JsonObject asset,JsonObject report){
        String raw=text.trim();
        if(!raw.startsWith("{")||!raw.endsWith("}"))return;
        JsonObject output;
        try{output=JsonParser.parseString(raw).getAsJsonObject();}catch(JsonParseException e){return;}
        String key=switch(node){case "N28"->"audioRef";case "N36"->"pictureRef";default->"fileRef";};
        var ref=output.get(key);
        if(ref!=null && !ref.equals(asset.get("fileRef")) && !ref.equals(asset.get("id")))
            throw conflict("结构化产物引用与签收原件不一致，请修改文件引用");
        if(node.equals("N37") && output.has("checksum") &&
                !field(output,"checksum",100).equalsIgnoreCase(report.get("sha256").getAsString()))
            throw conflict("母版校验值与签收原件不一致");
    }

    static String normalized(String value,JsonObject report){
        var text=normalized(value);
        var folds=report.getAsJsonObject("speechVariants");
        if(folds==null)return text;
        var canonical=new StringBuilder();
        text.codePoints().forEach(c->{String ch=Character.toString(c);canonical.append(folds.has(ch)?folds.get(ch).getAsString():ch);});
        return canonical.toString();
    }
    static String normalized(String value){return java.text.Normalizer.normalize(value,java.text.Normalizer.Form.NFKC)
            .replaceAll("[\\p{P}\\p{Z}\\s]+","").toLowerCase(Locale.ROOT);}
    static String field(JsonObject obj,String key,int limit){
        var e=obj.get(key);if(e==null)return "";
        if(!e.isJsonPrimitive()||!e.getAsJsonPrimitive().isString()||e.getAsString().length()>limit)throw conflict("字段格式无效 "+key);
        return e.getAsString().trim();
    }
    private static boolean yes(JsonObject obj,String key){
        var v=obj.get(key);return v!=null && v.isJsonPrimitive() && v.getAsJsonPrimitive().isBoolean() && v.getAsBoolean();
    }
    private static double number(JsonObject obj,String key){
        var value=obj.get(key);
        if(value==null||!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isNumber())throw conflict("请填写有效的秒数");
        double n=value.getAsDouble();
        if(!Double.isFinite(n)||n<0)throw conflict("秒数无效");
        return n;
    }
    static BusinessException conflict(String message){return new BusinessException(409,message);}
}
