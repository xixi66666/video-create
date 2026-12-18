package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.*;
import com.google.gson.*;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.nio.charset.StandardCharsets;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class WorkflowEngineTest {
    private static final String LIBRARY = """
            {
              "schemaVersion": 1,
              "components": [
                {"id":"market.input","name":"行情输入","category":"财经","description":"导入行情","kind":"INPUT","nodeId":"N16","output":"行情 JSON","version":1},
                {"id":"market.indicators","name":"指标计算","category":"财经","description":"计算指标","kind":"PROGRAM","nodeId":"N17","output":"指标 JSON","version":1},
                {"id":"market.chart","name":"图表生成","category":"财经","description":"生成图表","kind":"PROGRAM","nodeId":"N24","output":"图表 JSON","version":1},
                {"id":"common.source","name":"来源材料","category":"通用","description":"来源材料","kind":"INPUT","nodeId":"N16","output":"材料","version":1},
                {"id":"common.review","name":"人工确认","category":"通用","description":"人工确认","kind":"REVIEW","nodeId":"N18","output":"确认记录","version":1},
                {"id":"common.role","name":"角色设定","category":"通用","description":"角色设定","kind":"INPUT","nodeId":"N19","output":"角色设定","version":1},
                {"id":"common.art","name":"场景美术","category":"通用","description":"场景美术","kind":"INPUT","nodeId":"N24","output":"美术规则","version":1},
                {"id":"common.test","name":"实测材料","category":"通用","description":"实测材料","kind":"INPUT","nodeId":"N17","output":"实测记录","version":1},
                {"id":"platform.douyin.hook","name":"抖音钩子","category":"平台","description":"抖音钩子","kind":"INPUT","nodeId":"N21","output":"钩子","version":1},
                {"id":"platform.xhs.notes","name":"小红书图文","category":"平台","description":"小红书图文","kind":"INPUT","nodeId":"N40","output":"图文要点","version":1},
                {"id":"finance.disclosure","name":"风险声明","category":"财经","description":"风险声明","kind":"REVIEW","nodeId":"N41","output":"声明记录","version":1},
                {"id":"test.input","name":"测试输入","category":"测试","description":"测试输入","kind":"INPUT","nodeId":"N08","output":"测试文本","version":1},
                {"id":"test.review","name":"测试审核","category":"测试","description":"测试审核","kind":"REVIEW","nodeId":"N08","output":"审核记录","version":1},
                {"id":"test.n02","name":"N02输入","category":"测试","description":"N02输入","kind":"INPUT","nodeId":"N02","output":"N02 输入文本","version":1},
                {"id":"node.n02","name":"N02 节点","category":"节点","description":"N02","kind":"NODE","nodeId":"N02","output":"N02 产物","version":1},
                {"id":"node.n08","name":"N08 节点","category":"节点","description":"N08","kind":"NODE","nodeId":"N08","output":"N08 产物","version":1},
                {"id":"node.n16","name":"N16 节点","category":"节点","description":"N16","kind":"NODE","nodeId":"N16","output":"N16 产物","version":1},
                {"id":"node.n17","name":"N17 节点","category":"节点","description":"N17","kind":"NODE","nodeId":"N17","output":"N17 产物","version":1},
                {"id":"node.n18","name":"N18 节点","category":"节点","description":"N18","kind":"NODE","nodeId":"N18","output":"N18 产物","version":1},
                {"id":"node.n21","name":"N21 节点","category":"节点","description":"N21","kind":"NODE","nodeId":"N21","output":"N21 产物","version":1},
                {"id":"node.n24","name":"N24 节点","category":"节点","description":"N24","kind":"NODE","nodeId":"N24","output":"N24 产物","version":1},
                {"id":"node.n28","name":"N28 节点","category":"节点","description":"N28","kind":"NODE","nodeId":"N28","output":"N28 产物","version":1},
                {"id":"node.n36","name":"N36 节点","category":"节点","description":"N36","kind":"NODE","nodeId":"N36","output":"N36 产物","version":1},
                {"id":"node.n40","name":"N40 节点","category":"节点","description":"N40","kind":"NODE","nodeId":"N40","output":"N40 产物","version":1},
                {"id":"node.n41","name":"N41 节点","category":"节点","description":"N41","kind":"NODE","nodeId":"N41","output":"N41 产物","version":1}
              ],
              "presets": [
                {
                  "id":"finance","name":"财经预设","description":"财经最小测试预设","version":1,"baseTemplate":"SCREENCAST",
                  "steps":[
                    {"id":"fin_input","componentId":"market.input","name":"导入行情","x":10,"y":10,"dependsOn":[],"condition":"ALWAYS","prompt":"导入虚构样本","source":"用户提供"},
                    {"id":"fin_indicators","componentId":"market.indicators","name":"计算指标","x":30,"y":10,"dependsOn":["fin_input"],"condition":"ALWAYS","period":5},
                    {"id":"fin_chart","componentId":"market.chart","name":"生成图表","x":50,"y":10,"dependsOn":["fin_indicators"],"condition":"ALWAYS"},
                    {"id":"fin_n16","componentId":"node.n16","name":"N16 资料","x":30,"y":30,"dependsOn":["fin_input"]}
                  ]
                }
              ]
            }
            """;

    private static final String SAMPLE_INPUT = "{\"source\":\"虚构测试样本\",\"symbol\":\"TEST\",\"rows\":[{\"date\":\"2026-01-01\",\"close\":10},{\"date\":\"2026-01-02\",\"close\":11},{\"date\":\"2026-01-03\",\"close\":12}]}";

    static class MemoryMapper implements WorkspaceMapper {
        String payload;
        long revision;
        boolean failUpdate;
        public WorkspaceRecord findWorkspace(String id) {
            if (payload == null) return null;
            WorkspaceRecord record = new WorkspaceRecord();
            record.setId(id); record.setPayload(payload); record.setRevision(revision);
            return record;
        }
        public int insertWorkspace(String id, String value) { payload = value; revision = 0; return 1; }
        public int updateWorkspace(String id, String value, long expectedRevision) {
            if (failUpdate || expectedRevision != revision) return 0;
            payload = value; revision++; return 1;
        }
        public int insertFile(MediaRecord record) { throw new UnsupportedOperationException(); }
        public MediaRecord findFile(String id) { return null; }
    }

    static class Fixture {
        final MemoryMapper mapper = new MemoryMapper();
        final WorkspaceService workspace;
        Fixture() throws Exception {
            JsonObject catalog;
            try (var input = new ClassPathResource("catalog.json").getInputStream()) {
                catalog = JsonParser.parseString(new String(input.readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
            }
            WorkflowEngine engine = new WorkflowEngine(catalog, JsonParser.parseString(LIBRARY).getAsJsonObject());
            workspace = new WorkspaceService(mapper, mock(VisualCandidateService.class), engine);
        }
        long version() { return workspace.load().get("version").getAsLong(); }
        JsonObject exec(String type, JsonObject payload) {
            return workspace.execute(new WorkspaceCommand(type, payload, version()));
        }
        JsonObject rejected(int status, String type, JsonObject payload) {
            BusinessException error = assertThrows(BusinessException.class, () -> exec(type, payload));
            assertEquals(status, error.getStatus(), error.getMessage());
            return payload;
        }
    }

    private static JsonObject object(String json) { return JsonParser.parseString(json).getAsJsonObject(); }

    private static JsonObject flow(String id, int version, String steps) {
        return object("{\"id\":\"" + id + "\",\"name\":\"测试流程\",\"description\":\"用于隔离测试\",\"version\":" + version + ",\"baseTemplate\":\"SCREENCAST\",\"steps\":[" + steps + "]}");
    }

    private static JsonObject savePayload(JsonObject flow) {
        JsonObject payload = new JsonObject(); payload.add("workflow", flow); return payload;
    }

    private static JsonObject createPayload(String id, String workflowId, Integer workflowVersion) {
        JsonObject payload = new JsonObject();
        payload.addProperty("id", id); payload.addProperty("title", "测试作品 " + id);
        if (workflowId != null) { payload.addProperty("workflowId", workflowId); payload.addProperty("workflowVersion", workflowVersion); }
        return payload;
    }

    private static JsonObject modelPayload(String id, String capability) {
        return object("{\"model\":{\"id\":\"" + id + "\",\"name\":\"测试模型" + id + "\",\"provider\":\"fixture\",\"protocol\":\"CHAT_COMPLETIONS_COMPATIBLE\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"remoteModelId\":\"remote-" + id + "\",\"credentialRef\":\"TEST_ONLY_KEY\",\"capabilities\":[\"" + capability + "\"],\"parameters\":{}}}");
    }

    private static JsonObject project(JsonObject state, String id) {
        for (JsonElement item : state.getAsJsonArray("projects")) {
            JsonObject project = item.getAsJsonObject();
            if (id.equals(project.get("id").getAsString())) return project;
        }
        throw new AssertionError("作品不存在：" + id);
    }

    private static JsonObject runStep(Fixture fixture, String projectId, String stepId, String text, Boolean confirmed) {
        JsonObject payload = new JsonObject();
        payload.addProperty("projectId", projectId); payload.addProperty("stepId", stepId);
        if (text != null) payload.addProperty("text", text);
        if (confirmed != null) payload.addProperty("confirmed", confirmed);
        return fixture.exec("RUN_WORKFLOW_STEP", payload);
    }

    private static JsonObject result(JsonObject state, String projectId, String stepId) {
        JsonObject project = project(state, projectId);
        return project.has("workflowResults") && project.getAsJsonObject("workflowResults").has(stepId)
                ? project.getAsJsonObject("workflowResults").getAsJsonObject(stepId) : null;
    }

    @Test void presetSnapshotVersioningAndCasAreEnforced() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject custom = flow("wf_demo", 0, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"输入材料\",\"x\":10,\"y\":20,\"dependsOn\":[],\"prompt\":\"写清来源\",\"source\":\"用户提供\"}");
            JsonObject saved = f.exec("SAVE_WORKFLOW", savePayload(custom));
            assertEquals(1, saved.getAsJsonArray("workflows").size());
            assertEquals(1, saved.getAsJsonArray("workflows").get(0).getAsJsonObject().get("version").getAsInt());
            assertTrue(saved.getAsJsonArray("workflows").get(0).getAsJsonObject().get("id").getAsString().equals("wf_demo"));

            JsonObject v2 = flow("wf_demo", 1, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"第二版\",\"x\":10,\"y\":20,\"dependsOn\":[]}");
            JsonObject second = f.exec("SAVE_WORKFLOW", savePayload(v2));
            assertEquals(2, second.getAsJsonArray("workflows").size());
            assertEquals("第二版", second.getAsJsonArray("workflows").get(1).getAsJsonObject().getAsJsonArray("steps").get(0).getAsJsonObject().get("name").getAsString());
            assertEquals("输入材料", second.getAsJsonArray("workflows").get(0).getAsJsonObject().getAsJsonArray("steps").get(0).getAsJsonObject().get("name").getAsString());

            f.rejected(409, "SAVE_WORKFLOW", savePayload(flow("wf_demo", 1, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"冲突\",\"x\":10,\"y\":20,\"dependsOn\":[]}")));
            f.rejected(409, "SAVE_WORKFLOW", savePayload(flow("wf_other", 1, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"新建冲突\",\"x\":10,\"y\":20,\"dependsOn\":[]}")));
            f.rejected(400, "SAVE_WORKFLOW", savePayload(flow("finance", 1, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"覆盖预设\",\"x\":10,\"y\":20,\"dependsOn\":[]}")));
            f.rejected(400, "SAVE_WORKFLOW", savePayload(flow("bad_id", 0, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"非自建\",\"x\":10,\"y\":20,\"dependsOn\":[]}")));

            JsonObject created = f.exec("CREATE_PROJECT", createPayload("p_finance", "finance", 1));
            JsonObject p = project(created, "p_finance");
            assertEquals("SCREENCAST", p.get("template").getAsString());
            assertEquals("finance", p.getAsJsonObject("workflow").get("id").getAsString());
            assertTrue(p.has("workflowResults"));
            f.exec("CREATE_PROJECT", createPayload("p_finance2", "finance", 1));
            JsonObject afterRun = runStep(f, "p_finance", "fin_input", SAMPLE_INPUT, null);
            assertEquals("COMPLETED", result(afterRun, "p_finance", "fin_input").get("status").getAsString());
            assertNull(result(afterRun, "p_finance2", "fin_input"), "预设快照必须深拷贝，互不影响");

            JsonObject customProject = f.exec("CREATE_PROJECT", createPayload("p_custom", "wf_demo", 1));
            assertEquals("wf_demo", project(customProject, "p_custom").getAsJsonObject("workflow").get("id").getAsString());
            f.rejected(400, "CREATE_PROJECT", createPayload("p_bad_version", "wf_demo", 99));
            JsonObject forged = createPayload("p_forged", "finance", 1);
            forged.add("workflow", flow("finance", 1, "{\"id\":\"x\",\"componentId\":\"test.input\",\"name\":\"伪造\",\"x\":1,\"y\":1,\"dependsOn\":[]}"));
            f.rejected(400, "CREATE_PROJECT", forged);
            JsonObject mismatch = createPayload("p_mismatch", "finance", 1);
            mismatch.addProperty("template", "AI_STORY");
            f.rejected(400, "CREATE_PROJECT", mismatch);

            JsonObject old = f.exec("CREATE_PROJECT", createPayload("p_old", null, null));
            assertFalse(project(old, "p_old").has("workflow"));
            JsonObject oldRun = new JsonObject(); oldRun.addProperty("projectId", "p_old"); oldRun.addProperty("stepId", "fin_input");
            f.rejected(409, "RUN_WORKFLOW_STEP", oldRun);

            BusinessException stale = assertThrows(BusinessException.class, () -> f.workspace.execute(new WorkspaceCommand("SAVE_WORKFLOW", savePayload(flow("wf_demo", 2, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"过期\",\"x\":1,\"y\":1,\"dependsOn\":[]}")), f.version() + 5)));
            assertEquals(409, stale.getStatus());
            f.mapper.failUpdate = true;
            f.rejected(409, "SAVE_WORKFLOW", savePayload(flow("wf_demo", 2, "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"CAS失败\",\"x\":1,\"y\":1,\"dependsOn\":[]}")));
            f.mapper.failUpdate = false;
        });
    }

    @Test void maliciousDefinitionsAndRoleModelOverridesAreRejected() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            f.exec("SAVE_MODEL", modelPayload("m_text", "TEXT_REASONING"));
            f.exec("SAVE_MODEL", modelPayload("m_image", "IMAGE_GENERATION"));
            List<JsonObject> invalid = new ArrayList<>();
            invalid.add(object("{\"id\":\"wf_x\",\"name\":\"测试\",\"description\":\"说明\",\"version\":0,\"baseTemplate\":\"SCREENCAST\",\"steps\":[{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]}],\"extra\":1}"));
            invalid.add(object("{\"id\":\"wf_x\",\"name\":\"测试\",\"description\":\"说明\",\"version\":0,\"baseTemplate\":\"SCREENCAST\",\"steps\":[{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[],\"extra\":1}]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"constructor\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"重复\",\"x\":2,\"y\":2,\"dependsOn\":[]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":-1,\"y\":1,\"dependsOn\":[]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"unknown.comp\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[\"b\",\"b\"]},{\"id\":\"b\",\"componentId\":\"test.input\",\"name\":\"输入二\",\"x\":2,\"y\":2,\"dependsOn\":[]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[\"a\"]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[\"missing\"]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"A\",\"x\":1,\"y\":1,\"dependsOn\":[\"b\"]},{\"id\":\"b\",\"componentId\":\"test.input\",\"name\":\"B\",\"x\":2,\"y\":2,\"dependsOn\":[\"a\"]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"later\",\"componentId\":\"common.art\",\"name\":\"晚锚点\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"early\",\"componentId\":\"common.source\",\"name\":\"早锚点\",\"x\":2,\"y\":2,\"dependsOn\":[\"later\"]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"n\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"same\",\"componentId\":\"common.source\",\"name\":\"同锚点\",\"x\":2,\"y\":2,\"dependsOn\":[\"n\"]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"n\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":1,\"y\":1,\"dependsOn\":[\"other\"],\"condition\":\"DOUYIN\"},{\"id\":\"other\",\"componentId\":\"common.source\",\"name\":\"输入\",\"x\":2,\"y\":2,\"dependsOn\":[]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"common.source\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[],\"agentRole\":\"WRITER\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[],\"modelId\":\"m_text\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":1,\"y\":1,\"dependsOn\":[],\"agentRole\":\"NO_SUCH\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":1,\"y\":1,\"dependsOn\":[],\"modelId\":\"missing_model\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":1,\"y\":1,\"dependsOn\":[],\"modelId\":\"m_image\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"node.n17\",\"name\":\"N17\",\"x\":1,\"y\":1,\"dependsOn\":[],\"agentRole\":\"WRITER\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"node.n36\",\"name\":\"N36\",\"x\":1,\"y\":1,\"dependsOn\":[],\"agentRole\":\"WRITER\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"common.source\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"b\",\"componentId\":\"market.indicators\",\"name\":\"指标\",\"x\":2,\"y\":2,\"dependsOn\":[\"a\"]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"common.source\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"b\",\"componentId\":\"market.chart\",\"name\":\"图表\",\"x\":2,\"y\":2,\"dependsOn\":[\"a\"]}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"market.input\",\"name\":\"行情\",\"x\":1,\"y\":1,\"dependsOn\":[],\"condition\":\"ALWAYS\"},{\"id\":\"b\",\"componentId\":\"market.indicators\",\"name\":\"指标\",\"x\":2,\"y\":2,\"dependsOn\":[\"a\"],\"condition\":\"DOUYIN\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"market.input\",\"name\":\"行情\",\"x\":1,\"y\":1,\"dependsOn\":[],\"period\":5}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"market.input\",\"name\":\"行情\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"b\",\"componentId\":\"market.indicators\",\"name\":\"指标\",\"x\":2,\"y\":2,\"dependsOn\":[\"a\"],\"period\":1}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"market.input\",\"name\":\"行情\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"b\",\"componentId\":\"market.indicators\",\"name\":\"指标\",\"x\":2,\"y\":2,\"dependsOn\":[\"a\"]},{\"id\":\"c\",\"componentId\":\"market.chart\",\"name\":\"图表\",\"x\":3,\"y\":3,\"dependsOn\":[\"b\"],\"period\":5}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[],\"source\":\"api_key=ABCDEFGHIJKLMN\"}"));
            invalid.add(flow("wf_x", 0, "{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[],\"prompt\":\"" + "长".repeat(2001) + "\"}"));
            invalid.add(object("{\"id\":\"wf_x\",\"name\":\"测试\",\"description\":\"说明\",\"version\":0,\"baseTemplate\":\"NOPE\",\"steps\":[{\"id\":\"a\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]}]}"));
            for (JsonObject flow : invalid) {
                assertThrows(BusinessException.class, () -> f.exec("SAVE_WORKFLOW", savePayload(flow)), "应拒绝非法定义：" + flow);
            }
            JsonObject valid = flow("wf_valid", 0, "{\"id\":\"up\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]},{\"id\":\"n\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":2,\"y\":2,\"dependsOn\":[\"up\"],\"agentRole\":\"WRITER\",\"modelId\":\"m_text\"}");
            JsonObject saved = f.exec("SAVE_WORKFLOW", savePayload(valid));
            assertEquals(1, saved.getAsJsonArray("workflows").size());
            JsonObject created = f.exec("CREATE_PROJECT", createPayload("p_role", "wf_valid", 1));
            JsonObject project = project(created, "p_role");
            JsonObject node = JsonParser.parseString("{\"id\":\"N16\",\"agentRole\":\"FACT_CHECK\"}").getAsJsonObject();
            // 通过工作流引擎检查角色/模型覆盖；需要目录节点以获取原始角色。
            Fixture engineFixture = f;
            String role = engineFixture.workspace.workflowEffectiveRole(project, node);
            assertEquals("WRITER", role);
            JsonObject model = engineFixture.workspace.workflowWorkerModel(f.workspace.load(), project, node);
            assertEquals("m_text", model.get("id").getAsString());
        });
    }

    @Test void financeStepsExecuteOnServerAndRejectForgedInput() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            f.exec("CREATE_PROJECT", createPayload("p_fin", "finance", 1));
            JsonObject empty = new JsonObject(); empty.addProperty("projectId", "p_fin"); empty.addProperty("stepId", "fin_input"); empty.addProperty("text", "");
            f.rejected(400, "RUN_WORKFLOW_STEP", empty);
            JsonObject bad = new JsonObject(); bad.addProperty("projectId", "p_fin"); bad.addProperty("stepId", "fin_input"); bad.addProperty("text", "not json");
            f.rejected(400, "RUN_WORKFLOW_STEP", bad);

            JsonObject afterInput = runStep(f, "p_fin", "fin_input", SAMPLE_INPUT, null);
            JsonObject input = result(afterInput, "p_fin", "fin_input");
            assertEquals("COMPLETED", input.get("status").getAsString());
            assertEquals(1, input.get("revision").getAsInt());
            assertTrue(input.get("text").getAsString().contains("market.input"));
            assertTrue(input.get("text").getAsString().contains("snapshotSha256"));
            assertEquals(0, input.getAsJsonObject("dependencies").size());

            JsonObject forged = new JsonObject(); forged.addProperty("projectId", "p_fin"); forged.addProperty("stepId", "fin_indicators"); forged.addProperty("text", "{\"伪造\":true}");
            f.rejected(400, "RUN_WORKFLOW_STEP", forged);
            JsonObject afterIndicators = runStep(f, "p_fin", "fin_indicators", null, null);
            JsonObject indicators = result(afterIndicators, "p_fin", "fin_indicators");
            assertEquals("COMPLETED", indicators.get("status").getAsString());
            assertTrue(indicators.get("text").getAsString().contains("market.indicators"));
            assertEquals(1, indicators.getAsJsonObject("dependencies").get("fin_input").getAsInt());
            JsonObject afterChart = runStep(f, "p_fin", "fin_chart", null, null);
            JsonObject chart = result(afterChart, "p_fin", "fin_chart");
            assertEquals("COMPLETED", chart.get("status").getAsString());
            assertTrue(chart.get("text").getAsString().contains("market.chart"));
            assertEquals(1, chart.getAsJsonObject("dependencies").get("fin_indicators").getAsInt());

            JsonObject nodeRun = new JsonObject(); nodeRun.addProperty("projectId", "p_fin"); nodeRun.addProperty("stepId", "fin_n16"); nodeRun.addProperty("text", "伪造完成");
            f.rejected(409, "RUN_WORKFLOW_STEP", nodeRun);
            assertNull(result(f.workspace.load(), "p_fin", "fin_n16"), "NODE 步骤不能经 RUN 写入结果");
            JsonObject project = project(f.workspace.load(), "p_fin");
            assertEquals("NOT_STARTED", project.getAsJsonObject("nodes").getAsJsonObject("N16").get("status").getAsString());

            JsonObject pause = new JsonObject(); pause.addProperty("projectId", "p_fin"); pause.addProperty("status", "PAUSED");
            f.exec("SET_PROJECT_STATUS", pause);
            JsonObject pausedRun = new JsonObject(); pausedRun.addProperty("projectId", "p_fin"); pausedRun.addProperty("stepId", "fin_input"); pausedRun.addProperty("text", SAMPLE_INPUT);
            f.rejected(409, "RUN_WORKFLOW_STEP", pausedRun);

            // 审核步骤必须提交说明并明确确认。
            JsonObject reviewWorkflow = flow("wf_review", 0, "{\"id\":\"rv\",\"componentId\":\"test.review\",\"name\":\"人工审核\",\"x\":1,\"y\":1,\"dependsOn\":[]}");
            f.exec("SAVE_WORKFLOW", savePayload(reviewWorkflow));
            f.exec("CREATE_PROJECT", createPayload("p_review", "wf_review", 1));
            JsonObject noConfirm = new JsonObject(); noConfirm.addProperty("projectId", "p_review"); noConfirm.addProperty("stepId", "rv"); noConfirm.addProperty("text", "已核对");
            f.rejected(400, "RUN_WORKFLOW_STEP", noConfirm);
            JsonObject falseConfirm = noConfirm.deepCopy(); falseConfirm.addProperty("confirmed", false);
            f.rejected(400, "RUN_WORKFLOW_STEP", falseConfirm);
            JsonObject emptyText = new JsonObject(); emptyText.addProperty("projectId", "p_review"); emptyText.addProperty("stepId", "rv"); emptyText.addProperty("text", " "); emptyText.addProperty("confirmed", true);
            f.rejected(400, "RUN_WORKFLOW_STEP", emptyText);
            JsonObject reviewed = runStep(f, "p_review", "rv", "已核对来源与口径", true);
            assertEquals("COMPLETED", result(reviewed, "p_review", "rv").get("status").getAsString());
            JsonObject reviewCredential = new JsonObject(); reviewCredential.addProperty("projectId", "p_review"); reviewCredential.addProperty("stepId", "rv");
            reviewCredential.addProperty("text", "Bearer abcdefghijklmnopqrstuvwxyz"); reviewCredential.addProperty("confirmed", true);
            f.rejected(400, "RUN_WORKFLOW_STEP", reviewCredential);
            assertEquals("已核对来源与口径", result(f.workspace.load(), "p_review", "rv").get("text").getAsString(), "人工审核同样不得保存疑似凭据");

            // 跨项目步骤编号不能复用。
            JsonObject otherWorkflow = flow("wf_other", 0, "{\"id\":\"other\",\"componentId\":\"test.input\",\"name\":\"其他\",\"x\":1,\"y\":1,\"dependsOn\":[]}");
            f.exec("SAVE_WORKFLOW", savePayload(otherWorkflow));
            f.exec("CREATE_PROJECT", createPayload("p_other", "wf_other", 1));
            JsonObject cross = new JsonObject(); cross.addProperty("projectId", "p_review"); cross.addProperty("stepId", "other"); cross.addProperty("text", "跨项目");
            f.rejected(400, "RUN_WORKFLOW_STEP", cross);
        });
    }

    @Test void conditionalStepsRecordSkipAndReactivateOnPlatformChange() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject cond = flow("wf_cond", 0, "{\"id\":\"xhs\",\"componentId\":\"platform.xhs.notes\",\"name\":\"小红书补充\",\"x\":1,\"y\":1,\"dependsOn\":[],\"condition\":\"XIAOHONGSHU\"},{\"id\":\"dy\",\"componentId\":\"platform.douyin.hook\",\"name\":\"抖音钩子\",\"x\":2,\"y\":2,\"dependsOn\":[],\"condition\":\"DOUYIN\"}");
            f.exec("SAVE_WORKFLOW", savePayload(cond));
            JsonObject payload = createPayload("p_cond", "wf_cond", 1);
            payload.add("platforms", JsonParser.parseString("[\"DOUYIN\"]"));
            JsonObject created = f.exec("CREATE_PROJECT", payload);
            JsonObject xhs = result(created, "p_cond", "xhs");
            assertNotNull(xhs, "不适用条件须自动记录");
            assertEquals("SKIPPED", xhs.get("status").getAsString());
            assertTrue(xhs.get("reason").getAsString().contains("XIAOHONGSHU"));
            assertNull(result(created, "p_cond", "dy"));

            JsonObject project = project(created, "p_cond");
            // 通过工作台角色解析间接核对：该作品可正常加载并识别节点角色。
            assertEquals("PACKAGING", f.workspace.workflowEffectiveRole(project, JsonParser.parseString("{\"id\":\"N40\",\"agentRole\":\"PACKAGING\"}").getAsJsonObject()));
            JsonObject afterDy = runStep(f, "p_cond", "dy", "前三秒钩子", null);
            assertEquals("COMPLETED", result(afterDy, "p_cond", "dy").get("status").getAsString());
            JsonObject skippedRun = new JsonObject(); skippedRun.addProperty("projectId", "p_cond"); skippedRun.addProperty("stepId", "xhs"); skippedRun.addProperty("text", "不应生效");
            f.exec("RUN_WORKFLOW_STEP", skippedRun);
            JsonObject afterSkip = f.workspace.load();
            assertEquals("SKIPPED", result(afterSkip, "p_cond", "xhs").get("status").getAsString());
            assertTrue(result(afterSkip, "p_cond", "xhs").get("reason").getAsString().contains("XIAOHONGSHU"));

            JsonObject update = new JsonObject(); update.addProperty("projectId", "p_cond");
            update.add("platforms", JsonParser.parseString("[\"XIAOHONGSHU\"]"));
            JsonObject switched = f.exec("UPDATE_PROJECT", update);
            assertEquals("SKIPPED", result(switched, "p_cond", "dy").get("status").getAsString());
            assertEquals("NEEDS_REVALIDATION", result(switched, "p_cond", "xhs").get("status").getAsString());
            JsonObject afterXhs = runStep(f, "p_cond", "xhs", "图文要点与话题", null);
            assertEquals("COMPLETED", result(afterXhs, "p_cond", "xhs").get("status").getAsString());
        });
    }

    @Test void historyIsDeepCopiedSortedAndRepeatedInputDoesNotInvalidate() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject workflow = flow("wf_hist", 0,
                    "{\"id\":\"zeta\",\"componentId\":\"test.input\",\"name\":\"输入\",\"x\":1,\"y\":1,\"dependsOn\":[]},"
                            + "{\"id\":\"alpha\",\"componentId\":\"test.review\",\"name\":\"审核\",\"x\":2,\"y\":1,\"dependsOn\":[\"zeta\"]},"
                            + "{\"id\":\"xhs\",\"componentId\":\"platform.xhs.notes\",\"name\":\"小红书\",\"x\":3,\"y\":1,\"dependsOn\":[],\"condition\":\"XIAOHONGSHU\"}");
            f.exec("SAVE_WORKFLOW", savePayload(workflow));
            JsonObject create = createPayload("p_hist", "wf_hist", 1);
            create.add("platforms", JsonParser.parseString("[\"DOUYIN\"]"));
            JsonObject created = f.exec("CREATE_PROJECT", create);
            assertEquals("SKIPPED", result(created, "p_hist", "xhs").get("status").getAsString());
            assertTrue(project(created, "p_hist").getAsJsonObject("workflowHistory").keySet().isEmpty(), "首次自动记录不适用没有旧结果，不写历史");

            runStep(f, "p_hist", "zeta", "v1", null);
            JsonObject repeated = runStep(f, "p_hist", "zeta", "v1", null);
            JsonObject zeta = result(repeated, "p_hist", "zeta");
            assertEquals(1, zeta.get("revision").getAsInt(), "相同输入重复运行不推进结果版本");
            assertFalse(project(repeated, "p_hist").getAsJsonObject("workflowHistory").has("zeta"));

            runStep(f, "p_hist", "alpha", "审核1", true);
            JsonObject reviewed = result(f.workspace.load(), "p_hist", "alpha");
            assertEquals("COMPLETED", reviewed.get("status").getAsString());
            assertEquals(1, reviewed.getAsJsonObject("dependencies").get("zeta").getAsInt());

            JsonObject changed = runStep(f, "p_hist", "zeta", "v2", null);
            JsonObject project = project(changed, "p_hist");
            JsonObject history = project.getAsJsonObject("workflowHistory");
            assertEquals(List.of("alpha", "zeta"), new ArrayList<>(history.keySet()), "workflowHistory 键按 stepId 升序保存");
            JsonObject oldZeta = history.getAsJsonArray("zeta").get(0).getAsJsonObject();
            assertEquals("v1", oldZeta.get("text").getAsString());
            assertEquals(1, oldZeta.get("revision").getAsInt());
            assertEquals("COMPLETED", oldZeta.get("status").getAsString());
            JsonObject oldAlpha = history.getAsJsonArray("alpha").get(0).getAsJsonObject();
            assertEquals("审核1", oldAlpha.get("text").getAsString());
            assertEquals(1, oldAlpha.getAsJsonObject("dependencies").get("zeta").getAsInt());
            assertEquals("NEEDS_REVALIDATION", project.getAsJsonObject("workflowResults").getAsJsonObject("alpha").get("status").getAsString());
            assertEquals("审核1", project.getAsJsonObject("workflowResults").getAsJsonObject("alpha").get("text").getAsString(), "当前结果保留旧文本供历史查看");

            JsonObject rerun = runStep(f, "p_hist", "alpha", "审核2", true);
            JsonObject alpha = result(rerun, "p_hist", "alpha");
            assertEquals("COMPLETED", alpha.get("status").getAsString());
            assertEquals(2, alpha.get("revision").getAsInt());
            assertEquals(2, alpha.getAsJsonObject("dependencies").get("zeta").getAsInt());
            JsonArray alphaHistory = project(rerun, "p_hist").getAsJsonObject("workflowHistory").getAsJsonArray("alpha");
            assertEquals(2, alphaHistory.size(), "旧完成结果与过期状态都按覆盖前快照保留");
            assertEquals("COMPLETED", alphaHistory.get(0).getAsJsonObject().get("status").getAsString());
            assertEquals("NEEDS_REVALIDATION", alphaHistory.get(1).getAsJsonObject().get("status").getAsString());
            assertEquals("审核1", alphaHistory.get(0).getAsJsonObject().get("text").getAsString());
            runStep(f, "p_hist", "alpha", "审核2", true);
            JsonObject stable = f.workspace.load();
            assertEquals(2, result(stable, "p_hist", "alpha").get("revision").getAsInt());
            assertEquals(2, project(stable, "p_hist").getAsJsonObject("workflowHistory").getAsJsonArray("alpha").size(), "重复相同输入不追加历史");

            // 平台条件从不适用 → 适用 → 再次不适用，所有旧结果都应保留在历史中。
            JsonObject enable = new JsonObject(); enable.addProperty("projectId", "p_hist");
            enable.add("platforms", JsonParser.parseString("[\"DOUYIN\",\"XIAOHONGSHU\"]"));
            JsonObject afterEnable = f.exec("UPDATE_PROJECT", enable);
            assertEquals("NEEDS_REVALIDATION", result(afterEnable, "p_hist", "xhs").get("status").getAsString());
            JsonObject xhsDone = runStep(f, "p_hist", "xhs", "小红书正文", null);
            assertEquals("COMPLETED", result(xhsDone, "p_hist", "xhs").get("status").getAsString());
            JsonObject disable = new JsonObject(); disable.addProperty("projectId", "p_hist");
            disable.add("platforms", JsonParser.parseString("[\"DOUYIN\"]"));
            JsonObject afterDisable = f.exec("UPDATE_PROJECT", disable);
            JsonObject xhsResult = result(afterDisable, "p_hist", "xhs");
            assertEquals("SKIPPED", xhsResult.get("status").getAsString());
            assertEquals("小红书正文", xhsResult.get("text").getAsString(), "当前不适用结果保留正文供页面历史查看");
            JsonArray xhsHistory = project(afterDisable, "p_hist").getAsJsonObject("workflowHistory").getAsJsonArray("xhs");
            assertEquals(3, xhsHistory.size());
            assertEquals("SKIPPED", xhsHistory.get(0).getAsJsonObject().get("status").getAsString());
            assertEquals("NEEDS_REVALIDATION", xhsHistory.get(1).getAsJsonObject().get("status").getAsString());
            assertEquals("COMPLETED", xhsHistory.get(2).getAsJsonObject().get("status").getAsString());
            assertEquals("小红书正文", xhsHistory.get(2).getAsJsonObject().get("text").getAsString());
            assertEquals(List.of("alpha", "xhs", "zeta"), new ArrayList<>(project(afterDisable, "p_hist").getAsJsonObject("workflowHistory").keySet()));

            // Agent 上下文不得带入历史或不适用步骤的旧正文。
            JsonObject state = f.workspace.load();
            JsonObject p = project(state, "p_hist");
            JsonObject node = object("{\"id\":\"N40\",\"agentRole\":\"PACKAGING\"}");
            JsonObject context = f.workspace.workflowAgentInput(state, p, node);
            assertNotNull(context);
            assertFalse(context.toString().contains("workflowHistory"), "Agent 上下文不能包含历史结构");
            assertFalse(context.toString().contains("小红书正文"), "Agent 上下文不能包含不适用步骤的旧正文");
            assertTrue(context.toString().contains("当前作品未包含平台 XIAOHONGSHU"), "保留不适用原因供说明");
        });
    }

    @Test void reviewDependingOnEarlierNodeRecordsDependencyVersionAndInvalidates() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject workflow = flow("wf_node_review", 0,
                    "{\"id\":\"n16\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":1,\"y\":1,\"dependsOn\":[]},"
                            + "{\"id\":\"rv\",\"componentId\":\"common.review\",\"name\":\"前置节点审核\",\"x\":2,\"y\":1,\"dependsOn\":[\"n16\"],\"prompt\":\"核对 N16 证据\"}");
            JsonObject saved = f.exec("SAVE_WORKFLOW", savePayload(workflow));
            assertEquals(1, saved.getAsJsonArray("workflows").size(), "NODE → 更晚锚点的专业步骤必须合法");
            f.exec("CREATE_PROJECT", createPayload("p_node_review", "wf_node_review", 1));
            JsonObject missingPayload = new JsonObject();
            missingPayload.addProperty("projectId", "p_node_review"); missingPayload.addProperty("stepId", "rv");
            missingPayload.addProperty("text", "提前审核"); missingPayload.addProperty("confirmed", true);
            f.rejected(409, "RUN_WORKFLOW_STEP", missingPayload);

            JsonObject state = JsonParser.parseString(f.mapper.payload).getAsJsonObject();
            JsonObject n16 = project(state, "p_node_review").getAsJsonObject("nodes").getAsJsonObject("N16");
            n16.addProperty("status", "COMPLETED"); n16.addProperty("revision", 2);
            f.mapper.payload = state.toString();
            JsonObject noConfirm = new JsonObject();
            noConfirm.addProperty("projectId", "p_node_review"); noConfirm.addProperty("stepId", "rv");
            noConfirm.addProperty("text", "审核通过");
            f.rejected(400, "RUN_WORKFLOW_STEP", noConfirm);
            JsonObject first = runStep(f, "p_node_review", "rv", "审核通过", true);
            JsonObject rv = result(first, "p_node_review", "rv");
            assertEquals("COMPLETED", rv.get("status").getAsString());
            assertEquals(1, rv.get("revision").getAsInt());
            assertEquals(2, rv.getAsJsonObject("dependencies").get("n16").getAsInt(), "NODE 依赖版本取锚点固定节点当前 revision");
            JsonObject repeat = runStep(f, "p_node_review", "rv", "审核通过", true);
            assertEquals(1, result(repeat, "p_node_review", "rv").get("revision").getAsInt());
            JsonObject revised = runStep(f, "p_node_review", "rv", "审核修订", true);
            assertEquals(2, result(revised, "p_node_review", "rv").get("revision").getAsInt());
            JsonArray history = project(revised, "p_node_review").getAsJsonObject("workflowHistory").getAsJsonArray("rv");
            assertEquals("审核通过", history.get(0).getAsJsonObject().get("text").getAsString());
            assertEquals(2, history.get(0).getAsJsonObject().getAsJsonObject("dependencies").get("n16").getAsInt());

            JsonObject mutated = JsonParser.parseString(f.mapper.payload).getAsJsonObject();
            JsonObject changedNode = project(mutated, "p_node_review").getAsJsonObject("nodes").getAsJsonObject("N16");
            changedNode.addProperty("revision", 3);
            f.mapper.payload = mutated.toString();
            JsonObject touch = new JsonObject(); touch.addProperty("projectId", "p_node_review"); touch.addProperty("title", "触发协调");
            JsonObject afterTouch = f.exec("UPDATE_PROJECT", touch);
            assertEquals("NEEDS_REVALIDATION", result(afterTouch, "p_node_review", "rv").get("status").getAsString(), "锚点固定节点 revision 变化后审查结果失效");
            JsonArray historyAfter = project(afterTouch, "p_node_review").getAsJsonObject("workflowHistory").getAsJsonArray("rv");
            assertEquals(2, historyAfter.size());
            assertEquals("审核修订", historyAfter.get(1).getAsJsonObject().get("text").getAsString());
        });
    }

    @Test void transitiveInvalidationAndNodePropagationPreserveUnrelatedBranches() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject chain = flow("wf_chain", 0,
                    "{\"id\":\"a\",\"componentId\":\"common.source\",\"name\":\"来源\",\"x\":1,\"y\":1,\"dependsOn\":[]},"
                            + "{\"id\":\"n16\",\"componentId\":\"node.n16\",\"name\":\"N16\",\"x\":2,\"y\":1,\"dependsOn\":[\"a\"]},"
                            + "{\"id\":\"b\",\"componentId\":\"common.review\",\"name\":\"审核\",\"x\":3,\"y\":1,\"dependsOn\":[\"a\",\"n16\"]},"
                            + "{\"id\":\"c\",\"componentId\":\"common.role\",\"name\":\"下游\",\"x\":4,\"y\":1,\"dependsOn\":[\"b\"]},"
                            + "{\"id\":\"u\",\"componentId\":\"common.art\",\"name\":\"无关分支\",\"x\":5,\"y\":1,\"dependsOn\":[]}");
            f.exec("SAVE_WORKFLOW", savePayload(chain));
            f.exec("CREATE_PROJECT", createPayload("p_chain", "wf_chain", 1));
            f.exec("SET_PROJECT_STATUS", JsonParser.parseString("{\"projectId\":\"p_chain\",\"status\":\"ACTIVE\"}").getAsJsonObject());
            // 人工构造已完成状态，验证失效传播本身（不依赖真实外部服务）。
            JsonObject state = JsonParser.parseString(f.mapper.payload).getAsJsonObject();
            JsonObject project = project(state, "p_chain");
            JsonObject nodes = project.getAsJsonObject("nodes");
            nodes.getAsJsonObject("N16").addProperty("status", "COMPLETED"); nodes.getAsJsonObject("N16").addProperty("revision", 2);
            nodes.getAsJsonObject("N17").addProperty("status", "COMPLETED"); nodes.getAsJsonObject("N17").addProperty("revision", 3);
            nodes.getAsJsonObject("N17").add("dependencies", JsonParser.parseString("{\"N16\":2}").getAsJsonObject());
            nodes.getAsJsonObject("N24").addProperty("status", "COMPLETED"); nodes.getAsJsonObject("N24").addProperty("revision", 1);
            JsonObject results = project.getAsJsonObject("workflowResults");
            results.add("a", completed("v1", 1, "{}"));
            results.add("b", completed("b-old", 1, "{\"a\":1,\"n16\":2}"));
            results.add("c", completed("c-old", 1, "{\"b\":1}"));
            results.add("u", completed("u-old", 1, "{}"));
            f.mapper.payload = state.toString();
            JsonObject after = runStep(f, "p_chain", "a", "v2", null);
            JsonObject p = project(after, "p_chain");
            JsonObject ra = p.getAsJsonObject("workflowResults").getAsJsonObject("a");
            assertEquals("COMPLETED", ra.get("status").getAsString());
            assertEquals(2, ra.get("revision").getAsInt());
            assertEquals("v2", ra.get("text").getAsString());
            assertEquals("NEEDS_REVALIDATION", p.getAsJsonObject("workflowResults").getAsJsonObject("b").get("status").getAsString());
            assertEquals("b-old", p.getAsJsonObject("workflowResults").getAsJsonObject("b").get("text").getAsString(), "旧文本保留供历史查看");
            assertEquals("NEEDS_REVALIDATION", p.getAsJsonObject("workflowResults").getAsJsonObject("c").get("status").getAsString());
            assertEquals("c-old", p.getAsJsonObject("workflowResults").getAsJsonObject("c").get("text").getAsString());
            assertEquals("COMPLETED", p.getAsJsonObject("workflowResults").getAsJsonObject("u").get("status").getAsString());
            assertEquals("u-old", p.getAsJsonObject("workflowResults").getAsJsonObject("u").get("text").getAsString());
            assertEquals("NEEDS_REVALIDATION", p.getAsJsonObject("nodes").getAsJsonObject("N16").get("status").getAsString());
            assertEquals("NEEDS_REVALIDATION", p.getAsJsonObject("nodes").getAsJsonObject("N17").get("status").getAsString(), "经 catalog 依赖传播到固定节点");
            assertEquals("COMPLETED", p.getAsJsonObject("nodes").getAsJsonObject("N24").get("status").getAsString());
        });
    }

    private static JsonObject completed(String text, int revision, String dependencies) {
        JsonObject result = new JsonObject();
        result.addProperty("status", "COMPLETED"); result.addProperty("revision", revision);
        result.addProperty("text", text); result.addProperty("updatedAt", "2026-01-01T00:00:00Z");
        result.add("dependencies", JsonParser.parseString(dependencies).getAsJsonObject());
        return result;
    }

    @Test void agentRunInputIncludesWorkflowEvidenceAndRoleModelOverridesAffectFingerprint() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            f.exec("SAVE_MODEL", modelPayload("m1", "TEXT_REASONING"));
            f.exec("SAVE_MODEL", modelPayload("m2", "TEXT_REASONING"));
            JsonObject defaultModel = new JsonObject(); defaultModel.addProperty("scope", "GLOBAL"); defaultModel.addProperty("modelId", "m2");
            f.exec("SET_DEFAULT_MODEL", defaultModel);
            JsonObject agentFlow = flow("wf_agent", 0,
                    "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"来源输入\",\"x\":1,\"y\":1,\"dependsOn\":[],\"prompt\":\"来源制作要求\",\"source\":\"用户材料来源\"},"
                            + "{\"id\":\"node\",\"componentId\":\"node.n08\",\"name\":\"N08 节点\",\"x\":2,\"y\":1,\"dependsOn\":[\"src\"],\"agentRole\":\"WRITER\",\"modelId\":\"m1\",\"prompt\":\"写清真实例子\",\"source\":\"工作流节点来源\"}");
            f.exec("SAVE_WORKFLOW", savePayload(agentFlow));
            f.exec("CREATE_PROJECT", createPayload("p_agent", "wf_agent", 1));

            AgentRunMapper runMapper = mock(AgentRunMapper.class);
            Map<String, AgentRunRecord> runs = new HashMap<>();
            when(runMapper.find(anyString())).thenAnswer(call -> runs.get(call.getArgument(0, String.class)));
            doAnswer(call -> { AgentRunRecord record = call.getArgument(0); runs.put(record.getId(), record); return null; }).when(runMapper).insert(any());
            doAnswer(call -> { AgentRunRecord record = runs.get(call.getArgument(0, String.class)); if (record != null) record.setState(call.getArgument(1)); return null; }).when(runMapper).state(anyString(), anyString());
            AgentRuntimeClient runtime = mock(AgentRuntimeClient.class);
            PlatformTransactionManager tx = mock(PlatformTransactionManager.class);
            when(tx.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
            AgentRunService service = new AgentRunService(f.workspace, runMapper, runtime, tx, mock(MediaQualityService.class));

            JsonObject blockedRequest = new JsonObject();
            blockedRequest.addProperty("id", "run_workflow_blocked_1"); blockedRequest.addProperty("projectId", "p_agent");
            blockedRequest.addProperty("nodeId", "N08"); blockedRequest.addProperty("mode", "FIXTURE");
            assertEquals(409, assertThrows(BusinessException.class, () -> service.create(blockedRequest)).getStatus(), "同锚点专业步骤未完成时服务端必须阻塞");

            f.exec("RUN_WORKFLOW_STEP", JsonParser.parseString("{\"projectId\":\"p_agent\",\"stepId\":\"src\",\"text\":\"实测证据一\"}").getAsJsonObject());
            JsonObject request = new JsonObject();
            request.addProperty("id", "run_workflow_agent_123"); request.addProperty("projectId", "p_agent");
            request.addProperty("nodeId", "N08"); request.addProperty("mode", "FIXTURE");
            JsonObject summary = service.create(request);
            assertEquals("run_workflow_agent_123", summary.get("id").getAsString());
            AgentRunRecord record = runs.get("run_workflow_agent_123");
            assertNotNull(record);
            JsonObject payload = JsonParser.parseString(record.getPayload()).getAsJsonObject();
            assertEquals("WRITER", payload.getAsJsonObject("node").get("agentRole").getAsString());
            assertEquals("m1", payload.getAsJsonObject("models").getAsJsonObject("worker").get("id").getAsString(), "工作流模型覆盖应真正生效并优先于全局默认");
            JsonObject workflowInput = payload.getAsJsonObject("input").getAsJsonObject("workflow");
            assertEquals("wf_agent", workflowInput.getAsJsonObject("workflow").get("id").getAsString());
            assertEquals(1, workflowInput.getAsJsonObject("workflow").get("version").getAsInt());
            JsonArray steps = workflowInput.getAsJsonArray("steps");
            JsonObject sourceStep = null; JsonObject nodeStep = null;
            for (JsonElement item : steps) {
                JsonObject step = item.getAsJsonObject();
                if ("src".equals(step.get("id").getAsString())) sourceStep = step;
                if ("node".equals(step.get("id").getAsString())) nodeStep = step;
            }
            assertNotNull(sourceStep); assertNotNull(nodeStep);
            assertEquals("实测证据一", sourceStep.getAsJsonObject("result").get("text").getAsString());
            assertEquals(1, sourceStep.getAsJsonObject("result").get("revision").getAsInt());
            assertEquals("用户材料来源", sourceStep.get("source").getAsString());
            assertEquals("来源制作要求", sourceStep.get("prompt").getAsString());
            assertEquals("写清真实例子", nodeStep.get("prompt").getAsString());
            assertEquals("工作流节点来源", nodeStep.get("source").getAsString());
            assertEquals("WRITER", nodeStep.get("agentRole").getAsString());
            assertEquals("m1", nodeStep.get("modelId").getAsString());

            // 上游证据变化后，旧候选的输入指纹必须失配并被拒绝采纳。
            f.exec("RUN_WORKFLOW_STEP", JsonParser.parseString("{\"projectId\":\"p_agent\",\"stepId\":\"src\",\"text\":\"实测证据二\"}").getAsJsonObject());
            record.setState("SUBMITTED");
            when(runtime.get("/runs/run_workflow_agent_123")).thenReturn(object("{\"status\":\"WAITING_ACCEPTANCE\",\"artifacts\":[{\"kind\":\"CANDIDATE\",\"content\":{\"body\":\"测试候选\",\"fields\":{\"k\":\"v\"},\"fixture\":true}}]}"));
            JsonObject decision = new JsonObject(); decision.addProperty("decision", "ACCEPT");
            BusinessException stale = assertThrows(BusinessException.class, () -> service.decide("run_workflow_agent_123", decision));
            assertEquals(409, stale.getStatus(), stale.getMessage());
            JsonObject nodeState = project(f.workspace.load(), "p_agent").getAsJsonObject("nodes").getAsJsonObject("N08");
            assertEquals("", nodeState.get("draft").getAsString(), "过期候选不得写入草稿");
        });
    }

    @Test void realClasspathLibraryLoadsPresetsAndCreatesSnapshots() throws Exception {
        assertDoesNotThrow(() -> {
            MemoryMapper mapper = new MemoryMapper();
            WorkspaceService workspace = new WorkspaceService(mapper, mock(VisualCandidateService.class));
            long version = workspace.load().get("version").getAsLong();
            for (String preset : List.of("finance", "narrative", "tech", "history")) {
                JsonObject payload = new JsonObject();
                payload.addProperty("id", "p_" + preset); payload.addProperty("title", "预设 " + preset);
                payload.addProperty("workflowId", preset); payload.addProperty("workflowVersion", 1);
                JsonObject state = workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, version));
                version = state.get("version").getAsLong();
                JsonObject project = project(state, "p_" + preset);
                assertEquals(preset, project.getAsJsonObject("workflow").get("id").getAsString());
                assertEquals(project.getAsJsonObject("workflow").get("baseTemplate").getAsString(), project.get("template").getAsString());
                assertNotNull(project.getAsJsonObject("workflowResults"));
            }
        });
    }

    @Test void draftSaveIsAllowedButWorkflowDependenciesInvalidateCompletedNodes() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject workflow = flow("wf_draft", 0,
                    "{\"id\":\"src\",\"componentId\":\"test.input\",\"name\":\"来源输入\",\"x\":1,\"y\":1,\"dependsOn\":[]},"
                            + "{\"id\":\"node\",\"componentId\":\"node.n08\",\"name\":\"N08\",\"x\":2,\"y\":1,\"dependsOn\":[\"src\"]},"
                            + "{\"id\":\"u\",\"componentId\":\"common.art\",\"name\":\"无关分支\",\"x\":3,\"y\":1,\"dependsOn\":[]}");
            f.exec("SAVE_WORKFLOW", savePayload(workflow));
            f.exec("CREATE_PROJECT", createPayload("p_draft", "wf_draft", 1));

            JsonObject draft = new JsonObject(); draft.addProperty("projectId", "p_draft"); draft.addProperty("nodeId", "N08");
            draft.addProperty("text", "随时保存的普通草稿"); draft.addProperty("complete", false);
            JsonObject afterDraft = f.exec("SAVE_NODE", draft);
            JsonObject node = project(afterDraft, "p_draft").getAsJsonObject("nodes").getAsJsonObject("N08");
            assertEquals("DRAFT", node.get("status").getAsString());
            assertEquals("随时保存的普通草稿", node.get("draft").getAsString());

            JsonObject complete = draft.deepCopy(); complete.addProperty("text", "提前完成"); complete.addProperty("complete", true);
            f.rejected(409, "SAVE_NODE", complete);
            assertEquals("DRAFT", project(f.workspace.load(), "p_draft").getAsJsonObject("nodes").getAsJsonObject("N08").get("status").getAsString());

            runStep(f, "p_draft", "u", "无关分支材料", null);
            JsonObject credentialInput = new JsonObject();
            credentialInput.addProperty("projectId", "p_draft"); credentialInput.addProperty("stepId", "src");
            credentialInput.addProperty("text", "api_key=ABCDEFGHIJKLMN");
            f.rejected(400, "RUN_WORKFLOW_STEP", credentialInput);
            JsonObject credentialReview = new JsonObject();
            credentialReview.addProperty("projectId", "p_draft"); credentialReview.addProperty("stepId", "u");
            credentialReview.addProperty("text", "Bearer abcdefghijklmnopqrstuvwxyz");
            f.rejected(400, "RUN_WORKFLOW_STEP", credentialReview);
            assertEquals("无关分支材料", result(f.workspace.load(), "p_draft", "u").get("text").getAsString(), "疑似凭据不得覆盖已有结果");

            runStep(f, "p_draft", "src", "来源v1", null);
            JsonObject finished = f.exec("SAVE_NODE", complete.deepCopy());
            JsonObject done = project(finished, "p_draft").getAsJsonObject("nodes").getAsJsonObject("N08");
            assertEquals("COMPLETED", done.get("status").getAsString());
            assertEquals(1, done.getAsJsonObject("workflowDependencies").get("src").getAsInt());
            assertTrue(done.getAsJsonObject("dependencies").isEmpty(), "原 catalog 依赖快照与工作流图上游版本必须分开保存");

            JsonObject context = f.workspace.workflowAgentInput(finished, project(finished, "p_draft"), object("{\"id\":\"N08\",\"agentRole\":\"WRITER\"}"));
            assertNotNull(context);
            assertFalse(context.toString().contains("无关分支材料"), "无关分支不能进入 Agent 上下文");
            assertFalse(context.toString().contains("workflowHistory"));
            assertTrue(context.toString().contains("来源v1"));

            JsonObject changed = runStep(f, "p_draft", "src", "来源v2", null);
            assertEquals("NEEDS_REVALIDATION", project(changed, "p_draft").getAsJsonObject("nodes").getAsJsonObject("N08").get("status").getAsString(), "同锚点 INPUT 变化必须使已完成 NODE 失效");
            assertEquals("COMPLETED", result(changed, "p_draft", "u").get("status").getAsString(), "无关分支保持完成");

            JsonObject draftAgain = new JsonObject(); draftAgain.addProperty("projectId", "p_draft"); draftAgain.addProperty("nodeId", "N08");
            draftAgain.addProperty("text", "失效后仍可保存草稿"); draftAgain.addProperty("complete", false);
            JsonObject afterDraftAgain = f.exec("SAVE_NODE", draftAgain);
            assertEquals("失效后仍可保存草稿", project(afterDraftAgain, "p_draft").getAsJsonObject("nodes").getAsJsonObject("N08").get("draft").getAsString());
        });
    }

    @Test void extraNodeWorkflowDependenciesCoverInputAndNodeEdgesAndAgentEvidence() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject workflow = flow("wf_extra", 0,
                    "{\"id\":\"p2\",\"componentId\":\"test.n02\",\"name\":\"N02 输入\",\"x\":1,\"y\":1,\"dependsOn\":[]},"
                            + "{\"id\":\"n02\",\"componentId\":\"node.n02\",\"name\":\"N02\",\"x\":2,\"y\":1,\"dependsOn\":[\"p2\"]},"
                            + "{\"id\":\"n08\",\"componentId\":\"node.n08\",\"name\":\"N08\",\"x\":3,\"y\":1,\"dependsOn\":[\"p2\",\"n02\"]},"
                            + "{\"id\":\"u\",\"componentId\":\"common.art\",\"name\":\"无关分支\",\"x\":4,\"y\":1,\"dependsOn\":[]}");
            f.exec("SAVE_WORKFLOW", savePayload(workflow));
            f.exec("CREATE_PROJECT", createPayload("p_extra", "wf_extra", 1));
            runStep(f, "p_extra", "p2", "行情原始v1", null);
            runStep(f, "p_extra", "u", "无关分支内容", null);
            f.exec("SAVE_NODE", object("{\"projectId\":\"p_extra\",\"nodeId\":\"N02\",\"text\":\"N02 产物 v1\",\"complete\":true}"));
            JsonObject completed = f.exec("SAVE_NODE", object("{\"projectId\":\"p_extra\",\"nodeId\":\"N08\",\"text\":\"N08 产物 v1\",\"complete\":true}"));
            JsonObject p = project(completed, "p_extra");
            JsonObject n08 = p.getAsJsonObject("nodes").getAsJsonObject("N08");
            assertEquals("COMPLETED", n08.get("status").getAsString());
            JsonObject extra = n08.getAsJsonObject("workflowDependencies");
            assertEquals(2, extra.size());
            assertEquals(1, extra.get("p2").getAsInt());
            assertEquals(1, extra.get("n02").getAsInt());
            assertTrue(n08.getAsJsonObject("dependencies").isEmpty());

            JsonObject context = f.workspace.workflowAgentInput(completed, p, object("{\"id\":\"N08\",\"agentRole\":\"CAPTURE\"}"));
            assertNotNull(context);
            JsonObject p2Step = null, n02Step = null, n08Step = null;
            for (JsonElement element : context.getAsJsonArray("steps")) {
                JsonObject step = element.getAsJsonObject();
                switch (step.get("id").getAsString()) {
                    case "p2" -> p2Step = step;
                    case "n02" -> n02Step = step;
                    case "n08" -> n08Step = step;
                    default -> {}
                }
            }
            assertNotNull(p2Step); assertNotNull(n02Step); assertNotNull(n08Step);
            assertEquals("行情原始v1", p2Step.getAsJsonObject("result").get("text").getAsString());
            assertEquals("COMPLETED", n02Step.getAsJsonObject("result").get("status").getAsString());
            assertEquals(1, n02Step.getAsJsonObject("result").get("revision").getAsInt());
            assertEquals("N02 产物 v1", n02Step.getAsJsonObject("result").get("text").getAsString(), "上游 NODE 证据需包含实际完成版本与正文");
            assertEquals("COMPLETED", n08Step.getAsJsonObject("result").get("status").getAsString());
            assertFalse(context.toString().contains("无关分支内容"));
            assertFalse(context.toString().contains("workflowHistory"));

            JsonObject afterInputChange = runStep(f, "p_extra", "p2", "行情原始v2", null);
            JsonObject pAfter = project(afterInputChange, "p_extra");
            assertEquals("NEEDS_REVALIDATION", pAfter.getAsJsonObject("nodes").getAsJsonObject("N02").get("status").getAsString());
            assertEquals("NEEDS_REVALIDATION", pAfter.getAsJsonObject("nodes").getAsJsonObject("N08").get("status").getAsString(), "INPUT→其他 NODE 的额外图依赖必须使已完成节点失效");
            assertEquals("COMPLETED", result(afterInputChange, "p_extra", "u").get("status").getAsString());

            f.exec("SAVE_NODE", object("{\"projectId\":\"p_extra\",\"nodeId\":\"N02\",\"text\":\"N02 产物 v2\",\"complete\":true}"));
            JsonObject recovered = f.exec("SAVE_NODE", object("{\"projectId\":\"p_extra\",\"nodeId\":\"N08\",\"text\":\"N08 产物 v2\",\"complete\":true}"));
            JsonObject n08Recovered = project(recovered, "p_extra").getAsJsonObject("nodes").getAsJsonObject("N08");
            assertEquals("COMPLETED", n08Recovered.get("status").getAsString());
            assertEquals(2, n08Recovered.getAsJsonObject("workflowDependencies").get("p2").getAsInt());
            assertEquals(2, n08Recovered.getAsJsonObject("workflowDependencies").get("n02").getAsInt());

            JsonObject n02Changed = f.exec("SAVE_NODE", object("{\"projectId\":\"p_extra\",\"nodeId\":\"N02\",\"text\":\"N02 产物 v3\",\"complete\":true}"));
            assertEquals("NEEDS_REVALIDATION", project(n02Changed, "p_extra").getAsJsonObject("nodes").getAsJsonObject("N08").get("status").getAsString(), "NODE→NODE 的额外图依赖变化必须传播");
            assertEquals("COMPLETED", result(n02Changed, "p_extra", "u").get("status").getAsString());
        });
    }

    @Test void conditionChangeInvalidatesCompletedAnchorAndGateApproval() {
        assertDoesNotThrow(() -> {
            Fixture f = new Fixture();
            JsonObject workflow = flow("wf_cond_gate", 0,
                    "{\"id\":\"xhs\",\"componentId\":\"platform.xhs.notes\",\"name\":\"小红书补充\",\"x\":1,\"y\":1,\"dependsOn\":[],\"condition\":\"XIAOHONGSHU\"}");
            f.exec("SAVE_WORKFLOW", savePayload(workflow));
            JsonObject create = createPayload("p_gate", "wf_cond_gate", 1);
            create.add("platforms", JsonParser.parseString("[\"DOUYIN\"]"));
            f.exec("CREATE_PROJECT", create);
            JsonObject state = JsonParser.parseString(f.mapper.payload).getAsJsonObject();
            JsonObject project = project(state, "p_gate");
            JsonObject n40 = project.getAsJsonObject("nodes").getAsJsonObject("N40");
            n40.addProperty("status", "COMPLETED"); n40.addProperty("revision", 1); n40.addProperty("draft", "N40 已完成"); n40.addProperty("output", "N40 已完成");
            JsonObject n41 = project.getAsJsonObject("nodes").getAsJsonObject("N41");
            n41.addProperty("status", "COMPLETED"); n41.addProperty("revision", 1); n41.addProperty("draft", "N41 已完成"); n41.addProperty("output", "N41 已完成");
            // 按 catalog G04 watches 计算平台拍板指纹并写入审批。
            JsonObject gate = null;
            for (JsonElement item : f.workspace.catalog().getAsJsonArray("gates")) {
                if ("G04".equals(item.getAsJsonObject().get("id").getAsString())) gate = item.getAsJsonObject();
            }
            assertNotNull(gate);
            StringBuilder fp = new StringBuilder("p_gate|DOUYIN|DOUYIN|");
            List<String> versions = new ArrayList<>();
            for (JsonElement watch : gate.getAsJsonArray("watches")) {
                String id = watch.getAsString();
                JsonObject node = project.getAsJsonObject("nodes").getAsJsonObject(id);
                versions.add(id + "@" + node.get("revision").getAsInt() + ":" + node.get("status").getAsString());
            }
            fp.append(String.join("|", versions));
            f.mapper.payload = state.toString();
            f.exec("APPROVE_GATE", object("{\"projectId\":\"p_gate\",\"gateId\":\"G04\",\"platform\":\"DOUYIN\",\"fingerprint\":\"" + fp + "\"}"));
            assertDoesNotThrow(() -> f.workspace.requireExecutable(project(f.workspace.load(), "p_gate"), "N42"));

            JsonObject enable = new JsonObject(); enable.addProperty("projectId", "p_gate");
            enable.add("platforms", JsonParser.parseString("[\"DOUYIN\",\"XIAOHONGSHU\"]"));
            JsonObject afterEnable = f.exec("UPDATE_PROJECT", enable);
            JsonObject afterProject = project(afterEnable, "p_gate");
            assertEquals("NEEDS_REVALIDATION", afterProject.getAsJsonObject("nodes").getAsJsonObject("N40").get("status").getAsString(), "平台条件从不适用转适用必须撤销已完成锚点");
            BusinessException blocked = assertThrows(BusinessException.class, () -> f.workspace.requireExecutable(afterProject, "N42"));
            assertEquals(409, blocked.getStatus());
            assertTrue(blocked.getMessage().contains("G04"), "节点状态变化必须使旧拍板指纹失效：" + blocked.getMessage());
        });
    }

    @Test void roleReplacementCannotBypassN17OrMediaChecks() throws Exception {
        JsonObject catalog;
        try (var input = new ClassPathResource("catalog.json").getInputStream()) {
            catalog = JsonParser.parseString(new String(input.readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
        }
        WorkflowEngine engine = new WorkflowEngine(catalog, JsonParser.parseString(LIBRARY).getAsJsonObject());
        JsonObject n17 = object("{\"id\":\"N17\",\"agentRole\":\"FACT_CHECK\",\"workflow\":{\"id\":\"wf_x\",\"steps\":[{\"id\":\"n\",\"componentId\":\"node.n17\",\"name\":\"N17\",\"x\":1,\"y\":1,\"dependsOn\":[],\"agentRole\":\"WRITER\"}]}}");
        BusinessException error17 = assertThrows(BusinessException.class, () -> engine.effectiveRole(n17, object("{\"id\":\"N17\",\"agentRole\":\"FACT_CHECK\"}")));
        assertEquals(409, error17.getStatus());
        JsonObject n36 = object("{\"id\":\"N36\",\"agentRole\":\"VISUAL_QA\",\"workflow\":{\"id\":\"wf_y\",\"steps\":[{\"id\":\"n\",\"componentId\":\"node.n36\",\"name\":\"N36\",\"x\":1,\"y\":1,\"dependsOn\":[],\"agentRole\":\"WRITER\"}]}}");
        BusinessException error36 = assertThrows(BusinessException.class, () -> engine.effectiveRole(n36, object("{\"id\":\"N36\",\"agentRole\":\"VISUAL_QA\"}")));
        assertEquals(409, error36.getStatus());
        JsonObject n28 = object("{\"id\":\"N28\",\"agentRole\":\"TTS_QA\",\"workflow\":{\"id\":\"wf_z\",\"steps\":[{\"id\":\"n\",\"componentId\":\"node.n28\",\"name\":\"N28\",\"x\":1,\"y\":1,\"dependsOn\":[],\"agentRole\":\"WRITER\"}]}}");
        assertThrows(BusinessException.class, () -> engine.effectiveRole(n28, object("{\"id\":\"N28\",\"agentRole\":\"TTS_QA\"}")));
    }
}
