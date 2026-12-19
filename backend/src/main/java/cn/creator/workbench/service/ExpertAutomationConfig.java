package cn.creator.workbench.service;

import com.google.gson.*;
import java.util.*;

final class ExpertAutomationConfig {
    static final String AUTO_PREFIX="run_auto_";
    private static final Set<String> FIELDS=Set.of("mode","paused","runMode","maxRuns");
    final String mode, runMode;
    final boolean paused;
    final int maxRuns;
    final boolean malformed;

    private ExpertAutomationConfig(String mode,boolean paused,String runMode,int maxRuns,boolean malformed){
        this.mode=mode;this.paused=paused;this.runMode=runMode;this.maxRuns=maxRuns;this.malformed=malformed;
    }

    boolean smart(){return !malformed&&"SMART".equals(mode);}
    static boolean isAutoId(String id){return id!=null&&id.startsWith(AUTO_PREFIX);}

    static ExpertAutomationConfig read(JsonObject project){
        if(project==null||!project.has("expertAutomation")||project.get("expertAutomation").isJsonNull()){
            return new ExpertAutomationConfig("MANUAL",true,"FIXTURE",10,false);
        }
        var value=project.get("expertAutomation");
        if(!value.isJsonObject())return malformed();
        var config=value.getAsJsonObject();
        if(!config.keySet().equals(FIELDS))return malformed();
        String mode=string(config,"mode");
        if(!"MANUAL".equals(mode)&&!"SMART".equals(mode))return malformed();
        JsonElement pausedValue=config.get("paused");
        if(pausedValue==null||!pausedValue.isJsonPrimitive()||!pausedValue.getAsJsonPrimitive().isBoolean())return malformed();
        boolean paused=pausedValue.getAsBoolean();
        String runMode=string(config,"runMode");
        if(!"FIXTURE".equals(runMode)&&!"LIVE".equals(runMode))return malformed();
        JsonElement maxValue=config.get("maxRuns");
        if(maxValue==null||!maxValue.isJsonPrimitive()||!maxValue.getAsJsonPrimitive().isNumber())return malformed();
        int maxRuns;
        try{
            maxRuns=maxValue.getAsBigDecimal().intValueExact();
        }catch(RuntimeException error){
            return malformed();
        }
        if(maxRuns<1||maxRuns>49)return malformed();
        return new ExpertAutomationConfig(mode,paused,runMode,maxRuns,false);
    }

    private static ExpertAutomationConfig malformed(){
        return new ExpertAutomationConfig("MANUAL",true,"FIXTURE",1,true);
    }

    private static String string(JsonObject object,String key){
        JsonElement value=object.get(key);
        return value!=null&&value.isJsonPrimitive()&&value.getAsJsonPrimitive().isString()?value.getAsString():"";
    }
}
