package cn.creator.workbench.service;

import cn.creator.workbench.persistence.AgentRunRecord;
import com.google.gson.*;
import java.util.*;

final class ExpertAutomationPlanner {
    private ExpertAutomationPlanner(){}

    static JsonArray consultants(JsonObject catalog,JsonObject node,String effectiveRole){
        var result=new JsonArray();
        if(catalog==null||node==null)return result;
        var valid=new HashSet<String>();
        for(var raw:catalog.getAsJsonArray("agents")){
            if(raw==null||!raw.isJsonObject())continue;
            String id=string(raw.getAsJsonObject(),"id");
            if(!id.isEmpty())valid.add(id);
        }
        String primary=effectiveRole;
        if(primary==null||primary.isBlank())primary=string(node,"agentRole");
        var policyValue=node.get("reviewPolicy");
        if(policyValue==null||!policyValue.isJsonObject())return result;
        var policy=policyValue.getAsJsonObject();
        int limit="HIGH".equals(string(policy,"risk"))?2:"STANDARD".equals(string(policy,"risk"))?1:0;
        if(limit==0)return result;
        var entries=policy.get("consultants");
        if(entries==null||!entries.isJsonArray())return result;
        var seen=new HashSet<String>();
        for(var raw:entries.getAsJsonArray()){
            if(result.size()>=limit)break;
            if(raw==null||!raw.isJsonObject())continue;
            String role=string(raw.getAsJsonObject(),"role");
            if(role.isEmpty()||role.equals(primary)||!valid.contains(role)||!seen.add(role))continue;
            result.add(role);
        }
        return result;
    }

    static String autoId(String projectId,String nodeId,String mode,String inputFingerprint){
        return ExpertAutomationConfig.AUTO_PREFIX+WorkspaceService.shaText(projectId+"|"+nodeId+"|"+mode+"|"+inputFingerprint);
    }

    static String runMode(AgentRunRecord run){
        if(run==null||run.getPayload()==null)return "";
        try{
            var value=JsonParser.parseString(run.getPayload());
            return value!=null&&value.isJsonObject()?string(value.getAsJsonObject(),"mode"):"";
        }catch(RuntimeException ignored){return "";}
    }

    static boolean hasConflictingRun(List<AgentRunRecord> runs,String nodeId,String mode){
        if(runs==null||nodeId==null||mode==null)return false;
        for(var run:runs){
            if(run==null||!nodeId.equals(run.getNodeId()))continue;
            boolean auto=ExpertAutomationConfig.isAutoId(run.getId());
            if(!auto&&run.getDeletedAt()!=null)continue;
            String runMode=runMode(run);
            if(runMode.isEmpty()){
                if(auto)return true;
                continue;
            }
            if(mode.equals(runMode))return true;
        }
        return false;
    }

    static String string(JsonObject object,String key){
        if(object==null)return "";
        JsonElement value=object.get(key);
        return value!=null&&value.isJsonPrimitive()&&value.getAsJsonPrimitive().isString()?value.getAsString():"";
    }
}
