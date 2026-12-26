package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

/** 受信任的本地工作流登记；业务节点不包含模型名或工作流节点号。 */
@Component
public class ComfyTemplates {
    private final Path registry;
    private final ComfyWorkflowConfig config;
    public ComfyTemplates(@Value("${workbench.comfy.templates:config/comfy-templates.json}") String path, ComfyWorkflowConfig config){registry=Path.of(path).toAbsolutePath().normalize();this.config=config;}
    public List<JsonObject> all(){
        try{
            if(!Files.isRegularFile(registry))return List.of();
            var root=JsonParser.parseString(Files.readString(registry,StandardCharsets.UTF_8)).getAsJsonObject();
            var result=new ArrayList<JsonObject>();for(var e:root.getAsJsonArray("templates"))result.add(e.getAsJsonObject());return result;
        }catch(Exception e){throw new BusinessException(503,"ComfyUI 工作流登记文件无效");}
    }
    public JsonObject find(String id){return all().stream().filter(t->id.equals(t.get("id").getAsString())).findFirst().orElseThrow(()->new BusinessException(400,"工作流模板不存在"));}
    public JsonObject workflow(JsonObject template){
        try{
            Path base=registry.getParent().toRealPath();Path relative=Path.of(template.get("workflowFile").getAsString());
            if(relative.isAbsolute())throw new IllegalArgumentException();
            Path path=base.resolve(relative).normalize().toRealPath();if(!path.startsWith(base)||!Files.isRegularFile(path)||Files.size(path)>1_000_000)throw new IllegalArgumentException();
            var workflow=JsonParser.parseString(Files.readString(path,StandardCharsets.UTF_8)).getAsJsonObject();
            if(workflow.isEmpty()||workflow.size()>100)throw new IllegalArgumentException();
            for(var field:List.of("promptBinding","seedBinding")){
                var binding=template.getAsJsonObject(field);String node=binding.get("nodeId").getAsString(),input=binding.get("inputName").getAsString();
                if(!workflow.has(node)||!workflow.getAsJsonObject(node).getAsJsonObject("inputs").has(input))throw new IllegalArgumentException();
            }
            if (template.has("durationBinding")) {
                var binding = template.getAsJsonObject("durationBinding");
                var inputs = workflow.getAsJsonObject(binding.get("nodeId").getAsString()).getAsJsonObject("inputs");
                if (!inputs.has(binding.get("inputName").getAsString()) || binding.get("fps").getAsInt() < 1 || binding.getAsJsonArray("frameOptions").isEmpty()) throw new IllegalArgumentException();
            }
            for (String kind : List.of("imageReference", "videoReference", "audioReference")) {
                if (!template.has(kind)) continue;
                var binding = template.getAsJsonObject(kind);
                if (!workflow.has(binding.get("nodeId").getAsString()) || workflow.has(binding.get("loaderId").getAsString())
                        || !binding.get("inputName").getAsString().matches("[a-zA-Z0-9_]+\\.[a-zA-Z0-9_]+")
                        || binding.has("max") && binding.get("max").getAsInt() < 1) throw new IllegalArgumentException();
            }
            if (template.has("guideBinding")) {
                var guide = template.getAsJsonObject("guideBinding");
                for (String field : List.of("nodeId", "vaeNodeId", "audioVaeNodeId", "guiderNodeId"))
                    if (!workflow.has(guide.get(field).getAsString())) throw new IllegalArgumentException();
                var guider = workflow.getAsJsonObject(guide.get("guiderNodeId").getAsString()).getAsJsonObject("inputs");
                if (!guider.has(guide.get("guiderInput").getAsString())
                        || guide.get("positiveOutputIndex").getAsInt() < 0 || guide.get("latentOutputIndex").getAsInt() < 0
                        || !guide.has("class") || guide.get("class").getAsString().isBlank()
                        || !guide.has("tailFrames") || guide.getAsJsonArray("tailFrames").isEmpty()) throw new IllegalArgumentException();
            }
            if (template.has("clipDeviceBinding")) {
                var binding = template.getAsJsonObject("clipDeviceBinding");
                if (binding == null || !binding.has("nodeId") || !binding.has("inputName") || !binding.has("configKey")
                        || !binding.get("nodeId").isJsonPrimitive() || !binding.get("nodeId").getAsJsonPrimitive().isString()
                        || !binding.get("inputName").isJsonPrimitive() || !binding.get("inputName").getAsJsonPrimitive().isString()
                        || !binding.get("configKey").isJsonPrimitive() || !binding.get("configKey").getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
                String nodeId = binding.get("nodeId").getAsString();
                String inputName = binding.get("inputName").getAsString();
                String configKey = binding.get("configKey").getAsString();
                if (!workflow.has(nodeId) || !inputName.matches("[a-zA-Z0-9_]+") || !ComfyWorkflowConfig.CONFIG_KEY.matcher(configKey).matches()) throw new IllegalArgumentException();
                var node = workflow.getAsJsonObject(nodeId);
                if (node == null || !node.has("inputs") || !node.get("inputs").isJsonObject()) throw new IllegalArgumentException();
                var inputs = node.getAsJsonObject("inputs");
                if (!inputs.has(inputName) || !inputs.get(inputName).isJsonPrimitive() || !inputs.get(inputName).getAsJsonPrimitive().isString()
                        || !ComfyWorkflowConfig.CLIP_DEVICES.contains(inputs.get(inputName).getAsString())) throw new IllegalArgumentException();
                String override = config.clipDeviceOverride(configKey);
                if (override != null) inputs.addProperty(inputName, override);
            }
            if(!template.has("outputNodeIds")||template.getAsJsonArray("outputNodeIds").isEmpty())throw new IllegalArgumentException();
            for(var id:template.getAsJsonArray("outputNodeIds"))if(!workflow.has(id.getAsString()))throw new IllegalArgumentException();
            return workflow;
        }catch(BusinessException e){throw e;}catch(Exception e){throw new BusinessException(503,"工作流模板路径或参数绑定无效");}
    }
    public void apply(JsonObject workflow,JsonObject template,String key,JsonElement value){var b=template.getAsJsonObject(key);workflow.getAsJsonObject(b.get("nodeId").getAsString()).getAsJsonObject("inputs").add(b.get("inputName").getAsString(),value);}

    void applyDuration(JsonObject graph, JsonObject template, long durationMs) {
        if (!template.has("durationBinding")) throw new BusinessException(400, "此模板未提供时长档位");
        var binding = template.getAsJsonObject("durationBinding");
        int fps = binding.get("fps").getAsInt();
        for (var option : binding.getAsJsonArray("frameOptions")) {
            int frames = option.getAsInt();
            if (Math.round(frames * 1000.0 / fps) < durationMs) continue;
            apply(graph, template, "durationBinding", option);
            return;
        }
        throw new BusinessException(409, "目标时长超过当前模板档位，请拆分镜头或选择较短的片段");
    }

    static int maxReferences(JsonObject template, String key, int fallback) {
        var binding = template.getAsJsonObject(key);
        return binding != null && binding.has("max") ? binding.get("max").getAsInt() : fallback;
    }

    static String slotInputName(JsonObject binding, int slot) {
        String base = binding.get("inputName").getAsString();
        return base.replaceFirst("_0$", "_" + slot);
    }

    void applyReference(JsonObject graph, JsonObject binding, String filename) {
        String loaderId = binding.get("loaderId").getAsString();
        var loader = new JsonObject();
        loader.add("class_type", binding.get("loaderClass"));
        var inputs = new JsonObject();
        inputs.addProperty(binding.get("loaderInput").getAsString(), filename);
        loader.add("inputs", inputs);
        graph.add(loaderId, loader);
        var link = new JsonArray();
        link.add(loaderId);
        link.add(0);
        graph.getAsJsonObject(binding.get("nodeId").getAsString()).getAsJsonObject("inputs").add(binding.get("inputName").getAsString(), link);
    }
}
